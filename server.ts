import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { Pool } from "@neondatabase/serverless";
import { Redis } from "@upstash/redis";
import {
  Product,
  Warehouse,
  Stock,
  Reservation,
  ServerLog,
  ProductWithStocks,
  StockWithDetails
} from "./src/types.js";

// ── DB + Redis clients ────────────────────────────────────────────────────────
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});

// ── In-memory log ring (per-instance, fine for demo) ─────────────────────────
let logs: ServerLog[] = [];
function addLog(
  type: "info" | "success" | "warn" | "error",
  message: string,
  detail?: { requestId?: string; idempotencyKey?: string }
) {
  const log: ServerLog = {
    id: Math.random().toString(36).substring(2, 9),
    timestamp: Date.now(),
    type,
    message,
    requestId: detail?.requestId,
    idempotencyKey: detail?.idempotencyKey,
  };
  logs.unshift(log);
  if (logs.length > 200) logs.pop();
  const icons = { info: "ℹ️", success: "✅", warn: "⚠️", error: "❌" };
  console.log(`${icons[type]} [${new Date().toISOString()}] ${message}`);
}

// ── Distributed mutex via Redis (SET NX + auto-expiry) ───────────────────────
const LOCK_TTL = 10; // seconds

async function acquireLock(key: string): Promise<boolean> {
  const result = await redis.set(`lock:${key}`, "1", { nx: true, ex: LOCK_TTL });
  return result === "OK";
}

async function releaseLock(key: string): Promise<void> {
  await redis.del(`lock:${key}`);
}

async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const maxRetries = 30;
  const delay = 100;
  for (let i = 0; i < maxRetries; i++) {
    const acquired = await acquireLock(key);
    if (acquired) {
      try {
        return await fn();
      } finally {
        await releaseLock(key);
      }
    }
    await new Promise((r) => setTimeout(r, delay));
  }
  throw new Error(`Could not acquire lock for ${key} after ${maxRetries} retries`);
}

// ── Bootstrap DB schema + seed ────────────────────────────────────────────────
async function initializeDatabase() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        description TEXT NOT NULL,
        price NUMERIC NOT NULL,
        image_url TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS warehouses (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        location TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS stocks (
        product_id TEXT NOT NULL REFERENCES products(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        total_units INT NOT NULL DEFAULT 0,
        reserved_units INT NOT NULL DEFAULT 0,
        PRIMARY KEY (product_id, warehouse_id)
      );

      CREATE TABLE IF NOT EXISTS reservations (
        id TEXT PRIMARY KEY,
        product_id TEXT NOT NULL,
        warehouse_id TEXT NOT NULL,
        units INT NOT NULL,
        status TEXT NOT NULL DEFAULT 'pending',
        expires_at BIGINT NOT NULL,
        created_at BIGINT NOT NULL,
        idempotency_key TEXT
      );
    `);

    // Seed only if empty
    const { rows } = await client.query("SELECT COUNT(*) FROM products");
    if (parseInt(rows[0].count) > 0) {
      addLog("info", "Database already seeded, skipping.");
      return;
    }

    await client.query(`
      INSERT INTO products (id, name, description, price, image_url) VALUES
        ('prod-chair',    'Allo Ergo Chair v2',        'Highly ergonomic task chair with 3D armrests and carbon-reinforced auto-harmonizing tilt mechanism.',                         349.00, 'https://images.unsplash.com/photo-1505797149-43b0069ec26b?auto=format&fit=crop&w=400&q=80'),
        ('prod-kbd',      'Allo Mech Keyboard',         'Compact 75% mechanical keyboard with factory-lubed linear switches and high-density acoustic dampening.',                    189.00, 'https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=400&q=80'),
        ('prod-desk',     'Allo Smart Standing Desk',   'Dual-motor height adjustable desk with anti-collision safety sensors and discrete cable management tray.',                   699.00, 'https://images.unsplash.com/photo-1595515106969-1ce29566ff1c?auto=format&fit=crop&w=400&q=80'),
        ('prod-backpack', 'Allo Nomad Travel Pack',     'Waterproof commuter pack with dedicated 16-inch laptop pocket and quick-access magnetic modular pockets.',                  129.00, 'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=400&q=80'),
        ('prod-mug',      'Allo Ceramic Mug',           'Double-walled ceramic mug with premium matte finish and thermal retention lid.',                                              29.00, 'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=400&q=80');

      INSERT INTO warehouses (id, name, location) VALUES
        ('wh-sfo', 'San Francisco Logistics (US-West)', 'San Francisco, CA'),
        ('wh-nyc', 'New York Fulfillment (US-East)',    'Brooklyn, NY'),
        ('wh-lon', 'London Distribution (UK-South)',    'London, UK');

      INSERT INTO stocks (product_id, warehouse_id, total_units, reserved_units) VALUES
        ('prod-chair',    'wh-sfo', 12, 0), ('prod-chair',    'wh-nyc', 8,  0), ('prod-chair',    'wh-lon', 1,  0),
        ('prod-kbd',      'wh-sfo', 5,  0), ('prod-kbd',      'wh-nyc', 15, 0), ('prod-kbd',      'wh-lon', 3,  0),
        ('prod-desk',     'wh-sfo', 4,  0), ('prod-desk',     'wh-nyc', 2,  0), ('prod-desk',     'wh-lon', 0,  0),
        ('prod-backpack', 'wh-sfo', 10, 0), ('prod-backpack', 'wh-nyc', 20, 0), ('prod-backpack', 'wh-lon', 5,  0),
        ('prod-mug',      'wh-sfo', 2,  0), ('prod-mug',      'wh-nyc', 1,  0), ('prod-mug',      'wh-lon', 1,  0);
    `);

    addLog("success", "Database seeded successfully with products, warehouses and stock.");
  } finally {
    client.release();
  }
}

// ── Expiry check (runs against Postgres) ─────────────────────────────────────
async function runExpiryCheck() {
  const client = await pool.connect();
  try {
    const now = Date.now();
    const { rows } = await client.query(
      `SELECT * FROM reservations WHERE status = 'pending' AND expires_at <= $1`,
      [now]
    );
    for (const r of rows) {
      await client.query(
        `UPDATE reservations SET status = 'released' WHERE id = $1`,
        [r.id]
      );
      await client.query(
        `UPDATE stocks SET reserved_units = GREATEST(0, reserved_units - $1)
         WHERE product_id = $2 AND warehouse_id = $3`,
        [r.units, r.product_id, r.warehouse_id]
      );
      addLog("warn", `Reservation ${r.id} auto-expired. ${r.units} units returned to ${r.product_id}.`);
    }
  } finally {
    client.release();
  }
}

// ── Express app ───────────────────────────────────────────────────────────────
async function startServer() {
  await initializeDatabase();

  const app = express();
  const PORT = parseInt(process.env.PORT || "3000");
  app.use(express.json());

  // Background expiry sweep every 5 s
  setInterval(() => runExpiryCheck().catch(console.error), 5000);

  // GET /api/logs
  app.get("/api/logs", async (_req, res) => {
    await runExpiryCheck();
    res.json(logs);
  });

  // POST /api/system/reset
  app.post("/api/system/reset", async (_req, res) => {
    const client = await pool.connect();
    try {
      await client.query(`DELETE FROM reservations`);
      await client.query(`UPDATE stocks SET reserved_units = 0`);
      // Reset total_units to original seed values
      const seed = [
        ["prod-chair",    "wh-sfo", 12], ["prod-chair",    "wh-nyc", 8],  ["prod-chair",    "wh-lon", 1],
        ["prod-kbd",      "wh-sfo", 5],  ["prod-kbd",      "wh-nyc", 15], ["prod-kbd",      "wh-lon", 3],
        ["prod-desk",     "wh-sfo", 4],  ["prod-desk",     "wh-nyc", 2],  ["prod-desk",     "wh-lon", 0],
        ["prod-backpack", "wh-sfo", 10], ["prod-backpack", "wh-nyc", 20], ["prod-backpack", "wh-lon", 5],
        ["prod-mug",      "wh-sfo", 2],  ["prod-mug",      "wh-nyc", 1],  ["prod-mug",      "wh-lon", 1],
      ];
      for (const [pid, wid, units] of seed) {
        await client.query(
          `UPDATE stocks SET total_units = $1 WHERE product_id = $2 AND warehouse_id = $3`,
          [units, pid, wid]
        );
      }
      logs = [];
      addLog("success", "System reset: database re-seeded to original stock levels.");
      res.json({ message: "System reset successfully." });
    } finally {
      client.release();
    }
  });

  // GET /api/warehouses
  app.get("/api/warehouses", async (_req, res) => {
    const client = await pool.connect();
    try {
      const { rows } = await client.query(`SELECT id, name, location FROM warehouses`);
      const warehouses: Warehouse[] = rows.map((r) => ({ id: r.id, name: r.name, location: r.location }));
      res.json(warehouses);
    } finally {
      client.release();
    }
  });

  // GET /api/products
  app.get("/api/products", async (_req, res) => {
    await runExpiryCheck();
    const client = await pool.connect();
    try {
      const { rows: products } = await client.query(`SELECT * FROM products`);
      const { rows: stocks } = await client.query(`
        SELECT s.*, w.name AS warehouse_name, w.location AS warehouse_location
        FROM stocks s JOIN warehouses w ON s.warehouse_id = w.id
      `);

      const response: ProductWithStocks[] = products.map((p) => {
        const productStocks: StockWithDetails[] = stocks
          .filter((s) => s.product_id === p.id)
          .map((s) => ({
            productId: s.product_id,
            warehouseId: s.warehouse_id,
            warehouseName: s.warehouse_name,
            warehouseLocation: s.warehouse_location,
            totalUnits: s.total_units,
            reservedUnits: s.reserved_units,
            availableUnits: Math.max(0, s.total_units - s.reserved_units),
          }));
        return {
          id: p.id,
          name: p.name,
          description: p.description,
          price: parseFloat(p.price),
          imageUrl: p.image_url,
          stocks: productStocks,
        };
      });
      res.json(response);
    } finally {
      client.release();
    }
  });

  // GET /api/reservations
  app.get("/api/reservations", async (_req, res) => {
    await runExpiryCheck();
    const client = await pool.connect();
    try {
      const { rows } = await client.query(`SELECT * FROM reservations ORDER BY created_at DESC`);
      res.json(rows.map(dbRowToReservation));
    } finally {
      client.release();
    }
  });

  // GET /api/reservations/:id
  app.get("/api/reservations/:id", async (req, res) => {
    await runExpiryCheck();
    const client = await pool.connect();
    try {
      const { rows } = await client.query(`SELECT * FROM reservations WHERE id = $1`, [req.params.id]);
      if (!rows[0]) return res.status(404).json({ error: "Reservation not found" });
      res.json(dbRowToReservation(rows[0]));
    } finally {
      client.release();
    }
  });

  // POST /api/reservations
  app.post("/api/reservations", async (req, res) => {
    const idempotencyKey = (req.headers["idempotency-key"] as string) || req.body.idempotencyKey;

    if (idempotencyKey) {
      const cached = await redis.get<{ status: number; body: any }>(`idem:${idempotencyKey}`);
      if (cached) {
        addLog("info", `Idempotent hit for key ${idempotencyKey}`, { idempotencyKey });
        return res.status(cached.status).json(cached.body);
      }
    }

    const { productId, warehouseId, units } = req.body;
    const requestedUnits = parseInt(units, 10);
    if (!productId || !warehouseId || isNaN(requestedUnits) || requestedUnits <= 0) {
      return res.status(400).json({ error: "Invalid product, warehouse, or units." });
    }

    const reqId = Math.random().toString(36).substring(2, 9);
    addLog("info", `Req [${reqId}]: Reserving ${requestedUnits}× ${productId} @ ${warehouseId}. Acquiring lock…`, { requestId: reqId });

    const skuKey = `${productId}:${warehouseId}`;

    try {
      return await withLock(skuKey, async () => {
        const client = await pool.connect();
        try {
          await runExpiryCheck();

          const { rows: stockRows } = await client.query(
            `SELECT * FROM stocks WHERE product_id = $1 AND warehouse_id = $2`,
            [productId, warehouseId]
          );
          const stock = stockRows[0];
          if (!stock) {
            const body = { error: "Stock record not found." };
            if (idempotencyKey) await redis.set(`idem:${idempotencyKey}`, { status: 404, body }, { ex: 86400 });
            return res.status(404).json(body);
          }

          const available = stock.total_units - stock.reserved_units;
          if (requestedUnits > available) {
            const body = { error: "Not enough stock", requestedUnits, availableUnits: available, totalUnits: stock.total_units, reservedUnits: stock.reserved_units };
            if (idempotencyKey) await redis.set(`idem:${idempotencyKey}`, { status: 409, body }, { ex: 86400 });
            addLog("warn", `Req [${reqId}]: 409 – requested ${requestedUnits}, available ${available}`, { requestId: reqId });
            return res.status(409).json(body);
          }

          await client.query(
            `UPDATE stocks SET reserved_units = reserved_units + $1 WHERE product_id = $2 AND warehouse_id = $3`,
            [requestedUnits, productId, warehouseId]
          );

          const reservationId = "res-" + Math.random().toString(36).substring(2, 11);
          const expiresAt = Date.now() + 10 * 60 * 1000;
          const createdAt = Date.now();

          await client.query(
            `INSERT INTO reservations (id, product_id, warehouse_id, units, status, expires_at, created_at, idempotency_key)
             VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7)`,
            [reservationId, productId, warehouseId, requestedUnits, expiresAt, createdAt, idempotencyKey || null]
          );

          const newReservation: Reservation = {
            id: reservationId, productId, warehouseId, units: requestedUnits,
            status: "pending", expiresAt, createdAt, idempotencyKey,
          };

          addLog("success", `Req [${reqId}]: Reserved ${requestedUnits} units (ID: ${reservationId}). Expires in 10 min.`, { requestId: reqId });
          if (idempotencyKey) await redis.set(`idem:${idempotencyKey}`, { status: 201, body: newReservation }, { ex: 86400 });
          return res.status(201).json(newReservation);
        } finally {
          client.release();
          addLog("info", `Req [${reqId}]: Lock released for ${skuKey}`, { requestId: reqId });
        }
      });
    } catch (err: any) {
      addLog("error", `Req [${reqId}]: Lock error – ${err.message}`);
      return res.status(503).json({ error: "Service temporarily busy. Please retry." });
    }
  });

  // POST /api/reservations/:id/confirm
  app.post("/api/reservations/:id/confirm", async (req, res) => {
    const { id } = req.params;
    const idempotencyKey = (req.headers["idempotency-key"] as string) || req.body.idempotencyKey;
    if (idempotencyKey) {
      const cached = await redis.get<{ status: number; body: any }>(`idem:${idempotencyKey}`);
      if (cached) return res.status(cached.status).json(cached.body);
    }

    const reqId = Math.random().toString(36).substring(2, 9);
    await runExpiryCheck();

    const client = await pool.connect();
    try {
      const { rows } = await client.query(`SELECT * FROM reservations WHERE id = $1`, [id]);
      const reservation = rows[0];
      if (!reservation) return res.status(404).json({ error: "Reservation not found." });

      const skuKey = `${reservation.product_id}:${reservation.warehouse_id}`;

      return await withLock(skuKey, async () => {
        await runExpiryCheck();

        const { rows: fresh } = await client.query(`SELECT * FROM reservations WHERE id = $1`, [id]);
        const r = fresh[0];

        if (r.status === "released") {
          const body = { error: "Reservation expired and released.", status: "released" };
          if (idempotencyKey) await redis.set(`idem:${idempotencyKey}`, { status: 410, body }, { ex: 86400 });
          addLog("warn", `Confirm [${reqId}]: 410 – ${id} expired.`);
          return res.status(410).json(body);
        }

        if (r.status === "confirmed") {
          const body = { message: "Already confirmed.", reservation: dbRowToReservation(r) };
          return res.status(200).json(body);
        }

        await client.query(
          `UPDATE stocks SET total_units = GREATEST(0, total_units - $1), reserved_units = GREATEST(0, reserved_units - $1)
           WHERE product_id = $2 AND warehouse_id = $3`,
          [r.units, r.product_id, r.warehouse_id]
        );
        await client.query(`UPDATE reservations SET status = 'confirmed' WHERE id = $1`, [id]);

        addLog("success", `Confirm [${reqId}]: ${id} confirmed! Stock decremented by ${r.units}.`);
        const body = { message: "Reservation confirmed.", reservation: dbRowToReservation({ ...r, status: "confirmed" }) };
        if (idempotencyKey) await redis.set(`idem:${idempotencyKey}`, { status: 200, body }, { ex: 86400 });
        return res.status(200).json(body);
      });
    } finally {
      client.release();
    }
  });

  // POST /api/reservations/:id/release
  app.post("/api/reservations/:id/release", async (req, res) => {
    const { id } = req.params;
    const reqId = Math.random().toString(36).substring(2, 9);
    await runExpiryCheck();

    const client = await pool.connect();
    try {
      const { rows } = await client.query(`SELECT * FROM reservations WHERE id = $1`, [id]);
      const reservation = rows[0];
      if (!reservation) return res.status(404).json({ error: "Reservation not found." });

      const skuKey = `${reservation.product_id}:${reservation.warehouse_id}`;

      return await withLock(skuKey, async () => {
        const { rows: fresh } = await client.query(`SELECT * FROM reservations WHERE id = $1`, [id]);
        const r = fresh[0];

        if (r.status === "released") return res.json({ message: "Already released.", reservation: dbRowToReservation(r) });
        if (r.status === "confirmed") return res.status(400).json({ error: "Cannot release a confirmed reservation." });

        await client.query(
          `UPDATE stocks SET reserved_units = GREATEST(0, reserved_units - $1) WHERE product_id = $2 AND warehouse_id = $3`,
          [r.units, r.product_id, r.warehouse_id]
        );
        await client.query(`UPDATE reservations SET status = 'released' WHERE id = $1`, [id]);

        addLog("success", `Release [${reqId}]: ${id} released. ${r.units} units returned.`);
        return res.json({ message: "Reservation released.", reservation: dbRowToReservation({ ...r, status: "released" }) });
      });
    } finally {
      client.release();
    }
  });

  // POST /api/system/simulate-concurrency
  app.post("/api/system/simulate-concurrency", async (req, res) => {
    const { productId, warehouseId, totalRequests, unitsPerRequest } = req.body;
    const count = parseInt(totalRequests || 4, 10);
    const units = parseInt(unitsPerRequest || 1, 10);
    const simulationId = Math.random().toString(36).substring(2, 9);

    addLog("info", `💻 Simulating ${count} concurrent checkouts for ${productId}@${warehouseId}`);

    const requests = Array.from({ length: count }).map((_, idx) =>
      new Promise<{ index: number; status: number; data: any }>(async (resolve) => {
        await new Promise((r) => setTimeout(r, idx * 2));
        const skuKey = `${productId}:${warehouseId}`;
        try {
          const result = await withLock(skuKey, async () => {
            const client = await pool.connect();
            try {
              await runExpiryCheck();
              const { rows } = await client.query(
                `SELECT * FROM stocks WHERE product_id = $1 AND warehouse_id = $2`,
                [productId, warehouseId]
              );
              const stock = rows[0];
              if (!stock) return { index: idx, status: 404, data: { error: "Not found" } };

              const available = stock.total_units - stock.reserved_units;
              if (units > available) return { index: idx, status: 409, data: { error: "Not enough stock", availableUnits: available } };

              await client.query(
                `UPDATE stocks SET reserved_units = reserved_units + $1 WHERE product_id = $2 AND warehouse_id = $3`,
                [units, productId, warehouseId]
              );
              const reservationId = `sim-res-${simulationId}-${idx}`;
              const expiresAt = Date.now() + 10 * 60 * 1000;
              await client.query(
                `INSERT INTO reservations (id, product_id, warehouse_id, units, status, expires_at, created_at) VALUES ($1,$2,$3,$4,'pending',$5,$6)`,
                [reservationId, productId, warehouseId, units, expiresAt, Date.now()]
              );
              return { index: idx, status: 201, data: { id: reservationId } };
            } finally {
              client.release();
            }
          });
          resolve(result);
        } catch (err: any) {
          resolve({ index: idx, status: 500, data: { error: err.message } });
        }
      })
    );

    const results = await Promise.all(requests);
    const successes = results.filter((r) => r.status === 201);
    const conflicts = results.filter((r) => r.status === 409);
    addLog("success", `💻 Sim done: ${successes.length} succeeded, ${conflicts.length} conflicted.`);

    res.json({ message: "Concurrency simulation complete", totalSubmitted: count, successCount: successes.length, conflictCount: conflicts.length, runs: results });
  });

  // ── Static / Vite ─────────────────────────────────────────────────────────
  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({ server: { middlewareMode: true }, appType: "spa" });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), "dist");
    app.use(express.static(distPath));
    app.get("*", (_req, res) => res.sendFile(path.join(distPath, "index.html")));
  }

  app.listen(PORT, "0.0.0.0", () => {
    addLog("info", `Server running on http://localhost:${PORT} (${process.env.NODE_ENV || "development"})`);
  });
}

// ── Utility ───────────────────────────────────────────────────────────────────
function dbRowToReservation(r: any): Reservation {
  return {
    id: r.id,
    productId: r.product_id,
    warehouseId: r.warehouse_id,
    units: r.units,
    status: r.status,
    expiresAt: parseInt(r.expires_at),
    createdAt: parseInt(r.created_at),
    idempotencyKey: r.idempotency_key ?? undefined,
  };
}

startServer().catch((err) => {
  console.error("Fatal server error:", err);
  process.exit(1);
});
