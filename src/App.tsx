import React, { useState, useEffect } from 'react';
import { 
  ProductWithStocks, 
  Reservation, 
  ServerLog, 
  Warehouse 
} from './types.js';
import LogsPanel from './components/LogsPanel.tsx';
import ConcurrencySimulator from './components/ConcurrencySimulator.tsx';
import { 
  Warehouse as WarehouseIcon, 
  Timer, 
  ShoppingBag, 
  Package, 
  Clock, 
  CreditCard, 
  Trash2, 
  Plus, 
  Minus, 
  Database, 
  AlertCircle, 
  XSquare, 
  CheckCircle2, 
  RotateCcw, 
  Info, 
  ShieldCheck, 
  Zap,
  Hash
} from 'lucide-react';

export default function App() {
  // dhyaan se padh lo
  const [products, setProducts] = useState<ProductWithStocks[]>([]);
  const [warehouses, setWarehouses] = useState<Warehouse[]>([]);
  const [reservations, setReservations] = useState<Reservation[]>([]);
  const [logs, setLogs] = useState<ServerLog[]>([]);

  const [selectedStocks, setSelectedStocks] = useState<Record<string, string>>({});
  const [quantities, setQuantities] = useState<Record<string, number>>({});

  const [isLoading, setIsLoading] = useState(false);
  const [isResetting, setIsResetting] = useState(false);
  const [logsRefreshing, setLogsRefreshing] = useState(false);
  const [systemAlert, setSystemAlert] = useState<{ type: 'success' | 'warn' | 'error'; message: string } | null>(null);

  const [useIdempotency, setUseIdempotency] = useState(false);
  const [customIdempotencyKey, setCustomIdempotencyKey] = useState(`idem-${Math.random().toString(36).substring(2, 8)}`);

  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const ticker = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => clearInterval(ticker);
  }, []);

  async function fetchSystemState() {
    try {
      const [resProd, resRes, resLogs] = await Promise.all([
        fetch('/api/products'),
        fetch('/api/reservations'),
        fetch('/api/logs')
      ]);

      if (resProd.ok) {
        const prodData = await resProd.ok ? await resProd.json() : [];
        setProducts(prodData);
        
        const initialSelections: Record<string, string> = {};
        const initialQuantities: Record<string, number> = {};
        for (const p of prodData) {
          if (p.stocks.length > 0) {
            const firstStock = p.stocks.find((s: any) => s.availableUnits > 0) || p.stocks[0];
            initialSelections[p.id] = firstStock.warehouseId;
            initialQuantities[p.id] = 1;
          }
        }
        setSelectedStocks(prev => ({ ...initialSelections, ...prev }));
        setQuantities(prev => ({ ...initialQuantities, ...prev }));
      }

      if (resRes.ok) {
        const reservationsData = await resRes.json();
        setReservations(reservationsData);
      }

      if (resLogs.ok) {
        const logsData = await resLogs.json();
        setLogs(logsData);
      }
    } catch (err) {
      console.error("Error synchronizing backend application state:", err);
    }
  }

  async function fetchWarehouses() {
    try {
      const res = await fetch('/api/warehouses');
      if (res.ok) {
        const data = await res.json();
        setWarehouses(data);
      }
    } catch (err) {
      console.error("Failed to load warehouse directory:", err);
    }
  }

  useEffect(() => {
    fetchWarehouses();
    fetchSystemState();

    const interval = setInterval(() => {
      fetchSystemState();
    }, 3500);

    return () => clearInterval(interval);
  }, []);

  async function handleRefreshLogs() {
    setLogsRefreshing(true);
    try {
      const res = await fetch('/api/logs');
      if (res.ok) {
        const logsData = await res.json();
        setLogs(logsData);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLogsRefreshing(false);
    }
  }

  async function handleClearLogs() {
    setLogs([]);
  }

  async function handlePurgeAndSeed() {
    setIsResetting(true);
    setSystemAlert(null);
    try {
      const res = await fetch('/api/system/reset', { method: 'POST' });
      if (res.ok) {
        await fetchSystemState();
        setSystemAlert({
          type: 'success',
          message: 'Express database re-seeded! Stock ratios restored to baseline standards.'
        });
        setCustomIdempotencyKey(`idem-${Math.random().toString(36).substring(2, 8)}`);
      }
    } catch (err) {
      setSystemAlert({
        type: 'error',
        message: 'Could not communicate database reseed action to server.'
      });
    } finally {
      setIsResetting(false);
    }
  }

  async function handleReserve(productId: string) {
    setIsLoading(true);
    setSystemAlert(null);

    const warehouseId = selectedStocks[productId];
    const qty = quantities[productId] || 1;

    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (useIdempotency) {
      headers['Idempotency-Key'] = customIdempotencyKey;
    }

    try {
      const res = await fetch('/api/reservations', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          productId,
          warehouseId,
          units: qty,
          idempotencyKey: useIdempotency ? customIdempotencyKey : undefined
        })
      });

      const body = await res.json();

      if (res.status === 201) {
        setSystemAlert({
          type: 'success',
          message: `Stock reservation created! Held ${qty} unit(s) for 10 minutes. Proceed to payment below.`
        });
        if (useIdempotency) {
          setCustomIdempotencyKey(`idem-${Math.random().toString(36).substring(2, 8)}`);
        }
        await fetchSystemState();
      } else if (res.status === 409) {
        setSystemAlert({
          type: 'error',
          message: `409 Conflict: ${body.error || 'Insufficient stock'}. Available units remaining: ${body.availableUnits ?? 0}.`
        });
        await fetchSystemState();
      } else {
        setSystemAlert({
          type: 'error',
          message: `Failed: ${body.error || 'Server rejected the reservation hold.'}`
        });
      }
    } catch (err) {
      setSystemAlert({
        type: 'error',
        message: 'Network execution error during stock reservation.'
      });
    } finally {
      setIsLoading(false);
    }
  }

  async function handleConfirmReservation(reservationId: string) {
    setIsLoading(true);
    setSystemAlert(null);

    const headers: Record<string, string> = {
      'Content-Type': 'application/json'
    };
    if (useIdempotency) {
      headers['Idempotency-Key'] = `${customIdempotencyKey}-confirm`;
    }

    try {
      const res = await fetch(`/api/reservations/${reservationId}/confirm`, {
        method: 'POST',
        headers,
        body: JSON.stringify({
          idempotencyKey: useIdempotency ? `${customIdempotencyKey}-confirm` : undefined
        })
      });

      const body = await res.json();

      if (res.status === 200) {
        setSystemAlert({
          type: 'success',
          message: `Order completed! Payment captured, invoice drafted, and warehouse dispatched.`
        });
        await fetchSystemState();
      } else if (res.status === 410) {
        setSystemAlert({
          type: 'error',
          message: `410 Gone: Reservation has expired! The units have already been released back to general retail stock.`
        });
        await fetchSystemState();
      } else {
        setSystemAlert({
          type: 'error',
          message: `Checkout Error: ${body.error || 'Could not verify payment hold.'}`
        });
      }
    } catch (err) {
      setSystemAlert({
        type: 'error',
        message: 'Error confirming payment processing.'
      });
    } finally {
      setIsLoading(false);
    }
  }

  async function handleReleaseReservation(reservationId: string) {
    setIsLoading(true);
    setSystemAlert(null);

    try {
      const res = await fetch(`/api/reservations/${reservationId}/release`, {
        method: 'POST'
      });

      const body = await res.json();

      if (res.status === 200) {
        setSystemAlert({
          type: 'warn',
          message: 'Hold cancelled. Stock returned safely.'
        });
        await fetchSystemState();
      } else {
        setSystemAlert({
          type: 'error',
          message: `Release Error: ${body.error || 'Could not liberate stock allocations.'}`
        });
      }
    } catch (err) {
      setSystemAlert({
        type: 'error',
        message: 'Network issue cancelling hold.'
      });
    } finally {
      setIsLoading(false);
    }
  }

  function triggerManualIdempotencyRetry(productId: string) {
    handleReserve(productId);
  }

  const pendingReservations = reservations.filter(r => r.status === 'pending');
  const pastReservations = reservations.filter(r => r.status !== 'pending');

  return (
    <div id="app-root" className="min-h-screen bg-slate-100 text-slate-800 antialiased py-4 px-4 font-sans">
      <div className="max-w-7xl mx-auto flex flex-col gap-5 bg-white border-2 border-slate-300 rounded shadow-xs p-5">
        {systemAlert && (
          <div 
            id="system-banner" 
            className={`p-3 rounded border flex items-start gap-2 text-xs font-semibold ${
              systemAlert.type === 'success' 
                ? 'bg-emerald-150 border-emerald-400 text-emerald-950 bg-emerald-50' 
                : systemAlert.type === 'warn'
                ? 'bg-amber-100 border-amber-400 text-amber-950 bg-amber-50'
                : 'bg-red-100 border-red-400 text-red-950 bg-red-50'
            }`}
          >
            {systemAlert.type === 'success' ? '✅ ' : systemAlert.type === 'warn' ? '⚠️ ' : '❌ '}
            <div className="flex-1">
              {systemAlert.message}
            </div>
            <button 
              type="button" 
              onClick={() => setSystemAlert(null)} 
              className="text-slate-500 hover:text-slate-800 font-bold border border-slate-300 px-1.5 rounded bg-white cursor-pointer text-[10px]"
            >
              Close
            </button>
          </div>
        )}

        {/* Platform Header Navigation */}
        <header className="border-b-2 border-slate-200 bg-slate-50 p-4 rounded flex flex-col md:flex-row md:items-center justify-between gap-4">
          <div>
            <h1 className="text-lg font-bold text-slate-900">📦 Reserve Stock in a New Way</h1>
            <p className="text-xs text-slate-600 mt-1 max-w-xl">
              A responsive web tool to reserve stocks, manage active checkout holds, and simulate concurrent race conditions.
            </p>
          </div>
          
          <div className="flex items-center flex-wrap gap-2 text-xs">
            <button
              type="button"
              onClick={handlePurgeAndSeed}
              disabled={isResetting}
              className="bg-white border-2 border-slate-300 hover:bg-slate-100 text-slate-800 font-bold px-3 py-1.5 rounded text-xs flex items-center gap-1 active:scale-95 cursor-pointer"
            >
              <Database size={12} className={isResetting ? 'animate-pulse' : ''} />
              {isResetting ? 'Re-loading...' : 'Reset DB/Stock Database'}
            </button>
            <div className="bg-emerald-100 text-emerald-800 border border-emerald-300 px-2 py-1 rounded font-bold text-[11px]">
              Lock Engine: ONLINE
            </div>
            <div className="p-1 px-2.5 bg-slate-200 border border-slate-300 rounded font-mono text-[11px] text-slate-700">
              Clock: {new Date(now).toISOString().slice(11, 19)} UTC
            </div>
          </div>
        </header>

        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">

          <div className="lg:col-span-2 flex flex-col gap-6">

            {pendingReservations.length > 0 && (
              <div id="checkout-queue-visual" className="flex flex-col gap-3 p-4 bg-amber-50 border-2 border-amber-300 rounded">
                <div className="flex items-center justify-between border-b border-amber-200 pb-2">
                  <h2 className="text-xs font-bold uppercase text-amber-900 flex items-center gap-1">
                    <Timer size={14} className="text-amber-700 animate-pulse" />
                    ⚠️ Current Active Stock Holds
                  </h2>
                  <span className="text-xs font-bold text-amber-800 bg-amber-100 px-2 py-0.5 rounded border border-amber-200">
                    {pendingReservations.length} item(s) locked
                  </span>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {pendingReservations.map((res) => {
                    const product = products.find(p => p.id === res.productId);
                    const warehouse = warehouses.find(w => w.id === res.warehouseId);
                    
                    const secondsLeft = Math.max(0, Math.floor((res.expiresAt - now) / 1000));
                    const isExpired = secondsLeft <= 0;
                    const minutes = Math.floor(secondsLeft / 60);
                    const seconds = secondsLeft % 60;
                    const timerText = isExpired 
                      ? "EXPIRED" 
                      : `${minutes.toString().padStart(2, '0')}:${seconds.toString().padStart(2, '0')}`;

                    const isUrgent = secondsLeft < 90 && !isExpired;
                    const progressPercent = Math.min(100, Math.max(0, (secondsLeft / 600) * 100));

                    return (
                      <div 
                        key={res.id} 
                        id={`checkout-card-${res.id}`}
                        className="bg-white border-2 border-amber-400 p-4 text-slate-900 rounded flex flex-col gap-3 justify-between"
                      >
                        <div className="flex items-center justify-between border-b pb-1">
                          <span className="font-bold text-xs text-amber-800 uppercase tracking-widest">
                            🎟️ TICKET: #{res.id.slice(-5).toUpperCase()}
                          </span>
                          <span className="text-[10px] font-mono text-slate-500">
                            ID: {res.id}
                          </span>
                        </div>

                        <div>
                          <p className="font-bold text-sm text-slate-800">{product?.name || res.productId}</p>
                          <p className="text-xs text-slate-600 mt-0.5">
                            Warehouse: {warehouse?.name || res.warehouseId}
                          </p>
                          
                          <div className="flex items-baseline gap-1 mt-2">
                            <span className={`text-2xl font-bold font-mono tracking-tight ${isUrgent ? 'text-red-600 animate-pulse' : 'text-slate-800'}`}>
                              ⏳ {timerText}
                            </span>
                            <span className="text-[10px] font-semibold text-slate-500">remaining</span>
                          </div>

                          <div className="w-full h-2 bg-slate-200 mt-2 rounded overflow-hidden border border-slate-300">
                            <div 
                              className={`h-full transition-all duration-1000 ${isUrgent ? 'bg-red-500 animate-pulse' : 'bg-amber-500'}`} 
                              style={{ width: `${progressPercent}%` }}
                            ></div>
                          </div>
                        </div>

                        <div className="pt-2 border-t text-xs font-mono text-slate-700 space-y-0.5">
                          <div className="flex justify-between">
                            <span>Locked Qty:</span>
                            <span className="font-bold text-slate-900">{res.units} unit(s)</span>
                          </div>
                          <div className="flex justify-between">
                            <span>Total Price:</span>
                            <span className="font-bold text-slate-900">${((product?.price || 0) * res.units).toFixed(2)}</span>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2 pt-1">
                          <button
                            type="button"
                            onClick={() => handleReleaseReservation(res.id)}
                            className="py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 border border-slate-300 rounded font-bold text-xs uppercase cursor-pointer text-center"
                          >
                            Cancel Hold
                          </button>
                          <button
                            type="button"
                            onClick={() => handleConfirmReservation(res.id)}
                            disabled={isExpired}
                            className={`py-1.5 rounded font-bold text-xs uppercase text-white shadow-xs flex items-center justify-center gap-1 cursor-pointer ${
                              isExpired 
                                ? 'bg-slate-300 text-slate-500 cursor-not-allowed opacity-50'
                                : 'bg-blue-600 hover:bg-blue-700 border border-blue-850'
                            }`}
                          >
                            <CreditCard size={11} />
                            Buy / Pay Now
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="bg-white rounded border-2 border-slate-300 p-4">
              <div className="flex items-center justify-between mb-4 border-b pb-2">
                <div className="flex items-center gap-2">
                  <ShoppingBag size={16} className="text-slate-600" />
                  <h2 className="text-sm font-bold text-slate-900 uppercase">🛍️ Available Items In Stock</h2>
                </div>
                <span className="text-xs font-semibold text-slate-500">{products.length} products total</span>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                {products.length === 0 ? (
                  <div className="col-span-2 py-10 text-center text-slate-500 italic text-xs">
                    Loading database items...
                  </div>
                ) : (
                  products.map((prod) => {
                    const prodQty = quantities[prod.id] || 1;
                    const chosenWarehouseId = selectedStocks[prod.id] || prod.stocks[0]?.warehouseId;
                    const activeStock = prod.stocks.find(s => s.warehouseId === chosenWarehouseId);
                    const isOutOfStock = !activeStock || activeStock.availableUnits <= 0;

                    return (
                      <div 
                        key={prod.id} 
                        id={`product-card-${prod.id}`}
                        className="border-2 border-slate-300 rounded overflow-hidden flex flex-col bg-slate-50"
                      >
                        <div className="relative h-32 w-full bg-slate-200 border-b border-slate-300">
                          <img 
                            src={prod.imageUrl} 
                            alt={prod.name} 
                            className="h-full w-full object-cover opacity-90"
                            referrerPolicy="no-referrer"
                          />
                          <span className="absolute bottom-2 right-2 bg-slate-900 text-white font-mono font-bold text-xs py-0.5 px-2 rounded border border-slate-700">
                            ${prod.price.toFixed(2)}
                          </span>
                        </div>

                        <div className="p-3 flex-1 flex flex-col justify-between gap-3 bg-white">
                          <div>
                            <h3 className="font-bold text-slate-900 text-sm">{prod.name}</h3>
                            <p className="text-[11px] text-slate-500 mt-0.5 leading-tight">
                              {prod.description}
                            </p>
                          </div>

                          <div className="bg-slate-50 rounded p-2.5 border border-slate-300 space-y-2">
                            <span className="text-[10px] uppercase font-bold text-slate-600 block">👇 Select Warehouse of Origin:</span>
                            
                            <div className="space-y-1">
                              {prod.stocks.map((stock) => {
                                const isCurrent = chosenWarehouseId === stock.warehouseId;
                                const isSoldOut = stock.availableUnits <= 0;
                                return (
                                  <button
                                    key={stock.warehouseId}
                                    type="button"
                                    onClick={() => setSelectedStocks(prev => ({ ...prev, [prod.id]: stock.warehouseId }))}
                                    className={`w-full text-left rounded p-1.5 flex items-center justify-between border-2 text-xs cursor-pointer transition-all ${
                                      isCurrent 
                                        ? 'bg-amber-100/50 border-amber-500 text-slate-900 font-bold' 
                                        : 'bg-white border-slate-200 text-slate-700 hover:bg-slate-100'
                                    }`}
                                  >
                                    <span className="flex items-center gap-1 text-[11px]">
                                      🏢 {stock.warehouseName.split(' ')[0]}
                                    </span>
                                    <div className="text-right">
                                      {isSoldOut ? (
                                        <span className="text-[9px] text-red-600 font-bold uppercase">SOLD OUT</span>
                                      ) : (
                                        <div className="flex gap-1 items-center">
                                          <span className="font-mono text-[10px] font-bold bg-slate-200 text-slate-800 px-1 py-0.1 rounded border border-slate-300">
                                            {stock.availableUnits} left
                                          </span>
                                          {stock.reservedUnits > 0 && (
                                            <span 
                                              className="font-mono text-[9px] text-amber-800 bg-amber-100 px-1 rounded border border-amber-300"
                                              title={`${stock.reservedUnits} active holds`}
                                            >
                                              {stock.reservedUnits} held
                                            </span>
                                          )}
                                        </div>
                                      )}
                                    </div>
                                  </button>
                                );
                              })}
                            </div>
                          </div>

                          <div className="pt-2 border-t border-slate-200 flex flex-col gap-2">
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-slate-600">Booking Qty:</span>
                              
                              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded border-2 border-slate-300">
                                <button
                                  type="button"
                                  onClick={() => setQuantities(prev => ({ ...prev, [prod.id]: Math.max(1, prodQty - 1) }))}
                                  disabled={isOutOfStock}
                                  className="px-1.5 bg-white border border-slate-300 font-bold hover:bg-slate-250 hover:bg-slate-200 disabled:opacity-40 rounded text-xs cursor-pointer"
                                  title="Decrease quantity"
                                >
                                  -
                                </button>
                                <span className="w-5 text-center text-xs font-mono font-bold text-slate-800">{prodQty}</span>
                                <button
                                  type="button"
                                  onClick={() => setQuantities(prev => ({ ...prev, [prod.id]: Math.min(10, prodQty + 1) }))}
                                  disabled={isOutOfStock}
                                  className="px-1.5 bg-white border border-slate-300 font-bold hover:bg-slate-250 hover:bg-slate-200 disabled:opacity-40 rounded text-xs cursor-pointer"
                                  title="Increase quantity"
                                >
                                  +
                                </button>
                              </div>
                            </div>

                            <div className="grid grid-cols-5 gap-1">
                              <button
                                type="button"
                                onClick={() => handleReserve(prod.id)}
                                disabled={isLoading || isOutOfStock}
                                className={`col-span-4 py-1.5 px-2.5 text-xs font-bold rounded text-white text-center flex items-center justify-center gap-1 cursor-pointer transition-all border ${
                                  isOutOfStock
                                    ? 'bg-slate-300 text-slate-500 border-slate-400 cursor-not-allowed'
                                    : 'bg-blue-600 hover:bg-blue-700 border-blue-800 shadow-xs'
                                }`}
                              >
                                <Timer size={11} />
                                {isOutOfStock ? 'SOLD OUT' : `Lock ${prodQty} Unit Hold`}
                              </button>

                              <button
                                type="button"
                                onClick={() => triggerManualIdempotencyRetry(prod.id)}
                                disabled={isLoading || isOutOfStock || !useIdempotency}
                                className={`col-span-1 p-1.5 border-2 rounded flex items-center justify-center cursor-pointer ${
                                  !useIdempotency 
                                    ? 'border-slate-200 bg-slate-50 cursor-not-allowed opacity-30 text-slate-400' 
                                    : 'border-yellow-400 bg-yellow-50 hover:bg-yellow-105 text-yellow-700 active:scale-95 shadow-2xs'
                                }`}
                                title={useIdempotency ? "Force identical reservation POST now with identical Idempotency key!" : "Turn on Gateway Idempotency above to try a duplicate retry!"}
                              >
                                <Zap size={11} className={useIdempotency ? 'animate-bounce text-yellow-600' : ''} />
                              </button>
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-4">

            <div className="bg-white rounded border-2 border-slate-200 p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-slate-700">
                  <ShieldCheck size={15} className={useIdempotency ? "text-slate-800" : "text-slate-400"} />
                  <span className="font-bold text-slate-900 text-xs uppercase tracking-wider">防 Prevent Double Clicks</span>
                </div>
                <label className="relative inline-flex items-center cursor-pointer">
                  <input 
                    type="checkbox" 
                    checked={useIdempotency} 
                    onChange={() => setUseIdempotency(!useIdempotency)}
                    className="sr-only peer"
                  />
                  <div className="w-8 h-4.5 bg-slate-200 peer-focus:outline-none rounded-full peer peer-checked:after:translate-x-full peer-checked:after:border-white after:content-[''] after:absolute after:top-[2px] after:left-[2px] after:bg-white after:border-slate-300 after:border after:rounded-full after:h-3.5 after:w-3.5 after:transition-all peer-checked:bg-blue-600"></div>
                </label>
              </div>

              <p className="text-[10.5px] leading-relaxed text-slate-500">
                Turning this on sends a unique "Idempotency-Key" with each reservation. The server caches original results and returns them on duplicate clicks.
              </p>

              {useIdempotency && (
                <div className="bg-slate-50 rounded p-2 border border-slate-200 flex items-center justify-between text-[11px] font-mono text-slate-700">
                  <div className="flex items-center gap-1 truncate max-w-[140px]">
                    <Hash size={11} className="text-slate-400 flex-shrink-0" />
                    <span className="text-[10px] text-slate-400">Current Key:</span>
                    <span className="text-slate-800 font-bold truncate">{customIdempotencyKey}</span>
                  </div>
                  <button 
                    type="button" 
                    onClick={() => setCustomIdempotencyKey(`idem-${Math.random().toString(36).substring(2, 8)}`)}
                    className="text-[10px] text-blue-600 hover:text-blue-800 font-bold cursor-pointer underline flex-shrink-0 ml-1"
                  >
                    Generate New Key
                  </button>
                </div>
              )}
            </div>

            <ConcurrencySimulator 
              products={products} 
              onSimulationComplete={fetchSystemState} 
            />

            <LogsPanel 
              logs={logs} 
              onClear={handleClearLogs} 
              onRefresh={handleRefreshLogs} 
              isRefreshing={logsRefreshing}
            />

            <div className="bg-white border-2 border-slate-200 rounded p-4">
              <h4 className="text-[10px] font-bold text-slate-500 uppercase tracking-widest mb-2">Technical Engine Specs</h4>
              <div className="grid grid-cols-2 gap-2 text-xs">
                <div className="p-2 bg-slate-50 rounded border border-slate-200">
                  <p className="text-[9px] text-slate-400 uppercase font-semibold">Race Condition Fix</p>
                  <p className="font-bold text-slate-700 mt-0.5 truncate">Server-Side Mutex</p>
                </div>
                <div className="p-2 bg-slate-50 rounded border border-slate-200">
                  <p className="text-[9px] text-slate-400 uppercase font-semibold">Hold Recycle Mode</p>
                  <p className="font-bold text-slate-700 mt-0.5 truncate">Auto-Vacuum Sweeper</p>
                </div>
              </div>
            </div>

            <div className="bg-slate-100 text-slate-700 rounded p-4 border border-slate-300 text-xs space-y-2">
              <h3 className="font-bold text-[10px] uppercase tracking-wider text-slate-600 flex items-center gap-1">
                <Info size={12} className="text-amber-600" />
                How Expiration Works:
              </h3>
              <p className="leading-relaxed text-[10.5px] text-slate-500">
                To prevent users from holding inventory forever without paying, other shoppers can buy these items if the timer hits 0:00!
              </p>
            </div>
            
          </div>

        </div>

        <footer className="border-t border-slate-200 mt-4 pt-4 flex flex-col sm:flex-row items-center justify-between text-[10px] font-semibold text-slate-500 uppercase tracking-wider gap-2">
          <div className="flex flex-wrap gap-3">
            <span>Project: Simple Warehouse Reservations</span>
            <span className="text-emerald-600">● All status OK</span>
          </div>
          <div className="flex gap-3">
            <span>Ingress: Port 3000</span>
            <span>Running: Express Hub</span>
          </div>
        </footer>

      </div>
    </div>
  );
}
