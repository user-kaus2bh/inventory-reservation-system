import React, { useState } from 'react';
import { ProductWithStocks } from '../types.js';
import { ShieldAlert, Zap, AlertTriangle, CheckCircle, Info } from 'lucide-react';

interface ConcurrencySimulatorProps {
  products: ProductWithStocks[];
  onSimulationComplete: () => void;
}

export default function ConcurrencySimulator({ products, onSimulationComplete }: ConcurrencySimulatorProps) {
  // select kr lo itna mehnat ki hai
  const [selectedProductId, setSelectedProductId] = useState('prod-chair');
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('wh-lon');
  const [totalRequests, setTotalRequests] = useState(4);
  const [unitsPerRequest, setUnitsPerRequest] = useState(1);
  const [isLoading, setIsLoading] = useState(false);
  const [result, setResult] = useState<{
    totalSubmitted: number;
    successCount: number;
    conflictCount: number;
    runs: Array<{ index: number; status: number; data: any }>;
  } | null>(null);

  const selectedProduct = products.find(p => p.id === selectedProductId);
  const selectedStock = selectedProduct?.stocks.find(s => s.warehouseId === selectedWarehouseId);
  const availableUnits = selectedStock ? selectedStock.availableUnits : 0;

  async function handleSimulate() {
    setIsLoading(true);
    setResult(null);
    try {
      const response = await fetch('/api/system/simulate-concurrency', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          productId: selectedProductId,
          warehouseId: selectedWarehouseId,
          totalRequests,
          unitsPerRequest
        })
      });
      const data = await response.json();
      setResult(data);
      onSimulationComplete();
    } catch (err) {
      console.error("Failed to run concurrency simulator:", err);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <div className="bg-white rounded border-2 border-slate-300 p-4 flex flex-col gap-3">
      <div>
        <h3 className="font-bold text-slate-900 flex items-center gap-1.5 text-xs uppercase tracking-wide">
          <ShieldAlert size={15} className="text-red-600" />
          💥 Concurrency Race Test Tool
        </h3>
        <p className="text-[11px] text-slate-600 mt-1">
          Click below to fire multiple requests in the exact same millisecond to test if the server handles them accurately.
        </p>
      </div>

      <div className="space-y-3 font-sans text-xs">
        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Target Product</label>
            <select
              value={selectedProductId}
              onChange={(e) => setSelectedProductId(e.target.value)}
              className="w-full text-xs bg-white border-2 border-slate-300 rounded px-2 py-1 focus:outline-none focus:border-blue-500"
            >
              {products.map(p => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Target Warehouse</label>
            <select
              value={selectedWarehouseId}
              onChange={(e) => setSelectedWarehouseId(e.target.value)}
              className="w-full text-xs bg-white border-2 border-slate-300 rounded px-2 py-1 focus:outline-none focus:border-blue-500"
            >
              {selectedProduct?.stocks.map(s => (
                <option key={s.warehouseId} value={s.warehouseId}>
                  {s.warehouseName.split(' ')[0]} ({s.availableUnits} avail)
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2">
          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Number of Clients</label>
            <input
              type="number"
              min={2}
              max={15}
              value={totalRequests}
              onChange={(e) => setTotalRequests(parseInt(e.target.value, 10))}
              className="w-full text-xs bg-white border-2 border-slate-300 rounded px-2 py-1 focus:outline-none focus:border-blue-500"
            />
          </div>

          <div>
            <label className="block text-[10px] font-bold text-slate-500 uppercase mb-1">Request Qty Each</label>
            <input
              type="number"
              min={1}
              value={unitsPerRequest}
              onChange={(e) => setUnitsPerRequest(parseInt(e.target.value, 10))}
              className="w-full text-xs bg-white border-2 border-slate-300 rounded px-2 py-1 focus:outline-none focus:border-blue-500"
            />
          </div>
        </div>

        <div className="bg-slate-50 border border-slate-300 rounded p-2 flex items-start gap-1.5">
          <Info size={13} className="text-blue-500 mt-0.5 flex-shrink-0" />
          <div className="text-[10px] leading-snug text-slate-600">
            <span className="font-bold text-slate-800">Available:</span>{' '}
            <span className={`font-mono font-bold ${availableUnits === 0 ? 'text-red-500' : 'text-emerald-700'}`}>
              {availableUnits} unit(s)
            </span>.{' '}
            {availableUnits === 1 && totalRequests > 1 && (
              <span className="text-amber-800 font-bold block mt-0.5">
                Excellent setup! Exactly 1 client will claim slot, others fail with 409 limit limits!
              </span>
            )}
          </div>
        </div>

        <button
          type="button"
          onClick={handleSimulate}
          disabled={isLoading || availableUnits === 0}
          className={`w-full py-2 px-3 text-xs font-bold rounded text-white flex items-center justify-center gap-1.5 transition-all cursor-pointer ${
            availableUnits === 0 
              ? 'bg-slate-300 text-slate-500 cursor-not-allowed'
              : 'bg-blue-600 hover:bg-blue-700 border border-blue-880 shadow-xs'
          }`}
        >
          <Zap size={13} className={isLoading ? 'animate-bounce' : ''} />
          {isLoading ? 'Firing requests...' : 'Fire Concurrent Race Requests'}
        </button>
      </div>

      {result && (
        <div id="sim-results" className="mt-2 pt-2.5 border-t border-slate-200 space-y-2 text-xs">
          <div className="flex items-center justify-between font-bold text-slate-800">
            <span>Test Results Report:</span>
            <span className="text-slate-400 font-mono text-[9px]">ID: {Math.random().toString(36).substring(2, 6).toUpperCase()}</span>
          </div>

          <div className="grid grid-cols-2 gap-1.5 text-center text-[11px]">
            <div className="bg-emerald-50 border-2 border-emerald-300 text-emerald-950 rounded py-1">
              <div className="font-bold font-mono text-sm">{result.successCount}</div>
              <div className="text-[9px] uppercase font-bold text-emerald-700">Reserved (201 OK)</div>
            </div>
            <div className="bg-red-50 border-2 border-red-300 text-red-950 rounded py-1">
              <div className="font-bold font-mono text-sm">{result.conflictCount}</div>
              <div className="text-[9px] uppercase font-bold text-red-700">Rejected (409 Block)</div>
            </div>
          </div>

          <div className="border border-slate-300 rounded overflow-hidden max-h-[120px] overflow-y-auto">
            <table className="w-full text-left border-collapse text-[11px]">
              <thead>
                <tr className="bg-slate-100 text-slate-600 font-bold border-b border-slate-300">
                  <th className="px-2 py-1">Client</th>
                  <th className="px-2 py-1">Status Code</th>
                  <th className="px-2 py-1">Result</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-200 font-mono">
                {result.runs.map((run) => (
                  <tr key={run.index} className={run.status === 201 ? 'bg-emerald-50/30' : 'bg-red-50/30'}>
                    <td className="px-2 py-1 text-slate-700">Browser Client #{run.index + 1}</td>
                    <td className="px-2 py-1">
                      <span className={`px-1 rounded text-[10px] font-bold ${
                        run.status === 201 ? 'bg-emerald-200 text-emerald-900 border border-emerald-300' : 'bg-red-200 text-red-900 border border-red-300'
                      }`}>
                        {run.status}
                      </span>
                    </td>
                    <td className="px-2 py-1 text-slate-800 text-[10px]">
                      {run.status === 201 ? (
                        <span className="text-emerald-800 font-bold">
                          ✅ Locked Hold!
                        </span>
                      ) : (
                        <span className="text-red-800 font-bold">
                          ❌ Out of Stock!
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </div>
  );
}
