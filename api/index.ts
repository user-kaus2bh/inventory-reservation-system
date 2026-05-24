import express from "express";
import { Pool } from "@neondatabase/serverless";
import { Redis } from "@upstash/redis";
import type { Reservation, Warehouse, ProductWithStocks, StockWithDetails } from "../src/types.js";

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const redis = new Redis({
  url: process.env.UPSTASH_REDIS_REST_URL!,
  token: process.env.UPSTASH_REDIS_REST_TOKEN!,
});

// ── In-memory logs (per cold start, fine for demo) ────────────────────────────
let logs: any[] = [];
function addLog(type: "info"|"success"|"warn"|"error", message: string, detail?: any) {
  logs.unshift({ id: Math.random().toString(36).slice(2,9), timestamp: Date.now(), type, message, ...detail });
  if (logs.length > 200) logs.pop();
  console.log(`[${type.toUpperCase()}] ${message}`);
}

// ── Distributed lock via Redis ─────────────────────────────────────────────────
async function withLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  for (let i = 0; i < 30; i++) {
    const ok = await redis.set(`lock:${key}`, "1", { nx: true, ex: 10 });
    if (ok === "OK") {
      try { return await fn(); }
      finally { await redis.del(`lock:${key}`); }
    }
    await new Promise(r => setTimeout(r, 100));
  }
  throw new Error(`Lock timeout for ${key}`);
}

// ── Helpers ────────────────────────────────────────────────────────────────────
function dbRow(r: any): Reservation {
  return { id: r.id, productId: r.product_id, warehouseId: r.warehouse_id, units: r.units,
           status: r.status, expiresAt: Number(r.expires_at), createdAt: Number(r.created_at),
           idempotencyKey: r.idempotency_key ?? undefined };
}

async function runExpiryCheck() {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(
      `SELECT * FROM reservations WHERE status='pending' AND expires_at <= $1`, [Date.now()]
    );
    for (const r of rows) {
      await client.query(`UPDATE reservations SET status='released' WHERE id=$1`, [r.id]);
      await client.query(
        `UPDATE stocks SET reserved_units=GREATEST(0,reserved_units-$1) WHERE product_id=$2 AND warehouse_id=$3`,
        [r.units, r.product_id, r.warehouse_id]
      );
      addLog("warn", `Reservation ${r.id} expired. ${r.units} units returned.`);
    }
  } finally { client.release(); }
}

async function ensureSchema() {
  const client = await pool.connect();
  try {
    await client.query(`
      CREATE TABLE IF NOT EXISTS products (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL,
        price NUMERIC NOT NULL, image_url TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS warehouses (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, location TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS stocks (
        product_id TEXT NOT NULL REFERENCES products(id),
        warehouse_id TEXT NOT NULL REFERENCES warehouses(id),
        total_units INT NOT NULL DEFAULT 0,
        reserved_units INT NOT NULL DEFAULT 0,
        PRIMARY KEY (product_id, warehouse_id)
      );
      CREATE TABLE IF NOT EXISTS reservations (
        id TEXT PRIMARY KEY, product_id TEXT NOT NULL, warehouse_id TEXT NOT NULL,
        units INT NOT NULL, status TEXT NOT NULL DEFAULT 'pending',
        expires_at BIGINT NOT NULL, created_at BIGINT NOT NULL, idempotency_key TEXT
      );
    `);
    const { rows } = await client.query("SELECT COUNT(*) FROM products");
    if (parseInt(rows[0].count) === 0) await seedDatabase(client);
  } finally { client.release(); }
}

async function seedDatabase(client: any) {
  await client.query(`
    INSERT INTO products (id,name,description,price,image_url) VALUES
    ('prod-chair','Allo Ergo Chair v2','Highly ergonomic task chair with 3D armrests and carbon-reinforced auto-harmonizing tilt mechanism.',349,'https://images.unsplash.com/photo-1505797149-43b0069ec26b?auto=format&fit=crop&w=400&q=80'),
    ('prod-kbd','Allo Mech Keyboard','Compact 75% mechanical keyboard with factory-lubed linear switches and high-density acoustic dampening.',189,'https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=400&q=80'),
    ('prod-desk','Allo Smart Standing Desk','Dual-motor height adjustable desk with anti-collision safety sensors and discrete cable management tray.',699,'https://images.unsplash.com/photo-1595515106969-1ce29566ff1c?auto=format&fit=crop&w=400&q=80'),
    ('prod-backpack','Allo Nomad Travel Pack','Waterproof commuter pack with dedicated 16-inch laptop pocket and quick-access magnetic modular pockets.',129,'https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=400&q=80'),
    ('prod-mug','Allo Ceramic Mug','Double-walled ceramic mug with premium matte finish and thermal retention lid.',29,'https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=400&q=80');

    INSERT INTO warehouses (id,name,location) VALUES
    ('wh-sfo','San Francisco Logistics (US-West)','San Francisco, CA'),
    ('wh-nyc','New York Fulfillment (US-East)','Brooklyn, NY'),
    ('wh-lon','London Distribution (UK-South)','London, UK');

    INSERT INTO stocks (product_id,warehouse_id,total_units,reserved_units) VALUES
    ('prod-chair','wh-sfo',12,0),('prod-chair','wh-nyc',8,0),('prod-chair','wh-lon',1,0),
    ('prod-kbd','wh-sfo',5,0),('prod-kbd','wh-nyc',15,0),('prod-kbd','wh-lon',3,0),
    ('prod-desk','wh-sfo',4,0),('prod-desk','wh-nyc',2,0),('prod-desk','wh-lon',0,0),
    ('prod-backpack','wh-sfo',10,0),('prod-backpack','wh-nyc',20,0),('prod-backpack','wh-lon',5,0),
    ('prod-mug','wh-sfo',2,0),('prod-mug','wh-nyc',1,0),('prod-mug','wh-lon',1,0);
  `);
  addLog("success", "Database seeded with products, warehouses, and stock.");
}

// ── Express app (shared across requests in same Vercel instance) ───────────────
const app = express();
app.use(express.json());

let initialized = false;
app.use(async (_req, _res, next) => {
  if (!initialized) { await ensureSchema(); initialized = true; }
  next();
});

app.get("/api/logs", async (_req, res) => {
  await runExpiryCheck(); res.json(logs);
});

app.post("/api/system/reset", async (_req, res) => {
  const client = await pool.connect();
  try {
    await client.query(`DELETE FROM reservations`);
    const seed = [
      ["prod-chair","wh-sfo",12],["prod-chair","wh-nyc",8],["prod-chair","wh-lon",1],
      ["prod-kbd","wh-sfo",5],["prod-kbd","wh-nyc",15],["prod-kbd","wh-lon",3],
      ["prod-desk","wh-sfo",4],["prod-desk","wh-nyc",2],["prod-desk","wh-lon",0],
      ["prod-backpack","wh-sfo",10],["prod-backpack","wh-nyc",20],["prod-backpack","wh-lon",5],
      ["prod-mug","wh-sfo",2],["prod-mug","wh-nyc",1],["prod-mug","wh-lon",1],
    ];
    for (const [pid,wid,u] of seed)
      await client.query(`UPDATE stocks SET total_units=$1, reserved_units=0 WHERE product_id=$2 AND warehouse_id=$3`,[u,pid,wid]);
    logs = [];
    addLog("success","System reset to original stock levels.");
    res.json({ message: "System reset." });
  } finally { client.release(); }
});

app.get("/api/warehouses", async (_req, res) => {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT * FROM warehouses`);
    res.json(rows.map(r => ({ id:r.id, name:r.name, location:r.location })));
  } finally { client.release(); }
});

app.get("/api/products", async (_req, res) => {
  await runExpiryCheck();
  const client = await pool.connect();
  try {
    const { rows: products } = await client.query(`SELECT * FROM products`);
    const { rows: stocks } = await client.query(
      `SELECT s.*,w.name AS wn,w.location AS wl FROM stocks s JOIN warehouses w ON s.warehouse_id=w.id`
    );
    const response: ProductWithStocks[] = products.map(p => ({
      id:p.id, name:p.name, description:p.description, price:parseFloat(p.price), imageUrl:p.image_url,
      stocks: stocks.filter(s=>s.product_id===p.id).map(s => ({
        productId:s.product_id, warehouseId:s.warehouse_id, warehouseName:s.wn, warehouseLocation:s.wl,
        totalUnits:s.total_units, reservedUnits:s.reserved_units,
        availableUnits:Math.max(0,s.total_units-s.reserved_units)
      })) as StockWithDetails[]
    }));
    res.json(response);
  } finally { client.release(); }
});

app.get("/api/reservations", async (_req, res) => {
  await runExpiryCheck();
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT * FROM reservations ORDER BY created_at DESC`);
    res.json(rows.map(dbRow));
  } finally { client.release(); }
});

app.get("/api/reservations/:id", async (req, res) => {
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT * FROM reservations WHERE id=$1`,[req.params.id]);
    if (!rows[0]) return res.status(404).json({ error:"Not found" });
    res.json(dbRow(rows[0]));
  } finally { client.release(); }
});

app.post("/api/reservations", async (req, res) => {
  const iKey = (req.headers["idempotency-key"] as string) || req.body.idempotencyKey;
  if (iKey) {
    const cached = await redis.get<any>(`idem:${iKey}`);
    if (cached) { addLog("info",`Idempotent hit ${iKey}`,{idempotencyKey:iKey}); return res.status(cached.status).json(cached.body); }
  }
  const { productId, warehouseId, units } = req.body;
  const reqUnits = parseInt(units,10);
  if (!productId||!warehouseId||isNaN(reqUnits)||reqUnits<=0) return res.status(400).json({error:"Invalid params."});

  const reqId = Math.random().toString(36).slice(2,9);
  addLog("info",`Req [${reqId}]: Reserve ${reqUnits}×${productId}@${warehouseId}. Acquiring lock…`,{requestId:reqId});

  try {
    return await withLock(`${productId}:${warehouseId}`, async () => {
      await runExpiryCheck();
      const client = await pool.connect();
      try {
        const { rows } = await client.query(`SELECT * FROM stocks WHERE product_id=$1 AND warehouse_id=$2`,[productId,warehouseId]);
        const stock = rows[0];
        if (!stock) { const b={error:"Stock not found"}; if(iKey) await redis.set(`idem:${iKey}`,{status:404,body:b},{ex:86400}); return res.status(404).json(b); }

        const avail = stock.total_units - stock.reserved_units;
        if (reqUnits > avail) {
          const b={error:"Not enough stock",requestedUnits:reqUnits,availableUnits:avail,totalUnits:stock.total_units,reservedUnits:stock.reserved_units};
          if(iKey) await redis.set(`idem:${iKey}`,{status:409,body:b},{ex:86400});
          addLog("warn",`Req [${reqId}]: 409 – requested ${reqUnits}, available ${avail}`,{requestId:reqId});
          return res.status(409).json(b);
        }

        await client.query(`UPDATE stocks SET reserved_units=reserved_units+$1 WHERE product_id=$2 AND warehouse_id=$3`,[reqUnits,productId,warehouseId]);
        const resId="res-"+Math.random().toString(36).slice(2,11);
        const expiresAt=Date.now()+10*60*1000, createdAt=Date.now();
        await client.query(
          `INSERT INTO reservations(id,product_id,warehouse_id,units,status,expires_at,created_at,idempotency_key) VALUES($1,$2,$3,$4,'pending',$5,$6,$7)`,
          [resId,productId,warehouseId,reqUnits,expiresAt,createdAt,iKey||null]
        );
        const newRes: Reservation={id:resId,productId,warehouseId,units:reqUnits,status:"pending",expiresAt,createdAt,idempotencyKey:iKey};
        addLog("success",`Req [${reqId}]: Reserved ${reqUnits} units (${resId}).`,{requestId:reqId});
        if(iKey) await redis.set(`idem:${iKey}`,{status:201,body:newRes},{ex:86400});
        return res.status(201).json(newRes);
      } finally { client.release(); addLog("info",`Req [${reqId}]: Lock released`,{requestId:reqId}); }
    });
  } catch(err:any) {
    addLog("error",`Req [${reqId}]: ${err.message}`);
    return res.status(503).json({error:"Service busy, retry."});
  }
});

app.post("/api/reservations/:id/confirm", async (req, res) => {
  const { id } = req.params;
  const iKey = (req.headers["idempotency-key"] as string) || req.body.idempotencyKey;
  if(iKey){ const c=await redis.get<any>(`idem:${iKey}`); if(c) return res.status(c.status).json(c.body); }
  await runExpiryCheck();
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT * FROM reservations WHERE id=$1`,[id]);
    if(!rows[0]) return res.status(404).json({error:"Not found"});
    const r=rows[0];
    return await withLock(`${r.product_id}:${r.warehouse_id}`, async () => {
      const {rows:fresh}=await client.query(`SELECT * FROM reservations WHERE id=$1`,[id]);
      const fr=fresh[0];
      if(fr.status==="released"){ const b={error:"Reservation expired.",status:"released"}; if(iKey) await redis.set(`idem:${iKey}`,{status:410,body:b},{ex:86400}); return res.status(410).json(b); }
      if(fr.status==="confirmed") return res.json({message:"Already confirmed.",reservation:dbRow(fr)});
      await client.query(`UPDATE stocks SET total_units=GREATEST(0,total_units-$1),reserved_units=GREATEST(0,reserved_units-$1) WHERE product_id=$2 AND warehouse_id=$3`,[fr.units,fr.product_id,fr.warehouse_id]);
      await client.query(`UPDATE reservations SET status='confirmed' WHERE id=$1`,[id]);
      addLog("success",`Confirmed ${id}. Stock decremented by ${fr.units}.`);
      const b={message:"Reservation confirmed.",reservation:dbRow({...fr,status:"confirmed"})};
      if(iKey) await redis.set(`idem:${iKey}`,{status:200,body:b},{ex:86400});
      return res.json(b);
    });
  } finally { client.release(); }
});

app.post("/api/reservations/:id/release", async (req, res) => {
  const { id } = req.params;
  await runExpiryCheck();
  const client = await pool.connect();
  try {
    const { rows } = await client.query(`SELECT * FROM reservations WHERE id=$1`,[id]);
    if(!rows[0]) return res.status(404).json({error:"Not found"});
    const r=rows[0];
    return await withLock(`${r.product_id}:${r.warehouse_id}`, async () => {
      const {rows:fresh}=await client.query(`SELECT * FROM reservations WHERE id=$1`,[id]);
      const fr=fresh[0];
      if(fr.status==="released") return res.json({message:"Already released.",reservation:dbRow(fr)});
      if(fr.status==="confirmed") return res.status(400).json({error:"Cannot release a confirmed reservation."});
      await client.query(`UPDATE stocks SET reserved_units=GREATEST(0,reserved_units-$1) WHERE product_id=$2 AND warehouse_id=$3`,[fr.units,fr.product_id,fr.warehouse_id]);
      await client.query(`UPDATE reservations SET status='released' WHERE id=$1`,[id]);
      addLog("success",`Released ${id}. ${fr.units} units returned.`);
      return res.json({message:"Reservation released.",reservation:dbRow({...fr,status:"released"})});
    });
  } finally { client.release(); }
});

app.post("/api/system/simulate-concurrency", async (req, res) => {
  const { productId, warehouseId, totalRequests, unitsPerRequest } = req.body;
  const count=parseInt(totalRequests||4,10), units=parseInt(unitsPerRequest||1,10);
  const simId=Math.random().toString(36).slice(2,9);
  addLog("info",`💻 Simulating ${count} concurrent checkouts for ${productId}@${warehouseId}`);

  const tasks=Array.from({length:count}).map((_,idx)=>
    new Promise<any>(async resolve=>{
      await new Promise(r=>setTimeout(r,idx*2));
      try {
        const result=await withLock(`${productId}:${warehouseId}`,async()=>{
          const client=await pool.connect();
          try {
            await runExpiryCheck();
            const {rows}=await client.query(`SELECT * FROM stocks WHERE product_id=$1 AND warehouse_id=$2`,[productId,warehouseId]);
            const s=rows[0];
            if(!s) return {index:idx,status:404,data:{error:"Not found"}};
            const avail=s.total_units-s.reserved_units;
            if(units>avail) return {index:idx,status:409,data:{error:"Not enough stock",availableUnits:avail}};
            await client.query(`UPDATE stocks SET reserved_units=reserved_units+$1 WHERE product_id=$2 AND warehouse_id=$3`,[units,productId,warehouseId]);
            const rId=`sim-res-${simId}-${idx}`;
            await client.query(`INSERT INTO reservations(id,product_id,warehouse_id,units,status,expires_at,created_at) VALUES($1,$2,$3,$4,'pending',$5,$6)`,[rId,productId,warehouseId,units,Date.now()+600000,Date.now()]);
            return {index:idx,status:201,data:{id:rId}};
          } finally { client.release(); }
        });
        resolve(result);
      } catch(e:any){ resolve({index:idx,status:500,data:{error:e.message}}); }
    })
  );

  const results=await Promise.all(tasks);
  const ok=results.filter(r=>r.status===201), bad=results.filter(r=>r.status===409);
  addLog("success",`💻 Sim done: ${ok.length} succeeded, ${bad.length} conflicted.`);
  res.json({message:"Simulation complete",totalSubmitted:count,successCount:ok.length,conflictCount:bad.length,runs:results});
});

export default app;
