-- Many adjustments can refer to one order line. Collapse them at line grain
-- before joining to sales and cost, so no adjustment can multiply base amounts.
CREATE TEMP VIEW adjustment_line AS
SELECT order_id, line_id,
       COUNT(*) AS adjustment_count,
       SUM(sales_reversal_cents) AS sales_reversed_cents,
       SUM(cost_reversal_cents) AS cost_reversed_cents
FROM adjustments
GROUP BY order_id, line_id;

CREATE TEMP VIEW line_margin AS
SELECT l.order_id, l.line_id, l.description, l.sales_cents, l.cost_cents,
       COALESCE(a.adjustment_count, 0) AS adjustment_count,
       COALESCE(a.sales_reversed_cents, 0) AS sales_reversed_cents,
       COALESCE(a.cost_reversed_cents, 0) AS cost_reversed_cents,
       l.sales_cents - COALESCE(a.sales_reversed_cents, 0) AS net_sales_cents,
       l.cost_cents - COALESCE(a.cost_reversed_cents, 0) AS net_cost_cents
FROM lines AS l
LEFT JOIN adjustment_line AS a USING (order_id, line_id);

-- All posted adjustments follow the original invoice/order performance period.
-- Posting date is still available and is validated against the source cutoff.
CREATE TEMP VIEW order_margin AS
SELECT o.order_id, o.order_date, SUBSTR(o.order_date, 1, 7) AS period,
       o.branch_id, COUNT(*) AS line_count, SUM(l.adjustment_count) AS adjustment_count,
       SUM(l.net_sales_cents) AS net_sales_cents,
       SUM(l.net_cost_cents) AS net_cost_cents,
       SUM(l.net_sales_cents - l.net_cost_cents) AS gross_profit_cents,
       SUM(l.sales_reversed_cents) AS sales_reversed_cents
FROM orders AS o
JOIN line_margin AS l USING (order_id)
GROUP BY o.order_id, o.order_date, o.branch_id;

CREATE TEMP VIEW branch_margin AS
WITH periods AS (SELECT DISTINCT period FROM order_margin),
     branch_totals AS (
       SELECT period, branch_id, COUNT(*) AS order_count,
              SUM(net_sales_cents) AS net_sales_cents, SUM(net_cost_cents) AS net_cost_cents,
              SUM(gross_profit_cents) AS gross_profit_cents,
              SUM(sales_reversed_cents) AS sales_reversed_cents
       FROM order_margin
       GROUP BY period, branch_id
     )
SELECT p.period, b.branch_id, b.report_order,
       COALESCE(t.order_count, 0) AS order_count,
       COALESCE(t.net_sales_cents, 0) AS net_sales_cents,
       COALESCE(t.net_cost_cents, 0) AS net_cost_cents,
       COALESCE(t.gross_profit_cents, 0) AS gross_profit_cents,
       COALESCE(t.sales_reversed_cents, 0) AS sales_reversed_cents
FROM periods AS p
CROSS JOIN branches AS b
LEFT JOIN branch_totals AS t USING (period, branch_id);

CREATE TEMP VIEW company_margin AS
SELECT period, SUM(order_count) AS order_count,
       SUM(net_sales_cents) AS net_sales_cents, SUM(net_cost_cents) AS net_cost_cents,
       SUM(gross_profit_cents) AS gross_profit_cents, SUM(sales_reversed_cents) AS sales_reversed_cents
FROM branch_margin
GROUP BY period;
