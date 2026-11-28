import React, { useState, useEffect, useCallback } from 'react';
import { Lock, Eye, EyeOff, ShieldCheck, AlertCircle, Loader2, KeyRound } from 'lucide-react';

interface AuthGateProps {
  children: React.ReactNode;
}

export default function AuthGate({ children }: AuthGateProps) {
  const [checking, setChecking] = useState(true);
  const [authRequired, setAuthRequired] = useState(false);
  const [authenticated, setAuthenticated] = useState(false);
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [showPassword, setShowPassword] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState('');

  const checkStatus = useCallback(async () => {
    try {
      const res = await fetch('/api/auth/status', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        setAuthRequired(Boolean(data.authRequired));
        setAuthenticated(Boolean(data.authenticated));
      } else {
        setAuthRequired(false);
        setAuthenticated(true);
      }
    } catch {
      // If server is starting up, let children render and retry naturally
      setAuthRequired(false);
      setAuthenticated(true);
    } finally {
      setChecking(false);
    }
  }, []);

  useEffect(() => {
    void checkStatus();
  }, [checkStatus]);

  // Listen for global logout or unexpected 401 session expiry
  useEffect(() => {
    const onAuthRequired = () => {
      setAuthRequired(true);
      setAuthenticated(false);
      setError('会话已失效或已退出，请重新验证访问密钥');
    };
    const onLogout = () => {
      setAuthenticated(false);
      setPassword('');
      setError('');
    };
    window.addEventListener('dao:unauthorized', onAuthRequired);
    window.addEventListener('dao:logout', onLogout);
    return () => {
      window.removeEventListener('dao:unauthorized', onAuthRequired);
      window.removeEventListener('dao:logout', onLogout);
    };
  }, []);

  // Patch window.fetch once so any 401 on /api/* cleanly returns to the login screen
  useEffect(() => {
    const win = window as any;
    if (win.__daoAuthFetchPatched) return;
    win.__daoAuthFetchPatched = true;
    const origFetch = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const res = await origFetch(input, { credentials: 'same-origin', ...init });
      try {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        const pathname = url.startsWith('/') ? url : new URL(url, window.location.origin).pathname;
        if (res.status === 401 && pathname.startsWith('/api/') && !pathname.startsWith('/api/auth/')) {
          window.dispatchEvent(new Event('dao:unauthorized'));
        }
      } catch { /* ignore non-URL */ }
      return res;
    }) as typeof window.fetch;
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!password.trim()) {
      setError('请输入访问密钥');
      return;
    }
    setSubmitting(true);
    setError('');
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'same-origin',
        body: JSON.stringify({ password: password.trim(), remember }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok && data.ok) {
        setPassword('');
        setAuthenticated(true);
      } else if (res.status === 429) {
        setError(data.error || `尝试过于频繁，请 ${data.retryAfterSec || 60} 秒后再试`);
      } else {
        setError(data.error || '访问密钥错误，请重试');
      }
    } catch {
      setError('无法连接服务器，请检查网络或服务状态');
    } finally {
      setSubmitting(false);
    }
  };

  if (checking) {
    return (
      <div className="min-h-screen bg-slate-950 text-slate-300 flex items-center justify-center">
        <div className="flex items-center gap-2.5 text-sm font-mono">
          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
          <span>正在校验访问状态…</span>
        </div>
      </div>
    );
  }

  if (!authRequired || authenticated) {
    return <>{children}</>;
  }

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-950 via-indigo-950/80 to-slate-950 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-2xl bg-slate-900/85 backdrop-blur-xl border border-white/10 shadow-2xl p-7 space-y-6">
        <div className="text-center space-y-2">
          <div className="mx-auto w-12 h-12 rounded-2xl bg-indigo-500/15 border border-indigo-400/30 flex items-center justify-center text-indigo-300 shadow-lg shadow-indigo-500/10">
            <ShieldCheck className="w-6 h-6" />
          </div>
          <h1 className="text-lg font-bold text-white tracking-tight">
            Dual-Agent Orchestrator
          </h1>
          <p className="text-xs text-slate-400">
            已开启公网单用户访问保护，请输入 <code className="text-indigo-300 font-mono">AUTH_TOKEN</code> 解锁控制台
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div className="space-y-1.5">
            <label className="block text-xs font-medium text-slate-300">
              访问密钥 (Access Token)
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-500 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type={showPassword ? 'text' : 'password'}
                autoFocus
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="输入服务器配置的 AUTH_TOKEN…"
                className="w-full pl-9 pr-10 py-2.5 rounded-xl bg-slate-950/90 border border-slate-700/80 text-sm text-white placeholder-slate-500 focus:outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-500/20 font-mono"
              />
              <button
                type="button"
                onClick={() => setShowPassword(v => !v)}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 p-1 text-slate-400 hover:text-slate-200 cursor-pointer"
                title={showPassword ? '隐藏密钥' : '显示密钥'}
              >
                {showPassword ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
              </button>
            </div>
          </div>

          <label className="flex items-center gap-2 text-xs text-slate-400 cursor-pointer select-none">
            <input
              type="checkbox"
              checked={remember}
              onChange={(e) => setRemember(e.target.checked)}
              className="rounded border-slate-600 bg-slate-900 text-indigo-500 focus:ring-indigo-500/30"
            />
            <span>记住本次登录（HttpOnly 安全会话，30 天有效）</span>
          </label>

          {error && (
            <div className="flex items-start gap-2 text-xs text-rose-300 bg-rose-950/50 border border-rose-500/30 rounded-xl px-3 py-2.5">
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-rose-400" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-sm font-semibold flex items-center justify-center gap-2 shadow-lg shadow-indigo-600/25 transition-all cursor-pointer"
          >
            {submitting ? <Loader2 className="w-4 h-4 animate-spin" /> : <Lock className="w-4 h-4" />}
            <span>{submitting ? '正在验证…' : '验证并进入控制台'}</span>
          </button>
        </form>

        <div className="text-[11px] text-slate-500 text-center border-t border-white/5 pt-3">
          防爆破保护已启用 · 密钥配置于服务器 <code className="font-mono text-slate-400">.env.local</code>
        </div>
      </div>
    </div>
  );
}
