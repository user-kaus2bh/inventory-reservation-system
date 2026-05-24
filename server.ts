import express from "express";
import path from "path";
import { createServer as createViteServer } from "vite";
import { 
  Product, 
  Warehouse, 
  Stock, 
  Reservation, 
  ServerLog, 
  ReservationStatus,
  ProductWithStocks,
  StockWithDetails
} from "./src/types.js";

// dhyaan se padh lo
class KeyMutex {
  private locks = new Map<string, Promise<void>>();

  async acquire(key: string): Promise<() => void> {
    let release: () => void = () => {};
    const nextPromise = new Promise<void>((resolve) => {
      release = resolve;
    });
    const currentPromise = this.locks.get(key) || Promise.resolve();
    this.locks.set(key, nextPromise);

    await currentPromise;
    return () => {
      if (this.locks.get(key) === nextPromise) {
        this.locks.delete(key);
      }
      release();
    };
  }
}

const mutex = new KeyMutex();

let products: Product[] = [];
let warehouses: Warehouse[] = [];
let stocks: Stock[] = [];
let reservations: Reservation[] = [];
let logs: ServerLog[] = [];

const idempotencyStore = new Map<string, { status: number; body: any }>();

function addLog(type: 'info' | 'success' | 'warn' | 'error', message: string, detail?: { requestId?: string; idempotencyKey?: string }) {
  const log: ServerLog = {
    id: Math.random().toString(36).substring(2, 9),
    timestamp: Date.now(),
    type,
    message,
    requestId: detail?.requestId,
    idempotencyKey: detail?.idempotencyKey
  };
  logs.unshift(log);
  if (logs.length > 200) {
    logs.pop();
  }
  const typeIcons = { info: 'ℹ️', success: '✅', warn: '⚠️', error: '❌' };
  console.log(`${typeIcons[type]} [${new Date().toISOString()}] ${message}`);
}

function initializeDatabase() {
  products = [
    {
      id: "prod-chair",
      name: "Allo Ergo Chair v2",
      description: "Highly ergonomic task chair with 3D armrests and carbon-reinforced auto-harmonizing tilt mechanism.",
      price: 349.00,
      imageUrl: "https://images.unsplash.com/photo-1505797149-43b0069ec26b?auto=format&fit=crop&w=400&q=80"
    },
    {
      id: "prod-kbd",
      name: "Allo Mech Keyboard",
      description: "Compact 75% mechanical keyboard with factory-lubed linear switches and high-density acoustic dampening.",
      price: 189.00,
      imageUrl: "https://images.unsplash.com/photo-1587829741301-dc798b83add3?auto=format&fit=crop&w=400&q=80"
    },
    {
      id: "prod-desk",
      name: "Allo Smart Standing Desk",
      description: "Dual-motor height adjustable desk with anti-collision safety sensors and discrete cable management tray.",
      price: 699.00,
      imageUrl: "https://images.unsplash.com/photo-1595515106969-1ce29566ff1c?auto=format&fit=crop&w=400&q=80"
    },
    {
      id: "prod-backpack",
      name: "Allo Nomad Travel Pack",
      description: "Waterproof commuter pack with dedicated 16-inch laptop pocket and quick-access magnetic modular pockets.",
      price: 129.00,
      imageUrl: "https://images.unsplash.com/photo-1553062407-98eeb64c6a62?auto=format&fit=crop&w=400&q=80"
    },
    {
      id: "prod-mug",
      name: "Allo Ceramic Mug",
      description: "Double-walled ceramic mug with premium matte finish and thermal retention lid.",
      price: 29.00,
      imageUrl: "https://images.unsplash.com/photo-1514432324607-a09d9b4aefdd?auto=format&fit=crop&w=400&q=80"
    }
  ];

  warehouses = [
    {
      id: "wh-sfo",
      name: "San Francisco Logistics (US-West)",
      location: "San Francisco, CA"
    },
    {
      id: "wh-nyc",
      name: "New York Fulfillment (US-East)",
      location: "Brooklyn, NY"
    },
    {
      id: "wh-lon",
      name: "London Distribution (UK-South)",
      location: "London, UK"
    }
  ];

  stocks = [
    { productId: "prod-chair", warehouseId: "wh-sfo", totalUnits: 12, reservedUnits: 0 },
    { productId: "prod-chair", warehouseId: "wh-nyc", totalUnits: 8, reservedUnits: 0 },
    { productId: "prod-chair", warehouseId: "wh-lon", totalUnits: 1, reservedUnits: 0 },

    { productId: "prod-kbd", warehouseId: "wh-sfo", totalUnits: 5, reservedUnits: 0 },
    { productId: "prod-kbd", warehouseId: "wh-nyc", totalUnits: 15, reservedUnits: 0 },
    { productId: "prod-kbd", warehouseId: "wh-lon", totalUnits: 3, reservedUnits: 0 },

    { productId: "prod-desk", warehouseId: "wh-sfo", totalUnits: 4, reservedUnits: 0 },
    { productId: "prod-desk", warehouseId: "wh-nyc", totalUnits: 2, reservedUnits: 0 },
    { productId: "prod-desk", warehouseId: "wh-lon", totalUnits: 0, reservedUnits: 0 },

    { productId: "prod-backpack", warehouseId: "wh-sfo", totalUnits: 10, reservedUnits: 0 },
    { productId: "prod-backpack", warehouseId: "wh-nyc", totalUnits: 20, reservedUnits: 0 },
    { productId: "prod-backpack", warehouseId: "wh-lon", totalUnits: 5, reservedUnits: 0 },

    { productId: "prod-mug", warehouseId: "wh-sfo", totalUnits: 2, reservedUnits: 0 },
    { productId: "prod-mug", warehouseId: "wh-nyc", totalUnits: 1, reservedUnits: 0 },
    { productId: "prod-mug", warehouseId: "wh-lon", totalUnits: 1, reservedUnits: 0 }
  ];

  reservations = [];
  idempotencyStore.clear();
  logs = [];
  addLog('success', 'Database re-seeded successfully with products, warehouses and starting stock ratios.');
}

function runExpiryCheck() {
  const now = Date.now();
  let expiredCount = 0;

  for (const res of reservations) {
    if (res.status === 'pending' && res.expiresAt <= now) {
      res.status = 'released';
      
      const stock = stocks.find(s => s.productId === res.productId && s.warehouseId === res.warehouseId);
      if (stock) {
        stock.reservedUnits = Math.max(0, stock.reservedUnits - res.units);
      }
      expiredCount++;
      addLog('warn', `Reservation ${res.id} auto-expired and released. ${res.units} units returned to product SKU ${res.productId} stock.`);
    }
  }

  return expiredCount;
}

initializeDatabase();

async function startServer() {
  const app = express();
  const PORT = 3000;

  app.use(express.json());

  setInterval(() => {
    runExpiryCheck();
  }, 5000);

  app.get("/api/logs", (req, res) => {
    runExpiryCheck();
    res.json(logs);
  });

  app.post("/api/system/reset", (req, res) => {
    initializeDatabase();
    res.json({ message: "System database successfully re-seeded." });
  });

  app.get("/api/warehouses", (req, res) => {
    res.json(warehouses);
  });

  app.get("/api/products", (req, res) => {
    runExpiryCheck();

    const response: ProductWithStocks[] = products.map(prod => {
      const productStocks: StockWithDetails[] = stocks
        .filter(s => s.productId === prod.id)
        .map(s => {
          const wh = warehouses.find(w => w.id === s.warehouseId)!;
          return {
            productId: s.productId,
            warehouseId: s.warehouseId,
            warehouseName: wh?.name || "Unknown Warehouse",
            warehouseLocation: wh?.location || "Unknown Location",
            totalUnits: s.totalUnits,
            reservedUnits: s.reservedUnits,
            availableUnits: Math.max(0, s.totalUnits - s.reservedUnits)
          };
        });

      return {
        ...prod,
        stocks: productStocks
      };
    });

    res.json(response);
  });

  app.get("/api/reservations", (req, res) => {
    runExpiryCheck();
    res.json(reservations);
  });

  app.get("/api/reservations/:id", (req, res) => {
    runExpiryCheck();
    const { id } = req.params;
    const reservation = reservations.find(r => r.id === id);
    if (!reservation) {
      return res.status(404).json({ error: "Reservation not found" });
    }
    res.json(reservation);
  });

  app.post("/api/reservations", async (req, res) => {
    const idempotencyKey = req.headers['idempotency-key'] as string || req.body.idempotencyKey;
    if (idempotencyKey) {
      const cached = idempotencyStore.get(idempotencyKey);
      if (cached) {
        addLog('info', `Idempotent Match: Returning cached response for reservation creation (Key: ${idempotencyKey})`, { idempotencyKey });
        return res.status(cached.status).json(cached.body);
      }
    }

    const { productId, warehouseId, units } = req.body;
    const requestedUnits = parseInt(units, 10);

    if (!productId || !warehouseId || isNaN(requestedUnits) || requestedUnits <= 0) {
      return res.status(400).json({ error: "Invalid product, warehouse, or units amount." });
    }

    const reqId = Math.random().toString(36).substring(2, 9);
    addLog('info', `Req [${reqId}]: Request received to reserve ${requestedUnits} units of ${productId} in ${warehouseId}. Acquiring Lock...`, { requestId: reqId });

    const skuKey = `${productId}:${warehouseId}`;
    const releaseLock = await mutex.acquire(skuKey);

    try {
      runExpiryCheck();

      const stock = stocks.find(s => s.productId === productId && s.warehouseId === warehouseId);
      if (!stock) {
        const errorBody = { error: "Target warehouse stock allocation not found." };
        if (idempotencyKey) idempotencyStore.set(idempotencyKey, { status: 404, body: errorBody });
        addLog('error', `Req [${reqId}]: Stock level record not found for SKU ${skuKey}`, { requestId: reqId });
        return res.status(404).json(errorBody);
      }

      const availableUnits = stock.totalUnits - stock.reservedUnits;
      if (requestedUnits > availableUnits) {
        const errorBody = { 
          error: "Not enough stock available", 
          requestedUnits, 
          availableUnits, 
          totalUnits: stock.totalUnits,
          reservedUnits: stock.reservedUnits
        };
        if (idempotencyKey) idempotencyStore.set(idempotencyKey, { status: 409, body: errorBody });
        addLog('warn', `Req [${reqId}]: 409 Conflict. Requested: ${requestedUnits}, Available: ${availableUnits} for SKU ${skuLockLabel(productId, warehouseId)}`, { requestId: reqId });
        return res.status(409).json(errorBody);
      }

      stock.reservedUnits += requestedUnits;
      const reservationId = "res-" + Math.random().toString(36).substring(2, 11);
      const expiresAt = Date.now() + 10 * 60 * 1000;

      const newReservation: Reservation = {
        id: reservationId,
        productId,
        warehouseId,
        units: requestedUnits,
        status: 'pending',
        createdAt: Date.now(),
        expiresAt,
        idempotencyKey
      };

      reservations.push(newReservation);

      addLog('success', `Req [${reqId}]: Reserved ${requestedUnits} units successfully (Res ID: ${reservationId}). Expiry set in 10 mins.`, { requestId: reqId });

      if (idempotencyKey) {
        idempotencyStore.set(idempotencyKey, { status: 201, body: newReservation });
      }

      return res.status(201).json(newReservation);

    } finally {
      releaseLock();
      addLog('info', `Req [${reqId}]: Lock released for SKU ${skuKey}`, { requestId: reqId });
    }
  });

  app.post("/api/reservations/:id/confirm", async (req, res) => {
    const { id } = req.params;
    
    const idempotencyKey = req.headers['idempotency-key'] as string || req.body.idempotencyKey;
    if (idempotencyKey) {
      const cached = idempotencyStore.get(idempotencyKey);
      if (cached) {
        addLog('info', `Idempotent Match: Returning cached response for confirmation (Key: ${idempotencyKey})`, { idempotencyKey });
        return res.status(cached.status).json(cached.body);
      }
    }

    const reqId = Math.random().toString(36).substring(2, 9);
    addLog('info', `Confirm [${reqId}]: Request to Confirm Reservation ${id}. Acquiring Lock...`, { requestId: reqId });

    runExpiryCheck();
    const reservation = reservations.find(r => r.id === id);
    if (!reservation) {
      const errorBody = { error: "Reservation ID not found." };
      addLog('error', `Confirm [${reqId}]: Target reservation ${id} does not exist.`, { requestId: reqId });
      return res.status(404).json(errorBody);
    }

    const skuKey = `${reservation.productId}:${reservation.warehouseId}`;
    const releaseLock = await mutex.acquire(skuKey);

    try {
      runExpiryCheck();

      if (reservation.status === 'released') {
        const errorBody = { 
          error: "Reservation has expired and been automatically released. Product units returned to general inventory pool.",
          status: 'released'
        };
        if (idempotencyKey) idempotencyStore.set(idempotencyKey, { status: 410, body: errorBody });
        addLog('warn', `Confirm [${reqId}]: 410 Gone. Reservation ${id} expired before payment confirmation completed.`, { requestId: reqId });
        return res.status(410).json(errorBody);
      }

      if (reservation.status === 'confirmed') {
        const okBody = { message: "Reservation already confirmed.", reservation };
        addLog('info', `Confirm [${reqId}]: Reservation ${id} is already in 'confirmed' status.`, { requestId: reqId });
        return res.status(200).json(okBody);
      }

      const stock = stocks.find(s => s.productId === reservation.productId && s.warehouseId === reservation.warehouseId);
      if (stock) {
        stock.totalUnits = Math.max(0, stock.totalUnits - reservation.units);
        stock.reservedUnits = Math.max(0, stock.reservedUnits - reservation.units);
      }

      reservation.status = 'confirmed';

      addLog('success', `Confirm [${reqId}]: Reservation ${id} confirmed! Payment successful. Stock permanently decremented by ${reservation.units} units.`, { requestId: reqId });

      const successBody = { message: "Reservation confirmed and checkout completed.", reservation };
      if (idempotencyKey) {
        idempotencyStore.set(idempotencyKey, { status: 200, body: successBody });
      }

      return res.status(200).json(successBody);

    } finally {
      releaseLock();
      addLog('info', `Confirm [${reqId}]: Lock released for SKU ${skuKey}`, { requestId: reqId });
    }
  });

  app.post("/api/reservations/:id/release", async (req, res) => {
    const { id } = req.params;
    const reqId = Math.random().toString(36).substring(2, 9);
    
    addLog('info', `Release [${reqId}]: Request to Release Reservation ${id}. Acquiring Lock...`, { requestId: reqId });

    runExpiryCheck();
    const reservation = reservations.find(r => r.id === id);
    if (!reservation) {
      addLog('error', `Release [${reqId}]: Reservation ID ${id} not found.`, { requestId: reqId });
      return res.status(404).json({ error: "Reservation ID not found." });
    }

    const skuKey = `${reservation.productId}:${reservation.warehouseId}`;
    const releaseLock = await mutex.acquire(skuKey);

    try {
      runExpiryCheck();

      if (reservation.status === 'released') {
        addLog('info', `Release [${reqId}]: Reservation ${id} is already released.`, { requestId: reqId });
        return res.json({ message: "Reservation already released.", reservation });
      }

      if (reservation.status === 'confirmed') {
        addLog('warn', `Release [${reqId}]: Cannot release reservation ${id}; it has already been finalized and PAID.`, { requestId: reqId });
        return res.status(400).json({ error: "Cannot release a confirmed/purchased reservation.", reservation });
      }

      const stock = stocks.find(s => s.productId === reservation.productId && s.warehouseId === reservation.warehouseId);
      if (stock) {
        stock.reservedUnits = Math.max(0, stock.reservedUnits - reservation.units);
      }

      reservation.status = 'released';

      addLog('success', `Release [${reqId}]: Reservation ${id} has been manually cancelled and units released to open inventories.`, { requestId: reqId });

      return res.json({ message: "Reservation released and stock returned.", reservation });

    } finally {
      releaseLock();
      addLog('info', `Release [${reqId}]: Lock released for SKU ${skuKey}`, { requestId: reqId });
    }
  });

  app.post("/api/system/simulate-concurrency", async (req, res) => {
    const { productId, warehouseId, totalRequests, unitsPerRequest } = req.body;
    const count = parseInt(totalRequests || 4, 10);
    const units = parseInt(unitsPerRequest || 1, 10);

    const simulationId = Math.random().toString(36).substring(2, 9);
    addLog('info', `💻 Simulating ${count} simultaneous checkouts for SKU ${skuLockLabel(productId, warehouseId)} (qty: ${units} each)`);

    const reservationRequests = Array.from({ length: count }).map((_, idx) => {
      return new Promise<{ index: number; status: number; data: any }>(async (resolve) => {
        await new Promise((r) => setTimeout(r, idx * 2));

        const payload = { productId, warehouseId, units: units, idempotencyKey: `sim-key-${simulationId}-${idx}` };
        
        try {
          const skuKey = `${productId}:${warehouseId}`;
          const releaseLock = await mutex.acquire(skuKey);
          runExpiryCheck();

          const stock = stocks.find(s => s.productId === productId && s.warehouseId === warehouseId);
          if (!stock) {
            releaseLock();
            return resolve({ index: idx, status: 404, data: { error: "Not found" } });
          }

          const availableUnits = stock.totalUnits - stock.reservedUnits;
          if (units > availableUnits) {
            const errResult = { error: "Not enough stock available", requestedUnits: units, availableUnits };
            releaseLock();
            return resolve({ index: idx, status: 409, data: errResult });
          }

          stock.reservedUnits += units;
          const reservationId = `sim-res-${simulationId}-${idx}`;
          const expiresAt = Date.now() + 10 * 60 * 1000;

          const newRes: Reservation = {
            id: reservationId,
            productId,
            warehouseId,
            units,
            status: 'pending',
            createdAt: Date.now(),
            expiresAt
          };

          reservations.push(newRes);
          releaseLock();
          resolve({ index: idx, status: 201, data: newRes });

        } catch (err: any) {
          resolve({ index: idx, status: 500, data: { error: err.message } });
        }
      });
    });

    const results = await Promise.all(reservationRequests);
    
    const successes = results.filter(r => r.status === 201);
    const conflicts = results.filter(r => r.status === 409);

    addLog('success', `💻 Concurrency Simulator Completed: out of ${count} requests, ${successes.length} reservation holds succeeded, ${conflicts.length} failed with 409 Conflict.`);

    res.json({
      message: "Concurrency simulator execution details",
      totalSubmitted: count,
      successCount: successes.length,
      conflictCount: conflicts.length,
      runs: results
    });
  });

  function skuLockLabel(prodId: string, whId: string) {
    const prod = products.find(p => p.id === prodId)?.name || prodId;
    const wh = warehouses.find(w => w.id === whId)?.name || whId;
    return `"${prod}" at "${wh}"`;
  }

  if (process.env.NODE_ENV !== "production") {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: "spa",
    });
    app.use(vite.middlewares);
  } else {
    const distPath = path.join(process.cwd(), 'dist');
    app.use(express.static(distPath));
    app.get('*', (req, res) => {
      res.sendFile(path.join(distPath, 'index.html'));
    });
  }

  app.listen(PORT, "0.0.0.0", () => {
    addLog('info', `Server running in ${process.env.NODE_ENV || 'development'} mode on http://localhost:${PORT}`);
  });
}

startServer().catch((error) => {
  addLog('error', `Server crashed starting error: ${error.message}`);
});
