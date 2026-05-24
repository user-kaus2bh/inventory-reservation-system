# Allo - Multi-Warehouse Inventory Holding & Reservation Engine

An enterprise-grade, full-stack inventory management and real-time checkout reservation system designed for multi-warehouse retail and D2C brands. This platform prevents shopping cart race conditions by providing **atomic, concurrency-safe reservation holds** during checkout, so customers only pay for stock they are guaranteed to receive.

---
##  Live Demo
https://inventory-reservation-system-one.vercel.app/

---

##  Key Features Built

1. **Atomic SKU Mutexes (Concurrency Protection)**
   - Protects against simultaneous checkouts of rare items (e.g., the last remaining chair in the London Warehouse).
   - Serializes incoming requests per Product/Warehouse key using a pure TypeScript **Key-Based Mutex**, preventing standard read-then-write asynchronous race hazards completely.

2. **Dual-Tier Hold Recycler**
   - Active background thread sweeps expired reservation holds every 5 seconds to return lost stock to the public pool automatically.
   - Lazy-cleanup sweep executes at the start of any database reads, guaranteeing no expired hold blocks subsequent buyers even if background cron loops are paused.

3. **Full-Capability Frontend Sandbox**
   - Interactive catalog list detailing real-time stock breakdowns of total units, held units, and actual available units across distinct logistics warehouses.
   - Active payment gateway simulator displaying live countdown timers down to the second, allowing manual release (aborts) or checkout confirmations that permanently decrement inventory counts.
   - Built-in **Concurrency Safety Drill** simulator allowing users to submit up to 15 concurrent checkout requests simultaneously in the exact same millisecond to witness lock resolution in real time.

4. **HTTP API Idempotency Key Preservation** *(Bonus)*
   - When enabled, submits keys alongside POST requests to make operations completely idempotent.
   - Handled server-side with an active cache table, returning prior 201 holds or 200 confirm responses instantaneously upon duplicate key matches, preventing duplicated stock holds on double clicks.

---

##  How it Works Under Concurrency (The Core Engine)

In Node.js, single-threaded synchronous blocks execute atomically. However, asynchronous operations (like DB lookups, API gateway routing, or simulation delays) break atomicity, exposing the server to race conditions. 

To solve this, we implemented a custom key-based queue/mutex:
```typescript
class KeyMutex {
  private locks = new Map<string, Promise<void>>();

  async acquire(key: string): Promise<() => void> {
    let release: () => void = () => {};
    const nextPromise = new Promise<void>((resolve) => { release = resolve; });
    const currentPromise = this.locks.get(key) || Promise.resolve();
    this.locks.set(key, nextPromise);

    await currentPromise;
    return () => {
      if (this.locks.get(key) === nextPromise) this.locks.delete(key);
      release();
    };
  }
}
```
When a reserve request arrives for a specific item-warehouse sku:
1. The server acquires a lock on that exact SKU string key (e.g. `prod-chair:wh-lon`).
2. Subsequent requests for that exact combination queue behind the current promise.
3. Inside the locked state, the server runs the expiry sweep, checks current inventory ratios, creates the pending reservation hold if available, increments `reservedUnits`, and releases the lock.
4. Exactly one client succeeds, and concurrent contestants gracefully receive a `409 Conflict` (Out of Stock) response.

---

##  Reservation Expiry Policy

Reservations auto-expire in **10 minutes**. The platform recycles these using a hybrid approach:
- **Active sweep worker**: On the Express backend, an active worker sweeps expired listings every 5 seconds via a node interval timer, recording warning events in the real-time execution log.
- **Lazy garbage collector**: All GET queries (`/api/products`, `/api/reservations`) perform a synchronous check-and-release pass, guaranteeing the absolute newest stock balances are served to users without stale lag.

---

##  API Endpoints Built

###  Product Catalog
- **GET** `/api/products`
  - *Returns:* Detailed list of inventory products paired with detailed multi-warehouse stock allocations (`{ availableUnits, totalUnits, reservedUnits }`).
- **GET** `/api/warehouses`
  - *Returns:* Registered distribution warehouses.

###  Reservations
- **POST** `/api/reservations`
  - *Expects:* `{ productId: string, warehouseId: string, units: number }`
  - *Headers:* `Idempotency-Key` (Optional)
  - *Behavior:* Attempts to hold the quantity under strict key lock. Returns `201 Created` with the reservation details or `409 Conflict` if stock is exhausted.
- **POST** `/api/reservations/:id/confirm`
  - *Behavior:* Confirms payment success and permanently decrements stock counts. Returns `410 Gone` if the reservation exceeded its clock limit.
- **POST** `/api/reservations/:id/release`
  - *Behavior:* Cancels hold immediately, returning reserved units to the general pool.

###  Utilities & Testing
- **GET** `/api/logs`
  - *Returns:* Live color-coded server logs of lock acquisitions, sweeps, and idempotency hits.
- **POST** `/api/system/reset`
  - *Behavior:* Re-seeds database stock pools back to default ratios.
- **POST** `/api/system/simulate-concurrency`
  - *Behavior:* Triggers simultaneous reservations to test race condition resilience.

---

##  Environmental & Dev Scripts
Runs on Port 3000 out-of-the-box.
- **Dev mode:** `npm run dev`
- **Prod Build:** `npm run build`
- **Prod Start:** `npm run start`
