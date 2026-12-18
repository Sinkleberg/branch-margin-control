"use strict";

const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");

const localNodeModules = process.env.BRANCH_MARGIN_NODE_MODULES ?? path.join(
  process.env.USERPROFILE, ".cache", "codex-runtimes", "codex-primary-runtime", "dependencies", "node", "node_modules",
);
const executablePath = process.env.BRANCH_MARGIN_CHROMIUM ?? path.join(
  process.env.LOCALAPPDATA, "ms-playwright", "chromium_headless_shell-1259", "chrome-headless-shell-win64", "chrome-headless-shell.exe",
);
const { chromium } = require(path.join(localNodeModules, "playwright"));

const index = pathToFileURL(path.join(__dirname, "index.html")).href;
const evidence = process.argv[2] ? path.resolve(process.argv[2]) : path.join(__dirname, "evidence");
const checks = [];
const external = new Set();
const warnings = [];

function verify(name, actual, expected) {
  assert.deepEqual(actual, expected, name);
  checks.push(name);
}

function observe(page) {
  page.on("pageerror", (error) => warnings.push(error.message));
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") warnings.push(message.text());
  });
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "file:") external.add(url.protocol);
  });
}

async function values(page) {
  return page.locator(".kpi-value").allTextContents();
}

async function hasText(locator, string) {
  return (await locator.textContent()).includes(string);
}

async function load(context) {
  const page = await context.newPage();
  observe(page);
  await page.goto(index, { waitUntil: "load" });
  await page.getByRole("heading", { name: "Branch margin", exact: true }).waitFor();
  return page;
}

async function inspectLayout(page) {
  return page.evaluate(() => ({
    viewport: [window.innerWidth, window.innerHeight],
    body: document.documentElement.scrollWidth,
    kpiColumns: getComputedStyle(document.querySelector(".kpi-grid")).gridTemplateColumns.split(" ").length,
    controlsVisible: Array.from(document.querySelectorAll("select")).every((element) => element.getBoundingClientRect().width > 90),
  }));
}

async function run() {
  fs.mkdirSync(evidence, { recursive: true });
  const browser = await chromium.launch({
    headless: true, executablePath,
    args: ["--disable-gpu", "--disable-background-networking", "--disable-component-update", "--no-pings"],
  });
  try {
    const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2, offline: true });
    const page = await load(desktop);
    const desktopLayout = await inspectLayout(page);
    verify("desktop layout", desktopLayout, { viewport: [1440, 900], body: 1440, kpiColumns: 4, controlsVisible: true });
    verify("latest May company metrics", await values(page), ["$62,100.00", "$18,160.00", "29.2%", "10"]);
    verify("validated source cutoff", await page.locator("#refresh-status").textContent(), "Validated · through Jun 4");
    verify("two visible reconciliation changes", await page.locator("#changes .change").count(), 2);
    verify("original attribution correction keeps company totals", await hasText(page.locator(".change.move"), "Group sales and gross profit unchanged"), true);
    verify("credit net adjustment visible", await hasText(page.locator(".change.credit"), "−$750.00 group gross profit"), true);
    await page.screenshot({ path: path.join(evidence, "dashboard.png"), animations: "disabled", scale: "device" });

    await page.selectOption("#checkpoint", "original");
    verify("original company metrics", await values(page), ["$62,850.00", "$18,910.00", "30.1%", "10"]);
    await page.selectOption("#branch", "HBR");
    verify("Harbor above threshold before branch correction", await values(page), ["$11,000.00", "$3,300.00", "30.0%", "2"]);

    await page.selectOption("#checkpoint", "attributed");
    verify("Harbor below threshold after correction", await values(page), ["$4,800.00", "$1,200.00", "25.0%", "1"]);
    verify("Harbor June checkpoint as-of", await page.locator("#refresh-status").textContent(), "Historical · through Jun 2");
    await page.selectOption("#branch", "all");
    verify("same company result at corrected checkpoint", await values(page), ["$62,850.00", "$18,910.00", "30.1%", "10"]);
    await page.locator('[data-branch="RDG"]').click();
    verify("chart click filters to Ridge", await page.locator("#branch").inputValue(), "RDG");
    verify("Ridge keeps shifted order", await page.getByRole("button", { name: "FL-2002", exact: true }).count(), 1);
    await page.getByRole("button", { name: "FL-2002", exact: true }).click();
    verify("order drilldown identifies corrected branch and date", await page.locator("#order-context").textContent(), "Ridge · 2026-05-09 · Attribution corrected");
    await page.keyboard.press("Escape");
    verify("keyboard closes source order dialog", await page.getByRole("dialog").count(), 0);

    await page.selectOption("#branch", "all");
    await page.selectOption("#checkpoint", "current");
    await page.selectOption("#period", "2026-04");
    verify("April company metrics", await values(page), ["$59,180.00", "$17,710.00", "29.9%", "10"]);
    verify("changing period leaves May alerts out of view", await hasText(page.locator("#changes"), "No attribution changes or late postings"), true);

    await page.selectOption("#period", "2026-05");
    await page.getByRole("button", { name: "Inspect source order FL-2005" }).click();
    const details = page.getByRole("dialog");
    verify("late credit trace includes posted date and order grain", await hasText(details, "CR-0601 · 2026-06-03 · credit on line 01"), true);
    verify("two returns survive in the same credited line", await hasText(details, "RT-0503") && await hasText(details, "RT-0504"), true);
    await page.getByRole("button", { name: "Close order details" }).click();
    await desktop.close();

    const mobile = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, offline: true });
    const phone = await load(mobile);
    const mobileLayout = await inspectLayout(phone);
    verify("mobile layout without document overflow", mobileLayout, { viewport: [390, 844], body: 390, kpiColumns: 2, controlsVisible: true });
    verify("mobile loads the same controls", await values(phone), ["$62,100.00", "$18,160.00", "29.2%", "10"]);
    verify("mobile order ID, sales and profit fit without table scrolling", await phone.locator(".table-wrap").evaluate(
      (element) => element.scrollWidth === element.clientWidth,
    ), true);
    await phone.screenshot({ path: path.join(evidence, "dashboard-mobile.png"), fullPage: true, animations: "disabled", scale: "device" });
    await phone.selectOption("#branch", "MKT");
    verify("mobile branch filter and three source adjustments", await phone.locator("#order-count").textContent(), "2 orders");
    await phone.getByRole("button", { name: "FL-2005", exact: true }).click();
    verify("mobile order dialog fits", await phone.locator("#order-dialog").isVisible(), true);
    await mobile.close();

    verify("no external browser requests", [...external], []);
    verify("no browser console warnings or errors", warnings, []);
    fs.writeFileSync(path.join(evidence, "browser-smoke.json"), JSON.stringify({
      browser: "Chromium " + browser.version(), runtime: process.version, mode: "file://, offline context, --disable-gpu",
      desktop: desktopLayout, mobile: mobileLayout, checks,
    }, null, 2) + "\n");
    console.log(checks.length + " browser checks passed");
  } finally {
    await browser.close();
  }
}

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
