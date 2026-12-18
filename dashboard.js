"use strict";

const data = window.BRANCH_MARGIN_DATA;
const byId = (id) => document.getElementById(id);
const moneyFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const monthFormat = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
const dayFormat = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });
const integerFormat = new Intl.NumberFormat("en-US");
const money = (cents) => moneyFormat.format(cents / 100);
const month = (period) => monthFormat.format(new Date(period + "-01T00:00:00Z"));
const day = (date) => dayFormat.format(new Date(date + "T00:00:00Z"));
const margin = (row) => row && row.net_sales_cents !== 0 ? 100 * row.gross_profit_cents / row.net_sales_cents : null;
const percent = (value) => value === null ? "—" : value.toFixed(1) + "%";
const signed = (value, format) => (value < 0 ? "−" : "+") + format(Math.abs(value));

function node(tag, text, className) {
  const element = document.createElement(tag);
  if (text !== undefined) element.textContent = text;
  if (className) element.className = className;
  return element;
}

function button(text, className, onClick) {
  const element = node("button", text, className);
  element.type = "button";
  element.addEventListener("click", onClick);
  return element;
}

function options(select, values, selected) {
  select.replaceChildren(...values.map(([value, label]) => {
    const option = node("option", label);
    option.value = value;
    return option;
  }));
  if (values.some(([value]) => value === selected)) select.value = selected;
}

function periodRows(snapshot, branch) {
  return branch === "all" ? snapshot.company_months : snapshot.branch_months.filter((item) => item.branch_id === branch);
}

function rowFor(snapshot, branch, period) {
  return periodRows(snapshot, branch).find((item) => item.period === period);
}

const selection = { snapshot: null, period: null, branch: "all" };

function init() {
  if (!data || data.schema_version !== 1) {
    byId("data-error").hidden = false;
    byId("data-error").textContent = "The published snapshot is unavailable. Run the local refresh and reopen this file.";
    byId("refresh-status").textContent = "Snapshot unavailable";
    return;
  }
  selection.snapshot = data.current_id;
  options(byId("checkpoint"), data.snapshots.map((stage) => [stage.id, stage.label]), data.current_id);
  byId("checkpoint").addEventListener("change", (event) => {
    selection.snapshot = event.target.value;
    updateFilters();
    render();
  });
  byId("period").addEventListener("change", (event) => {
    selection.period = event.target.value;
    render();
  });
  byId("branch").addEventListener("change", (event) => {
    selection.branch = event.target.value;
    render();
  });
  updateFilters();
  render();
}

function getStage(id) {
  return data.snapshots.find((snapshot) => snapshot.id === id);
}

function updateFilters() {
  const snapshot = getStage(selection.snapshot);
  const periods = snapshot.company_months.map((item) => item.period).reverse();
  const branches = snapshot.branches.map((branch) => [branch.branch_id, branch.branch_name]);
  options(byId("period"), periods.map((period) => [period, month(period)]), selection.period || periods[0]);
  options(byId("branch"), [["all", "All branches"], ...branches], selection.branch);
  selection.period = byId("period").value;
  selection.branch = byId("branch").value;
}

function kpiCard(label, value, detail, style) {
  const box = node("div", undefined, "kpi");
  box.append(node("div", label, "kpi-label"), node("strong", value, "kpi-value"), node("span", detail, "kpi-detail " + style));
  return box;
}

function renderKpis(current, prior, target) {
  const rate = margin(current);
  const priorRate = margin(prior);
  const salesDetail = prior
    ? signed(current.net_sales_cents - prior.net_sales_cents, money) + " vs " + month(prior.period)
    : "First reporting period";
  const profitDetail = prior
    ? signed(current.gross_profit_cents - prior.gross_profit_cents, money) + " vs " + month(prior.period)
    : "Net sales less net cost";
  const rateDetail = rate === null
    ? "Rate unavailable"
    : priorRate === null ? "Target " + percent(target) : signed(rate - priorRate, (n) => n.toFixed(1)) + " pts vs " + month(prior.period);
  const rateStyle = rate === null ? "" : rate < target ? "negative" : "positive";
  byId("metrics").replaceChildren(
    kpiCard("Net sales", money(current.net_sales_cents), salesDetail, prior && current.net_sales_cents >= prior.net_sales_cents ? "positive" : ""),
    kpiCard("Gross profit", money(current.gross_profit_cents), profitDetail, prior && current.gross_profit_cents >= prior.gross_profit_cents ? "positive" : ""),
    kpiCard("Gross margin", percent(rate), rateDetail, rateStyle),
    kpiCard("Orders", integerFormat.format(current.order_count), money(current.sales_reversed_cents) + " reversed", ""),
  );
}

function chartBar(rate, maxRate, className) {
  const bar = node("span", undefined, "bar " + className);
  bar.style.setProperty("--width", Math.max(0, rate || 0) / maxRate * 100 + "%");
  return bar;
}

function renderChart(snapshot, priorPeriod, target) {
  const rows = snapshot.branches.map((branch) => ({
    ...branch,
    rate: margin(rowFor(snapshot, branch.branch_id, selection.period)),
    prior: margin(rowFor(snapshot, branch.branch_id, priorPeriod)),
  }));
  const maxRate = Math.ceil(Math.max(40, target, ...rows.flatMap((row) => [row.rate || 0, row.prior || 0])) / 40) * 40;
  byId("current-month").textContent = month(selection.period);
  byId("prior-legend").hidden = !priorPeriod;
  byId("prior-month").textContent = priorPeriod ? month(priorPeriod) : "";
  byId("chart-target").textContent = percent(target) + " target";
  byId("chart-note").textContent = "Select a branch to narrow the report.";
  document.querySelector(".chart-axis").replaceChildren(...[0, 1, 2, 3, 4].map((step) => node("span", step * maxRate / 4 + "%")));
  byId("branch-chart").replaceChildren(...rows.map((row) => {
    const active = row.branch_id === selection.branch;
    const element = button(undefined, "chart-row" + (active ? " active" : ""), () => {
      selection.branch = active ? "all" : row.branch_id;
      byId("branch").value = selection.branch;
      render();
      byId("branch-chart").querySelector('[data-branch="' + row.branch_id + '"]').focus();
    });
    element.dataset.branch = row.branch_id;
    element.setAttribute("aria-label", row.branch_name + " " + percent(row.rate) + (priorPeriod ? ", prior period " + percent(row.prior) : ""));
    element.setAttribute("aria-pressed", String(active));
    const plot = node("span", undefined, "plot");
    plot.setAttribute("aria-hidden", "true");
    plot.style.setProperty("--threshold", target / maxRate * 100 + "%");
    plot.append(chartBar(row.rate, maxRate, "current"));
    if (priorPeriod) plot.append(chartBar(row.prior, maxRate, "prior"));
    element.append(node("span", row.branch_name, "chart-row-label"), plot, node("span", percent(row.rate),
      "chart-row-value" + (row.rate !== null && row.rate < target ? " below" : "")));
    return element;
  }));
}

function impactCard(title, orderID, detail, footer, kind, checkpoint) {
  const item = node("article", undefined, "change " + kind);
  const head = node("div", undefined, "change-top");
  const inspect = button(orderID, "link-button", () => openOrder(orderID, getStage(checkpoint.id)));
  inspect.setAttribute("aria-label", "Inspect source order " + orderID);
  head.append(node("h3", title), inspect);
  item.append(head, node("p", detail), node("div", footer, "change-meta"));
  return item;
}

function changeCards(snapshot) {
  const names = new Map(snapshot.branches.map((branch) => [branch.branch_id, branch.branch_name]));
  const relevant = (period, branches) => selection.period === period && (selection.branch === "all" || branches.includes(selection.branch));
  const cards = [];
  for (const change of data.changes) {
    const before = getStage(change.before);
    const after = getStage(change.after);
    for (const item of change.moves) {
      if (!relevant(item.period, [item.from_branch, item.to_branch])) continue;
      const priorCompany = rowFor(before, "all", item.period);
      const nextCompany = rowFor(after, "all", item.period);
      const priorMargin = margin(rowFor(before, item.from_branch, item.period));
      const nextMargin = margin(rowFor(after, item.from_branch, item.period));
      const salesDelta = nextCompany.net_sales_cents - priorCompany.net_sales_cents;
      const grossDelta = nextCompany.gross_profit_cents - priorCompany.gross_profit_cents;
      const companyMeasure = salesDelta === 0 && grossDelta === 0
        ? "Group sales and gross profit unchanged"
        : signed(grossDelta, money) + " group gross profit";
      cards.push(impactCard("Branch attribution corrected", item.order_id,
        money(item.gross_profit_cents) + " gross profit moved from " + names.get(item.from_branch) + " to " + names.get(item.to_branch) +
        ". " + names.get(item.from_branch) + " margin moved from " + percent(priorMargin) + " to " + percent(nextMargin) + ".",
        companyMeasure, "move", after));
    }
    for (const item of change.late_events) {
      if (!relevant(item.period, [item.branch_id])) continue;
      cards.push(impactCard("Late " + item.kind + " applied", item.order_id,
        names.get(item.branch_id) + " " + item.kind + " posted " + day(item.posted_on) + " and was assigned to " + month(item.period) + ".",
        signed(item.gross_profit_change_cents, money) + " group gross profit", "credit", after));
    }
  }
  return cards.length ? cards : [node("p", "No attribution changes or late postings for this selection.", "empty")];
}

function renderOrders(snapshot) {
  const branches = new Map(snapshot.branches.map((branch) => [branch.branch_id, branch.branch_name]));
  const shown = snapshot.orders.filter((order) => order.period === selection.period &&
    (selection.branch === "all" || order.branch_id === selection.branch));
  byId("order-count").textContent = shown.length + (shown.length === 1 ? " order" : " orders");
  byId("order-note").textContent = month(selection.period) + " · " + (branches.get(selection.branch) || "All branches");
  const trCases = new Map();
  for (const change of data.changes) {
    for (const move of change.moves) trCases.set(move.order_id, ["Attribution", ""]);
    for (const late of change.late_events) if (snapshot.orders.some((order) =>
      order.order_id === late.order_id && order.adjustments.some((event) => event.event_id === late.event_id))) {
      trCases.set(late.order_id, ["Late " + late.kind, " credit"]);
    }
  }
  byId("order-rows").replaceChildren(...shown.map((order) => {
    const tr = node("tr");
    const orderCell = node("td");
    orderCell.append(button(order.order_id, "order-link", () => openOrder(order.order_id, snapshot)));
    if (trCases.has(order.order_id)) {
      const [label, style] = trCases.get(order.order_id);
      orderCell.append(node("span", label, "case-marker" + style));
    }
    tr.append(orderCell, node("td", branches.get(order.branch_id)), node("td", order.order_date),
      node("td", money(order.net_sales_cents), "number"), node("td", money(order.gross_profit_cents), "number"),
      node("td", String(order.adjustment_count), "number"));
    return tr;
  }));
}

function addDetailGroup(title, details, target) {
  const group = node("section", undefined, "details-group");
  group.append(node("h3", title));
  if (details.length) {
    const list = node("ul");
    list.append(...details.map((detail) => node("li", detail)));
    group.append(list);
  } else {
    group.append(node("p", "No adjustments in this snapshot."));
  }
  target.append(group);
}

function openOrder(orderID, snapshot) {
  const order = snapshot.orders.find((item) => item.order_id === orderID);
  const branch = snapshot.branches.find((item) => item.branch_id === order.branch_id);
  byId("order-title").textContent = orderID;
  byId("order-context").textContent = branch.branch_name + " · " + order.order_date + " · " + snapshot.label;
  const body = byId("order-evidence");
  body.replaceChildren(node("p", "Net sales " + money(order.net_sales_cents) + " · Gross profit " + money(order.gross_profit_cents)));
  addDetailGroup("Order lines", order.lines.map((line) => "Line " + line.line_id + " · " + line.description +
    " · " + money(line.sales_cents) + " original sales · " + money(line.net_sales_cents) + " after adjustments"), body);
  addDetailGroup("Posted returns and credits", order.adjustments.map((event) =>
    event.event_id + " · " + event.posted_on + " · " + event.kind + " on line " + event.line_id +
    " · Sales reversal " + money(event.sales_reversal_cents) + " · Cost reversal " + money(event.cost_reversal_cents)), body);
  byId("order-dialog").showModal();
}

function render() {
  const snapshot = getStage(selection.snapshot);
  const earlier = snapshot.company_months.filter((item) => item.period < selection.period).at(-1);
  const priorPeriod = earlier?.period;
  const target = data.target_margin_basis_points / 100;
  const current = rowFor(snapshot, selection.branch, selection.period);
  const prior = rowFor(snapshot, selection.branch, priorPeriod);
  const statusPrefix = snapshot.id === data.current_id ? "Validated" : "Historical";
  byId("refresh-status").textContent = statusPrefix + " · through " + day(snapshot.cutoff);
  byId("run-revision").textContent = "Published revision " + data.revision.slice(0, 12);
  renderKpis(current, prior, target);
  renderChart(snapshot, priorPeriod, target);
  byId("changes").replaceChildren(...changeCards(snapshot));
  renderOrders(snapshot);
}

init();
