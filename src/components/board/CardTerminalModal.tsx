import { useEffect, useRef, useState, useCallback } from 'react';
import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import '@xterm/xterm/css/xterm.css';
import { X, RotateCw, Maximize2, Minimize2, Terminal as TerminalIcon, Trash2 } from 'lucide-react';

interface Props {
  boardId: string;
  cardId: string;
  cardTitle: string;
  workingDir?: string;
  onClose: () => void;
}

export default function CardTerminalModal({ boardId, cardId, cardTitle, workingDir, onClose }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const termRef = useRef<Terminal | null>(null);
  const fitRef = useRef<FitAddon | null>(null);
  const wsRef = useRef<WebSocket | null>(null);

  const [status, setStatus] = useState<'connecting' | 'connected' | 'closed' | 'error'>('connecting');
  const [cwd, setCwd] = useState<string>(workingDir || '');
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [reconnectTick, setReconnectTick] = useState(0);

  const sendInput = useCallback((data: string) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify({ type: 'input', data }));
    }
  }, []);

  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    setStatus('connecting');
    const term = new Terminal({
      cursorBlink: true,
      fontSize: 13,
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace',
      theme: {
        background: '#090d16',
        foreground: '#e2e8f0',
        cursor: '#818cf8',
        selectionBackground: '#334155',
      },
      scrollback: 4000,
    });
    const fitAddon = new FitAddon();
    term.loadAddon(fitAddon);
    term.open(el);
    fitAddon.fit();
    term.focus();

    termRef.current = term;
    fitRef.current = fitAddon;

    const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const params = new URLSearchParams({
      boardId,
      cardId,
      cols: String(term.cols || 100),
      rows: String(term.rows || 28),
    });
    if (workingDir) params.set('cwd', workingDir);

    const ws = new WebSocket(`${proto}//${window.location.host}/ws/terminal?${params.toString()}`);
    wsRef.current = ws;

    ws.onopen = () => {
      setStatus('connected');
      fitAddon.fit();
    };

    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data));
        if (msg.type === 'output' && typeof msg.data === 'string') {
          term.write(msg.data);
        } else if (msg.type === 'ready') {
          if (msg.cwd) setCwd(msg.cwd);
        } else if (msg.type === 'exit') {
          term.writeln(`\r\n\x1b[33m[进程已退出 code=${msg.exitCode ?? 0}]\x1b[0m`);
          setStatus('closed');
        } else if (msg.type === 'error') {
          term.writeln(`\r\n\x1b[31m[终端错误: ${msg.message || '未知错误'}]\x1b[0m`);
          setStatus('error');
        }
      } catch { /* ignore */ }
    };

    ws.onerror = () => {
      setStatus('error');
    };

    ws.onclose = () => {
      setStatus(prev => (prev === 'error' ? 'error' : 'closed'));
    };

    const dataSub = term.onData((data) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'input', data }));
      }
    });

    const resizeSub = term.onResize(({ cols, rows }) => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'resize', cols, rows }));
      }
    });

    const ro = new ResizeObserver(() => {
      try {
        fitAddon.fit();
      } catch { /* ignore */ }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      dataSub.dispose();
      resizeSub.dispose();
      try { ws.close(); } catch { /* ignore */ }
      term.dispose();
      wsRef.current = null;
      termRef.current = null;
      fitRef.current = null;
    };
  }, [boardId, cardId, workingDir, reconnectTick]);

  useEffect(() => {
    const t = setTimeout(() => {
      try { fitRef.current?.fit(); } catch { /* ignore */ }
    }, 120);
    return () => clearTimeout(t);
  }, [isFullScreen]);

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2 sm:p-4 backdrop-blur-[2px]"
      onClick={onClose}
    >
      <div
        className={`bg-slate-950 border border-slate-800 rounded-xl shadow-2xl overflow-hidden flex flex-col transition-all duration-150 ${
          isFullScreen ? 'w-full h-full rounded-none' : 'w-[95vw] max-w-5xl h-[82vh]'
        }`}
        onClick={e => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-4 py-2.5 bg-slate-900 border-b border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <TerminalIcon className="w-4 h-4 text-emerald-400 shrink-0" />
            <span className="text-xs font-semibold text-slate-100 truncate">
              Worktree 实时终端 · {cardTitle}
            </span>
            <span className={`text-[10px] px-2 py-0.5 rounded-full font-medium shrink-0 ${
              status === 'connected'
                ? 'bg-emerald-950 text-emerald-300 border border-emerald-700/60'
                : status === 'connecting'
                ? 'bg-amber-950 text-amber-300 border border-amber-700/60'
                : 'bg-rose-950 text-rose-300 border border-rose-700/60'
            }`}>
              {status === 'connected' ? '已连接' : status === 'connecting' ? '连接中…' : status === 'error' ? '连接失败' : '已断开'}
            </span>
            {cwd && (
              <code className="hidden md:inline-block text-[10px] font-mono text-slate-400 bg-slate-950 border border-slate-800 px-2 py-0.5 rounded truncate max-w-xs" title={cwd}>
                {cwd}
              </code>
            )}
          </div>

          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={() => sendInput('\x03')}
              disabled={status !== 'connected'}
              className="px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-rose-300 text-[11px] font-mono cursor-pointer"
              title="发送 Ctrl+C 中断信号"
            >
              Ctrl+C
            </button>
            <button
              type="button"
              onClick={() => sendInput('git status\r')}
              disabled={status !== 'connected'}
              className="hidden sm:inline-block px-2 py-1 rounded bg-slate-800 hover:bg-slate-700 disabled:opacity-40 text-slate-200 text-[11px] font-mono cursor-pointer"
              title="快捷执行 git status"
            >
              git status
            </button>
            <button
              type="button"
              onClick={() => termRef.current?.clear()}
              className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              title="清屏"
            >
              <Trash2 className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setReconnectTick(t => t + 1)}
              className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              title="新建/重连终端会话"
            >
              <RotateCw className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={() => setIsFullScreen(v => !v)}
              className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              title={isFullScreen ? '还原尺寸' : '全屏'}
            >
              {isFullScreen ? <Minimize2 className="w-3.5 h-3.5" /> : <Maximize2 className="w-3.5 h-3.5" />}
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded text-slate-400 hover:text-slate-100 hover:bg-slate-800 cursor-pointer"
              title="关闭终端"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* xterm canvas */}
        <div className="flex-1 p-2 bg-[#090d16] overflow-hidden">
          <div ref={containerRef} className="w-full h-full" />
        </div>
      </div>
    </div>
  );
}
