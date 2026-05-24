import React from 'react';
import { ServerLog } from '../types.js';
import { Terminal, RefreshCw } from 'lucide-react';

interface LogsPanelProps {
  logs: ServerLog[];
  onClear: () => void;
  onRefresh: () => void;
  isRefreshing: boolean;
}

export default function LogsPanel({ logs, onClear, onRefresh, isRefreshing }: LogsPanelProps) {
  return (
    <div className="bg-neutral-900 text-neutral-200 rounded border-2 border-neutral-700 p-3 font-mono text-[11px] flex flex-col h-[280px]">
      <div className="flex items-center justify-between border-b border-neutral-700 pb-1.5 mb-2">
        <div className="flex items-center gap-1.5 text-neutral-400">
          <Terminal size={12} className="text-emerald-400" />
          <span className="font-bold uppercase text-[10px]">📟 Raw Server Log Log Output</span>
        </div>
        <div className="flex items-center gap-2">
          <button 
            type="button" 
            onClick={onRefresh}
            className={`p-1 hover:bg-neutral-800 rounded transition-colors text-neutral-400 hover:text-white cursor-pointer ${isRefreshing ? 'animate-spin' : ''}`}
            title="Refresh logs"
          >
            <RefreshCw size={11} />
          </button>
          <button 
            type="button" 
            onClick={onClear} 
            className="text-[10px] text-neutral-400 hover:text-white border border-neutral-700 px-1 py-0.5 rounded hover:bg-neutral-850 cursor-pointer"
          >
            Clear Screen
          </button>
        </div>
      </div>

      <div className="flex-1 overflow-y-auto space-y-1.5 pr-1 custom-scrollbar">
        {logs.length === 0 ? (
          <div className="text-slate-600 italic text-center pt-8">
            Waiting for activity logs from Express backend...
          </div>
        ) : (
          logs.map((log) => {
            let color = 'text-slate-400';
            if (log.type === 'success') color = 'text-emerald-400 font-medium';
            if (log.type === 'warn') color = 'text-amber-400';
            if (log.type === 'error') color = 'text-rose-450 text-red-400 font-semibold';

            const timeStr = new Date(log.timestamp).toLocaleTimeString();

            return (
              <div key={log.id} id={`log-${log.id}`} className="leading-relaxed border-b border-slate-950/20 pb-1">
                <span className="text-slate-600 mr-1.5 font-sans">[{timeStr}]</span>
                <span className={color}>
                  {log.type === 'info' && '⚙️ '}
                  {log.type === 'success' && '✅ '}
                  {log.type === 'warn' && '⚠️ '}
                  {log.type === 'error' && '❌ '}
                  {log.message}
                </span>
                {(log.requestId || log.idempotencyKey) && (
                  <div className="flex gap-2 text-[10px] text-slate-600 mt-0.5">
                    {log.requestId && <span>req: {log.requestId}</span>}
                    {log.idempotencyKey && <span>idem-key: {log.idempotencyKey}</span>}
                  </div>
                )}
              </div>
            );
          })
        )}
      </div>
    </div>
  );
}
