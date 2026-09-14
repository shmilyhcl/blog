import {StrictMode} from 'react';
import {createRoot} from 'react-dom/client';
import App from './App.tsx';
import {showToast} from './components/feedback.tsx';
import './index.css';

/**
 * Optional token-auth bootstrap. If the server was started with AUTH_TOKEN,
 * ask for the token once (remembered in localStorage), then attach it to
 * every same-origin /api fetch (Authorization header) and EventSource URL
 * (?token= query param — EventSource cannot send headers).
 */
async function bootstrapAuth(): Promise<void> {
  try {
    const res = await fetch('/api/status');
    if (!res.ok) return;
    const status = await res.json();
    if (!status.authRequired) return;

    let token = localStorage.getItem('dao_auth_token') || '';
    if (!token) {
      token = window.prompt('服务器已启用访问令牌（AUTH_TOKEN），请输入：') || '';
      if (!token) return; // UI will surface 401s from API calls
      localStorage.setItem('dao_auth_token', token);
    }

    // Throttled global 401 surfacing — polling requests must not spam toasts
    let lastToastAt = 0;
    const reportUnauthorized = (): void => {
      const now = Date.now();
      if (now - lastToastAt < 30_000) return;
      lastToastAt = now;
      showToast('服务器返回 401：访问令牌缺失或不正确。若需重新输入，请在控制台执行 localStorage.removeItem("dao_auth_token") 后刷新。', 'error', 8000);
    };

    const originalFetch = window.fetch.bind(window);
    window.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
      const pathname = url.startsWith('/') ? url : new URL(url, window.location.origin).pathname;
      if (!pathname.startsWith('/api/')) return originalFetch(input, init);
      const headers = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined));
      if (!headers.has('Authorization')) headers.set('Authorization', `Bearer ${token}`);
      const res = await originalFetch(input, { ...init, headers });
      if (res.status === 401 && !pathname.startsWith('/api/status')) reportUnauthorized();
      return res;
    }) as typeof window.fetch;

    const OriginalEventSource = window.EventSource;
    window.EventSource = class extends OriginalEventSource {
      constructor(url: string | URL, eventSourceInitDict?: EventSourceInit) {
        const u = new URL(url instanceof URL ? url.href : url, window.location.origin);
        if (u.pathname.startsWith('/api/') && !u.searchParams.has('token')) {
          u.searchParams.set('token', token);
        }
        super(u.toString(), eventSourceInitDict);
      }
    };
  } catch (e) {
    console.error('[auth] bootstrap failed:', e);
  }
}

bootstrapAuth().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
