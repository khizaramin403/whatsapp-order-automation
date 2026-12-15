import dotenv from "dotenv";
import pg from "pg";
import { assertSafeLoadDatabaseUrl } from "./seedLoad";

dotenv.config();

interface ExplainSummary {
  name: string;
  sql: string;
  planningTimeMs: number;
  executionTimeMs: number;
  usesIndex: boolean;
  scanNodes: string[];
  planLines: string[];
}

function parseExplainOutput(name: string, sql: string, rows: Array<{ "QUERY PLAN": string }>): ExplainSummary {
  const planLines = rows.map((r) => r["QUERY PLAN"]);
  let planningTimeMs = 0;
  let executionTimeMs = 0;
  const scanNodes: string[] = [];

  for (const line of planLines) {
    const planMatch = line.match(/Planning Time:\s*([\d.]+)\s*ms/i);
    if (planMatch) planningTimeMs = Number.parseFloat(planMatch[1]);

    const execMatch = line.match(/Execution Time:\s*([\d.]+)\s*ms/i);
    if (execMatch) executionTimeMs = Number.parseFloat(execMatch[1]);

    if (/Index Scan|Index Only Scan|Bitmap Index Scan|Seq Scan/i.test(line)) {
      scanNodes.push(line.trim());
    }
  }

  const usesIndex = scanNodes.some((n) => /Index Scan|Index Only Scan|Bitmap Index Scan/i.test(n));
  return {
    name,
    sql,
    planningTimeMs,
    executionTimeMs,
    usesIndex,
    scanNodes,
    planLines,
  };
}

async function runExplain(
  pool: pg.Pool,
  name: string,
  sql: string,
  params: unknown[]
): Promise<ExplainSummary> {
  const res = await pool.query<{ "QUERY PLAN": string }>(
    `EXPLAIN (ANALYZE, BUFFERS, FORMAT TEXT) ${sql}`,
    params
  );
  return parseExplainOutput(name, sql, res.rows);
}

async function main(): Promise<void> {
  const { connectionString } = assertSafeLoadDatabaseUrl(process.env.DATABASE_URL);
  const pool = new pg.Pool({ connectionString, max: 2 });

  try {
    const hotelRes = await pool.query<{ id: string }>(
      `SELECT id FROM restaurants ORDER BY created_at ASC LIMIT 1`
    );
    if (hotelRes.rowCount === 0) {
      throw new Error("Load-test database has no restaurants. Run db:seed-load first.");
    }
    const restaurantId = hotelRes.rows[0].id;

    const custRes = await pool.query<{ id: string; phone: string }>(
      `SELECT id, phone FROM customers WHERE restaurant_id = $1 LIMIT 1`,
      [restaurantId]
    );
    const customerId = custRes.rows[0].id;
    const customerPhone = custRes.rows[0].phone;

    const orderRes = await pool.query<{ id: string }>(
      `SELECT id FROM orders WHERE restaurant_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [restaurantId]
    );
    const sampleOrderId = orderRes.rows[0].id;

    const now = new Date();
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 23, 59, 59, 999);
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);

    const queries: Array<{ name: string; sql: string; params: unknown[] }> = [
      {
        name: "1. Order list by status and date",
        sql: `SELECT id, number, status, total, created_at
              FROM orders
              WHERE restaurant_id = $1
                AND status = 'PENDING'::"OrderStatus"
                AND created_at >= $2
                AND created_at <= $3
              ORDER BY created_at DESC
              LIMIT 20`,
        params: [restaurantId, thirtyDaysAgo, now],
      },
      {
        name: "2. Order list per customer",
        sql: `SELECT id, number, status, payment_method, payment_status, total, created_at
              FROM orders
              WHERE restaurant_id = $1
                AND customer_id = $2
              ORDER BY created_at DESC
              LIMIT 20`,
        params: [restaurantId, customerId],
      },
      {
        name: "3. Today's orders",
        sql: `SELECT id, number, status, total, created_at
              FROM orders
              WHERE restaurant_id = $1
                AND created_at >= $2
                AND created_at <= $3
              ORDER BY created_at DESC
              LIMIT 20`,
        params: [restaurantId, todayStart, todayEnd],
      },
      {
        name: "4a. Analytics aggregates (sales & order count 30d)",
        sql: `SELECT COUNT(*)::int AS order_count, COALESCE(SUM(total), 0) AS total_sales
              FROM orders
              WHERE restaurant_id = $1
                AND created_at >= $2
                AND created_at <= $3
                AND status NOT IN ('CANCELLED', 'REJECTED')`,
        params: [restaurantId, thirtyDaysAgo, now],
      },
      {
        name: "4b. Analytics aggregates (top 5 items 30d)",
        sql: `SELECT oi.menu_item_id AS id, oi.name_snapshot AS name,
                     SUM(oi.qty)::int AS quantity,
                     COALESCE(SUM(oi.price_snapshot * oi.qty), 0) AS revenue
              FROM order_items oi
              JOIN orders o ON o.id = oi.order_id
              WHERE o.restaurant_id = $1
                AND oi.restaurant_id = $1
                AND o.created_at >= $2
                AND o.created_at <= $3
                AND o.status NOT IN ('CANCELLED', 'REJECTED')
              GROUP BY oi.menu_item_id, oi.name_snapshot
              ORDER BY quantity DESC
              LIMIT 5`,
        params: [restaurantId, thirtyDaysAgo, now],
      },
      {
        name: "5. Menu list (items + translations)",
        sql: `SELECT mi.id, mi.category_id, mi.price, mi.is_available, mt.name
              FROM menu_items mi
              JOIN menu_translations mt
                ON mt.restaurant_id = mi.restaurant_id
               AND mt.entity_type = 'item'
               AND mt.entity_id = mi.id
               AND mt.language = 'en'
              WHERE mi.restaurant_id = $1
              ORDER BY mi.sort_order ASC
              LIMIT 20`,
        params: [restaurantId],
      },
      {
        name: "6. Customer lookup by phone",
        sql: `SELECT id, phone, name, language, last_address
              FROM customers
              WHERE restaurant_id = $1
                AND phone = $2`,
        params: [restaurantId, customerPhone],
      },
      {
        name: "7a. Order events timeline by order",
        sql: `SELECT id, status, by_user_id, note, customer_notified, created_at
              FROM order_events
              WHERE restaurant_id = $1
                AND order_id = $2
              ORDER BY created_at ASC`,
        params: [restaurantId, sampleOrderId],
      },
      {
        name: "7b. Unread / unnotified order events",
        sql: `SELECT id, order_id, status, created_at
              FROM order_events
              WHERE restaurant_id = $1
                AND customer_notified IS NULL
              ORDER BY created_at DESC
              LIMIT 50`,
        params: [restaurantId],
      },
      {
        name: "8. Daily summary query (orders + items for 1 day)",
        sql: `SELECT o.id, o.status, o.payment_method, o.total, oi.name_snapshot, oi.qty
              FROM orders o
              LEFT JOIN order_items oi ON oi.order_id = o.id
              WHERE o.restaurant_id = $1
                AND o.created_at >= $2
                AND o.created_at <= $3`,
        params: [restaurantId, todayStart, todayEnd],
      },
    ];

    const results: ExplainSummary[] = [];
    for (const q of queries) {
      results.push(await runExplain(pool, q.name, q.sql, q.params));
    }

    console.log(JSON.stringify(results, null, 2));
  } finally {
    await pool.end();
  }
}

const isEntrypoint =
  process.argv[1] && process.argv[1].toLowerCase().includes("explainhotqueries");
if (isEntrypoint) {
  main().catch((err) => {
    console.error("db:explain failed:", (err as Error).message);
    process.exit(1);
  });
}
