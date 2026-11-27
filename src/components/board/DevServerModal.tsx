import React, { useState, useEffect, useRef, useCallback } from 'react';
import {
  X, Play, Square, RotateCw, Trash2, ExternalLink, Terminal,
  Cpu, Activity, CheckCircle2, AlertTriangle, ArrowDown, Copy, Check
} from 'lucide-react';
import { showToast } from '../feedback';

export interface DevServerHealth {
  state: 'pending' | 'healthy' | 'unhealthy';
  httpStatus?: number;
  latencyMs?: number;
  checkedAt?: string;
  message: string;
  errorSnippet?: string;
}

export interface DevServerStatus {
  boardId: string;
  workingDir: string;
  command: string;
  status: 'stopped' | 'starting' | 'running' | 'crashed' | 'stopping';
  pid?: number;
  port?: number;
  url?: string;
  startedAt?: string;
  stoppedAt?: string;
  exitCode?: number | null;
  logCount: number;
  health?: DevServerHealth;
  cleanedStalePids?: number[];
}

export interface AvailableScript {
  name: string;
  command: string;
  isDefault?: boolean;
}

export interface DevServerLogItem {
  id: number;
  timestamp: string;
  stream: 'stdout' | 'stderr' | 'system';
  text: string;
}

interface Props {
  boardId: string;
  workingDir?: string;
  onClose: () => void;
  onStatusChange?: (status: DevServerStatus) => void;
}

export default function DevServerModal({ boardId, workingDir, onClose, onStatusChange }: Props) {
  const [status, setStatus] = useState<DevServerStatus | null>(null);
  const [scripts, setScripts] = useState<AvailableScript[]>([]);
  const [selectedCommand, setSelectedCommand] = useState('npm run dev');
  const [logs, setLogs] = useState<DevServerLogItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [copied, setCopied] = useState(false);
  const logContainerRef = useRef<HTMLDivElement | null>(null);

  const fetchStatusAndScripts = useCallback(async () => {
    try {
      const res = await fetch(`/api/boards/${boardId}/dev-server`);
      if (res.ok) {
        const data = await res.json();
        if (data.status) {
          setStatus(data.status);
          onStatusChange?.(data.status);
          if (data.status.command) {
            setSelectedCommand(data.status.command);
          }
        }
        if (Array.isArray(data.scripts) && data.scripts.length > 0) {
          setScripts(data.scripts);
          if (!data.status?.command) {
            const def = data.scripts.find((s: AvailableScript) => s.isDefault);
            if (def) setSelectedCommand(def.command);
          }
        }
      }
    } catch {}
  }, [boardId, onStatusChange]);

  // Initial load & SSE live stream
  useEffect(() => {
    fetchStatusAndScripts();

    // Setup SSE live stream
    const eventSource = new EventSource(`/api/boards/${boardId}/dev-server/stream`);

    eventSource.onmessage = (event) => {
      try {
        const parsed = JSON.parse(event.data);
        if (parsed.type === 'log' && parsed.item) {
          setLogs((prev) => {
            if (prev.some((l) => l.id === parsed.item.id)) return prev;
            const next = [...prev, parsed.item];
            return next.length > 1000 ? next.slice(-1000) : next;
          });
        }
      } catch {}
    };

    eventSource.onerror = () => {
      // Fallback: poll every 3s if SSE fails or disconnects
    };

    const pollInterval = setInterval(() => {
      fetchStatusAndScripts();
    }, 3000);

    return () => {
      eventSource.close();
      clearInterval(pollInterval);
    };
  }, [boardId, fetchStatusAndScripts]);

  // Auto scroll to bottom
  useEffect(() => {
    if (autoScroll && logContainerRef.current) {
      logContainerRef.current.scrollTop = logContainerRef.current.scrollHeight;
    }
  }, [logs, autoScroll]);

  const handleStart = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/dev-server/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: selectedCommand }),
      });
      const data = await res.json();
      if (data.ok) {
        setStatus(data.status);
        onStatusChange?.(data.status);
        const st: DevServerStatus | undefined = data.status;
        const cleanedNote = st?.cleanedStalePids?.length ? `（已自动清理旧占口 PID ${st.cleanedStalePids.join(', ')}）` : '';
        if (st?.health?.state === 'unhealthy') {
          showToast(`服务已启动，但健康校验异常：${st.health.message}`, 'error');
        } else if (st?.health?.state === 'healthy') {
          showToast(`本地服务已启动并校验通过：${st.health.message}${cleanedNote}`, 'success');
        } else {
          showToast(`本地服务已启动${cleanedNote}`, 'success');
        }
      } else {
        showToast(`启动失败: ${data.error}`, 'error');
      }
    } catch (e: any) {
      showToast(`启动错误: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleStop = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/dev-server/stop`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
      });
      const data = await res.json();
      if (data.ok) {
        setStatus(data.status);
        onStatusChange?.(data.status);
        showToast('本地服务已停止', 'info');
      } else {
        showToast(`停止失败: ${data.error}`, 'error');
      }
    } catch (e: any) {
      showToast(`停止错误: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleRestart = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/dev-server/restart`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: selectedCommand }),
      });
      const data = await res.json();
      if (data.ok) {
        setStatus(data.status);
        onStatusChange?.(data.status);
        const st: DevServerStatus | undefined = data.status;
        if (st?.health?.state === 'unhealthy') {
          showToast(`服务已重启，但健康校验异常：${st.health.message}`, 'error');
        } else if (st?.health?.state === 'healthy') {
          showToast(`本地服务已重启并校验通过：${st.health.message}`, 'success');
        } else {
          showToast('本地服务已重启', 'success');
        }
      } else {
        showToast(`重启失败: ${data.error}`, 'error');
      }
    } catch (e: any) {
      showToast(`重启错误: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleHealthCheck = async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/boards/${boardId}/dev-server/health`, { method: 'POST' });
      const data = await res.json();
      if (data.ok && data.status) {
        setStatus(data.status);
        onStatusChange?.(data.status);
        const h = data.status.health;
        if (h?.state === 'healthy') {
          showToast(`健康校验通过：${h.message}`, 'success');
        } else if (h?.state === 'unhealthy') {
          showToast(`健康校验异常：${h.message}`, 'error');
        } else {
          showToast('已刷新服务状态', 'info');
        }
      }
    } catch (e: any) {
      showToast(`健康校验失败: ${e.message}`, 'error');
    } finally {
      setLoading(false);
    }
  };

  const handleClearLogs = async () => {
    try {
      await fetch(`/api/boards/${boardId}/dev-server/clear-logs`, { method: 'POST' });
      setLogs([]);
      showToast('日志已清空', 'info');
    } catch {}
  };

  const handleCopyLogs = () => {
    const raw = logs.map(l => `[${l.timestamp?.slice(11, 19) || ''}] [${l.stream}] ${l.text}`).join('\n');
    navigator.clipboard.writeText(raw);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
    showToast('日志已复制到剪贴板', 'success');
  };

  const isRunning = status?.status === 'running';
  const isStarting = status?.status === 'starting';
  const isCrashed = status?.status === 'crashed';
  const isStopped = !status || status.status === 'stopped';

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 backdrop-blur-sm p-4 animate-fade-in">
      <div className="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-4xl flex flex-col h-[85vh] max-h-[720px] overflow-hidden">
        {/* Modal Header */}
        <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="p-2 bg-indigo-50 border border-indigo-200 text-indigo-600 rounded-xl">
              <Terminal className="w-5 h-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="font-display font-bold text-slate-800 text-sm">本地服务运行控制台 (Dev Server)</h3>
                {isRunning && (
                  <span className="flex items-center gap-1.5 px-2 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-200 text-xs font-mono font-medium rounded-full">
                    <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                    运行中 {status?.port ? `:${status.port}` : ''}
                  </span>
                )}
                {isRunning && status?.health?.state === 'healthy' && (
                  <span className="flex items-center gap-1 px-2 py-0.5 bg-emerald-100/80 text-emerald-800 border border-emerald-300 text-[11px] font-mono rounded-full">
                    <CheckCircle2 className="w-3 h-3 text-emerald-600" />
                    HTTP {status.health.httpStatus} · {status.health.latencyMs}ms
                  </span>
                )}
                {isRunning && status?.health?.state === 'unhealthy' && (
                  <span className="flex items-center gap-1 px-2 py-0.5 bg-rose-100 text-rose-800 border border-rose-300 text-[11px] font-mono rounded-full">
                    <AlertTriangle className="w-3 h-3 text-rose-600" />
                    校验异常{status.health.httpStatus ? ` (HTTP ${status.health.httpStatus})` : ''}
                  </span>
                )}
                {isRunning && status?.health?.state === 'pending' && (
                  <span className="flex items-center gap-1 px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-mono rounded-full">
                    <Activity className="w-3 h-3 animate-pulse" />
                    健康校验中…
                  </span>
                )}
                {isStarting && (
                  <span className="flex items-center gap-1.5 px-2 py-0.5 bg-amber-50 text-amber-700 border border-amber-200 text-xs font-mono font-medium rounded-full">
                    <span className="w-2 h-2 rounded-full bg-amber-500 animate-pulse" />
                    启动中...
                  </span>
                )}
                {isCrashed && (
                  <span className="flex items-center gap-1.5 px-2 py-0.5 bg-rose-50 text-rose-700 border border-rose-200 text-xs font-mono font-medium rounded-full">
                    <AlertTriangle className="w-3 h-3 text-rose-500" />
                    异常退出
                  </span>
                )}
                {isStopped && (
                  <span className="flex items-center gap-1.5 px-2 py-0.5 bg-slate-100 text-slate-600 border border-slate-200 text-xs font-mono font-medium rounded-full">
                    已停止
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-400 font-mono mt-0.5 truncate max-w-md">
                目录: {workingDir || status?.workingDir || '未指定（使用默认目录）'}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {status?.url && (
              <a
                href={status.url}
                target="_blank"
                rel="noreferrer"
                className="flex items-center gap-1 px-3 py-1.5 bg-indigo-50 hover:bg-indigo-100 text-indigo-700 text-xs font-medium rounded-lg border border-indigo-200 transition-colors"
                title="在新标签页中打开服务页面"
              >
                <span>打开 {status.url}</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            )}
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-600 hover:bg-slate-200/60 rounded-lg transition-colors cursor-pointer"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* Command & Action Toolbar */}
        <div className="px-5 py-3 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 flex-1 min-w-[280px]">
            {/* Script selector */}
            {scripts.length > 0 && (
              <select
                value={selectedCommand}
                onChange={(e) => setSelectedCommand(e.target.value)}
                disabled={isRunning || isStarting}
                className="text-xs border border-slate-200 bg-slate-50 text-slate-700 rounded-lg px-2.5 py-1.5 focus:outline-none focus:ring-1 focus:ring-indigo-500 font-mono"
              >
                {scripts.map((s) => (
                  <option key={s.name} value={s.command}>
                    {s.name} ({s.command})
                  </option>
                ))}
              </select>
            )}

            {/* Custom command input */}
            <div className="relative flex-1">
              <input
                type="text"
                value={selectedCommand}
                onChange={(e) => setSelectedCommand(e.target.value)}
                disabled={isRunning || isStarting}
                placeholder="例如: npm run dev"
                className="w-full text-xs font-mono pl-3 pr-2 py-1.5 border border-slate-200 rounded-lg focus:outline-none focus:ring-1 focus:ring-indigo-500 disabled:bg-slate-100 text-slate-800"
              />
            </div>
          </div>

          <div className="flex items-center gap-2">
            {(isStopped || isCrashed) && (
              <button
                onClick={handleStart}
                disabled={loading}
                className="flex items-center gap-1.5 px-3 py-1.5 bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-medium rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-50"
              >
                <Play className="w-3.5 h-3.5 fill-current" />
                <span>启动服务</span>
              </button>
            )}

            {(isRunning || isStarting) && (
              <>
                {isRunning && status?.port && (
                  <button
                    onClick={handleHealthCheck}
                    disabled={loading}
                    className="flex items-center gap-1.5 px-2.5 py-1.5 bg-emerald-50 hover:bg-emerald-100 text-emerald-700 text-xs font-medium rounded-lg border border-emerald-200 transition-all cursor-pointer disabled:opacity-50"
                    title="发送 HTTP GET / 复检服务响应状态"
                  >
                    <Activity className="w-3.5 h-3.5" />
                    <span>健康复检</span>
                  </button>
                )}
                <button
                  onClick={handleRestart}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-slate-100 hover:bg-slate-200 text-slate-700 text-xs font-medium rounded-lg border border-slate-200 transition-all cursor-pointer disabled:opacity-50"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
                  <span>重启</span>
                </button>
                <button
                  onClick={handleStop}
                  disabled={loading}
                  className="flex items-center gap-1.5 px-3 py-1.5 bg-rose-600 hover:bg-rose-700 text-white text-xs font-medium rounded-lg shadow-sm transition-all cursor-pointer disabled:opacity-50"
                >
                  <Square className="w-3.5 h-3.5 fill-current" />
                  <span>停止服务</span>
                </button>
              </>
            )}

            <button
              onClick={handleClearLogs}
              title="清空日志"
              className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>

            <button
              onClick={handleCopyLogs}
              title="复制全部日志"
              className="p-1.5 text-slate-500 hover:text-slate-700 hover:bg-slate-100 border border-slate-200 rounded-lg transition-colors cursor-pointer"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
            </button>
          </div>
        </div>

        {/* Health Alert Banner when startup verification detects 5xx / error */}
        {status?.health?.state === 'unhealthy' && (
          <div className="px-5 py-2.5 bg-rose-50 border-b border-rose-200 text-rose-800 text-xs flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
            <div className="space-y-0.5 min-w-0">
              <div className="font-semibold">{status.health.message}</div>
              {status.health.errorSnippet && (
                <div className="font-mono text-[11px] text-rose-700 break-all">{status.health.errorSnippet}</div>
              )}
            </div>
          </div>
        )}

        {/* Terminal Screen View */}
        <div className="flex-1 bg-slate-950 p-4 font-mono text-xs overflow-hidden flex flex-col">
          <div
            ref={logContainerRef}
            className="flex-1 overflow-y-auto space-y-1 pr-2 selection:bg-indigo-500 selection:text-white"
          >
            {logs.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-500 select-none">
                <Terminal className="w-10 h-10 mb-2 opacity-30" />
                <p>暂无运行日志</p>
                <p className="text-[11px] text-slate-600 mt-1">选择上方命令并点击「启动服务」开始监听实时输出</p>
              </div>
            ) : (
              logs.map((log) => {
                let colorClass = 'text-slate-300';
                if (log.stream === 'system') colorClass = 'text-cyan-400 font-semibold';
                else if (log.stream === 'stderr') colorClass = 'text-amber-300';
                return (
                  <div key={log.id} className="leading-relaxed break-all whitespace-pre-wrap flex items-start gap-2">
                    <span className="text-slate-600 select-none flex-shrink-0 text-[10px]">
                      {log.timestamp?.slice(11, 19) || ''}
                    </span>
                    <span className={colorClass}>{log.text}</span>
                  </div>
                );
              })
            )}
          </div>

          {/* Terminal Bottom Controls */}
          <div className="pt-2.5 mt-2 border-t border-slate-800/80 flex items-center justify-between text-[11px] text-slate-400">
            <div className="flex items-center gap-3">
              <span>共 {logs.length} 行日志</span>
              {status?.pid && <span>PID: {status.pid}</span>}
              {status?.startedAt && <span>启动于: {new Date(status.startedAt).toLocaleTimeString('zh-CN')}</span>}
            </div>

            <label className="flex items-center gap-1.5 cursor-pointer hover:text-slate-200 select-none">
              <input
                type="checkbox"
                checked={autoScroll}
                onChange={(e) => setAutoScroll(e.target.checked)}
                className="rounded border-slate-700 bg-slate-800 text-indigo-500 focus:ring-0 text-xs"
              />
              <ArrowDown className="w-3 h-3 text-slate-400" />
              <span>锁定最新输出</span>
            </label>
          </div>
        </div>
      </div>
    </div>
  );
}
