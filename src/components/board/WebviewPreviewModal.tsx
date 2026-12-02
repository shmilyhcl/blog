import { useState, useRef, useEffect, useCallback } from 'react';
import {
  X, RotateCw, ExternalLink, Smartphone, Tablet, Monitor,
  Maximize2, Minimize2, Copy, Check, Globe, Crosshair, Send
} from 'lucide-react';
import { showToast } from '../feedback';

interface Props {
  initialUrl?: string;
  boardId?: string;
  onSendToAgent?: (snippet: string) => void;
  onClose: () => void;
}

interface PickedElementInfo {
  selector: string;
  tag: string;
  text: string;
  rect: string;
  styles: Record<string, string>;
  html: string;
  markdown: string;
}

type DeviceMode = 'responsive' | 'mobile-sm' | 'mobile-lg' | 'tablet';

const DEVICE_SPECS: Record<DeviceMode, { name: string; width: string; height: string }> = {
  responsive: { name: '响应式自适应', width: '100%', height: '100%' },
  'mobile-sm': { name: 'iPhone SE (375x667)', width: '375px', height: '667px' },
  'mobile-lg': { name: 'iPhone 14 (390x844)', width: '390px', height: '844px' },
  tablet: { name: 'iPad (768x1024)', width: '768px', height: '900px' },
};

function resolveEffectivePreviewUrl(rawUrl: string, boardId?: string): { effectiveUrl: string; isProxied: boolean } {
  if (typeof window === 'undefined' || !boardId) return { effectiveUrl: rawUrl, isProxied: false };
  const host = window.location.hostname;
  const isLocalClient = host === 'localhost' || host === '127.0.0.1' || host === '::1';
  const pointsToLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(rawUrl);
  if (!isLocalClient && pointsToLoopback) {
    return {
      effectiveUrl: `${window.location.origin}/api/boards/${encodeURIComponent(boardId)}/preview/`,
      isProxied: true,
    };
  }
  return { effectiveUrl: rawUrl, isProxied: false };
}

export default function WebviewPreviewModal({ initialUrl = 'http://localhost:4001', boardId, onSendToAgent, onClose }: Props) {
  const initialResolved = resolveEffectivePreviewUrl(initialUrl, boardId);
  const [url, setUrl] = useState(initialResolved.effectiveUrl);
  const [inputUrl, setInputUrl] = useState(initialResolved.effectiveUrl);
  const [isProxied, setIsProxied] = useState(initialResolved.isProxied);
  const [deviceMode, setDeviceMode] = useState<DeviceMode>('responsive');
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const [designMode, setDesignMode] = useState(false);
  const [pickedElement, setPickedElement] = useState<PickedElementInfo | null>(null);
  const [iframeLoadTick, setIframeLoadTick] = useState(0);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    const next = resolveEffectivePreviewUrl(initialUrl, boardId);
    setUrl(next.effectiveUrl);
    setInputUrl(next.effectiveUrl);
    setIsProxied(next.isProxied);
  }, [initialUrl, boardId]);

  const buildSelector = (el: Element): string => {
    const parts: string[] = [];
    let cur: Element | null = el;
    while (cur && cur.nodeType === 1 && parts.length < 4) {
      let part = cur.tagName.toLowerCase();
      if (cur.id) {
        part += `#${cur.id}`;
        parts.unshift(part);
        break;
      }
      const cls = typeof cur.className === 'string'
        ? cur.className.trim().split(/\s+/).filter(c => c && !c.startsWith('__orca')).slice(0, 2)
        : [];
      if (cls.length > 0) part += `.${cls.join('.')}`;
      parts.unshift(part);
      cur = cur.parentElement;
    }
    return parts.join(' > ');
  };

  const toggleDesignMode = useCallback(() => {
    setDesignMode(prev => {
      const next = !prev;
      if (next && boardId && typeof window !== 'undefined') {
        const pointsToLoopback = /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?(\/|$)/i.test(url);
        if (pointsToLoopback && !url.startsWith(window.location.origin)) {
          const proxied = `${window.location.origin}/api/boards/${encodeURIComponent(boardId)}/preview/`;
          setUrl(proxied);
          setInputUrl(proxied);
          setIsProxied(true);
          showToast('已自动切换为同源代理以启用元素拾取', 'info');
        }
      }
      return next;
    });
  }, [boardId, url]);

  useEffect(() => {
    if (!designMode) return;
    const iframe = iframeRef.current;
    if (!iframe) return;

    let doc: Document | null = null;
    try {
      doc = iframe.contentDocument;
    } catch {
      doc = null;
    }

    if (!doc || !doc.body) {
      showToast('当前预览页非同源或尚未加载完成，无法拾取 DOM 元素', 'info');
      return;
    }

    const overlay = doc.createElement('div');
    overlay.id = '__orca_design_overlay';
    overlay.style.cssText = [
      'position: fixed',
      'pointer-events: none',
      'z-index: 2147483647',
      'border: 2px solid #6366f1',
      'background: rgba(99, 102, 241, 0.12)',
      'border-radius: 3px',
      'transition: all 60ms ease-out',
      'display: none',
    ].join(';');

    const label = doc.createElement('div');
    label.style.cssText = [
      'position: absolute',
      'top: -20px',
      'left: -2px',
      'background: #4f46e5',
      'color: #fff',
      'font: 600 10px/16px ui-monospace, monospace',
      'padding: 1px 6px',
      'border-radius: 3px',
      'white-space: nowrap',
      'max-width: 280px',
      'overflow: hidden',
      'text-overflow: ellipsis',
    ].join(';');
    overlay.appendChild(label);
    doc.body.appendChild(overlay);

    const prevCursor = doc.body.style.cursor;
    doc.body.style.cursor = 'crosshair';

    const onMouseMove = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || target === overlay || overlay.contains(target) || target === doc?.documentElement || target === doc?.body) {
        overlay.style.display = 'none';
        return;
      }
      const rect = target.getBoundingClientRect();
      overlay.style.display = 'block';
      overlay.style.top = `${rect.top}px`;
      overlay.style.left = `${rect.left}px`;
      overlay.style.width = `${rect.width}px`;
      overlay.style.height = `${rect.height}px`;
      label.textContent = `${target.tagName.toLowerCase()}${target.id ? `#${target.id}` : ''} (${Math.round(rect.width)}×${Math.round(rect.height)})`;
    };

    const onClick = (e: MouseEvent) => {
      const target = e.target as Element | null;
      if (!target || target === overlay || overlay.contains(target)) return;
      e.preventDefault();
      e.stopPropagation();

      const win = doc?.defaultView;
      const cs = win ? win.getComputedStyle(target) : null;
      const rect = target.getBoundingClientRect();
      const selector = buildSelector(target);
      const tag = target.tagName.toLowerCase();
      const text = (target.textContent || '').replace(/\s+/g, ' ').trim().slice(0, 100);
      const styles: Record<string, string> = cs
        ? {
            display: cs.display,
            color: cs.color,
            backgroundColor: cs.backgroundColor,
            fontSize: cs.fontSize,
            padding: cs.padding,
            margin: cs.margin,
            borderRadius: cs.borderRadius,
          }
        : {};
      const html = (target.outerHTML || '').replace(/\s+/g, ' ').trim().slice(0, 500);
      const rectStr = `${Math.round(rect.width)}×${Math.round(rect.height)}`;
      const markdown = [
        `### 页面元素拾取 (${tag})`,
        `- **Selector**: \`${selector}\``,
        `- **尺寸**: \`${rectStr}\``,
        text ? `- **文本**: ${text}` : '',
        cs ? `- **关键样式**: \`font-size: ${styles.fontSize}; color: ${styles.color}; background: ${styles.backgroundColor}; padding: ${styles.padding}; border-radius: ${styles.borderRadius}\`` : '',
        `- **HTML**:\n\`\`\`html\n${html}\n\`\`\``,
      ].filter(Boolean).join('\n');

      setPickedElement({ selector, tag, text, rect: rectStr, styles, html, markdown });
      setDesignMode(false);
      showToast(`已拾取元素 ${selector}`, 'success');
    };

    doc.addEventListener('mousemove', onMouseMove, true);
    doc.addEventListener('click', onClick, true);

    return () => {
      doc?.removeEventListener('mousemove', onMouseMove, true);
      doc?.removeEventListener('click', onClick, true);
      if (doc?.body) doc.body.style.cursor = prevCursor;
      overlay.remove();
    };
  }, [designMode, iframeLoadTick]);

  const isSelf = typeof window !== 'undefined' && (
    url === window.location.origin ||
    url === 'http://localhost:3000' ||
    url === 'http://127.0.0.1:3000' ||
    url.startsWith('http://localhost:3000') ||
    url.startsWith('http://127.0.0.1:3000')
  );

  const handleRefresh = () => {
    if (iframeRef.current) {
      iframeRef.current.src = url;
    }
  };

  const handleNavigate = (e: React.FormEvent) => {
    e.preventDefault();
    let target = inputUrl.trim();
    if (!target) return;
    if (!target.startsWith('http://') && !target.startsWith('https://')) {
      target = `http://${target}`;
    }
    setUrl(target);
    setInputUrl(target);
  };

  const handleCopyUrl = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
      showToast('已复制预览 URL 到剪贴板', 'success');
    } catch {
      showToast('复制失败', 'error');
    }
  };

  const spec = DEVICE_SPECS[deviceMode];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4 backdrop-blur-[2px]" onClick={onClose}>
      <div
        className={`bg-white rounded-xl shadow-2xl border border-slate-200 overflow-hidden flex flex-col transition-all duration-200 ${
          isFullScreen ? 'w-full h-full rounded-none' : 'w-[96vw] max-w-6xl h-[90vh]'
        }`}
        onClick={e => e.stopPropagation()}
      >
        {/* Navigation Bar */}
        <div className="px-4 py-2.5 bg-slate-100 border-b border-slate-200 flex items-center justify-between gap-3">
          {/* Left: Window actions & Title */}
          <div className="flex items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="w-3 h-3 rounded-full bg-rose-400 inline-block" />
              <span className="w-3 h-3 rounded-full bg-amber-400 inline-block" />
              <span className="w-3 h-3 rounded-full bg-emerald-400 inline-block" />
            </div>
            <div className="hidden sm:flex items-center gap-1.5 ml-2 text-xs font-semibold text-slate-700">
              <Globe className="w-4 h-4 text-indigo-600" />
              <span>本地服务实时预览</span>
              {isProxied && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-emerald-100 text-emerald-700 border border-emerald-200 font-medium">
                  公网同源穿透
                </span>
              )}
            </div>
          </div>

          {/* Center: URL address bar */}
          <form onSubmit={handleNavigate} className="flex-1 max-w-xl flex items-center">
            <div className="w-full flex items-center bg-white border border-slate-300 rounded-lg px-2.5 py-1 text-xs text-slate-700 shadow-inner focus-within:border-indigo-500 focus-within:ring-1 focus-within:ring-indigo-500">
              <span className="text-slate-400 select-none mr-1.5">🌐</span>
              <input
                type="text"
                value={inputUrl}
                onChange={e => setInputUrl(e.target.value)}
                placeholder="http://localhost:3000"
                className="w-full font-mono text-xs bg-transparent outline-none text-slate-800"
              />
              <button
                type="button"
                onClick={handleRefresh}
                className="p-1 text-slate-400 hover:text-slate-700 rounded transition-colors ml-1"
                title="刷新页面"
              >
                <RotateCw className="w-3.5 h-3.5" />
              </button>
            </div>
          </form>

          {/* Right: Device modes & Window controls */}
          <div className="flex items-center gap-1.5">
            {/* Device mode switcher */}
            <div className="flex items-center bg-slate-200/80 rounded-lg p-0.5 text-xs text-slate-600">
              <button
                onClick={() => setDeviceMode('responsive')}
                className={`p-1.5 rounded ${deviceMode === 'responsive' ? 'bg-white text-indigo-700 shadow-xs font-medium' : 'hover:text-slate-900'}`}
                title="响应式宽屏 (100%)"
              >
                <Monitor className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setDeviceMode('tablet')}
                className={`p-1.5 rounded ${deviceMode === 'tablet' ? 'bg-white text-indigo-700 shadow-xs font-medium' : 'hover:text-slate-900'}`}
                title="平板 (768px)"
              >
                <Tablet className="w-3.5 h-3.5" />
              </button>
              <button
                onClick={() => setDeviceMode('mobile-lg')}
                className={`p-1.5 rounded ${deviceMode === 'mobile-lg' ? 'bg-white text-indigo-700 shadow-xs font-medium' : 'hover:text-slate-900'}`}
                title="iPhone (390px)"
              >
                <Smartphone className="w-3.5 h-3.5" />
              </button>
            </div>

            {/* Design Mode Element Picker */}
            <button
              type="button"
              onClick={toggleDesignMode}
              className={`flex items-center gap-1 px-2 py-1.5 rounded-lg text-xs font-medium transition-colors cursor-pointer ${
                designMode
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-200/80 text-slate-700 hover:bg-slate-200'
              }`}
              title="Design Mode：点击预览页面中的元素，自动提取选择器、样式与 HTML 给 Agent"
            >
              <Crosshair className="w-3.5 h-3.5" />
              <span className="hidden md:inline">{designMode ? '拾取中...' : '拾取元素'}</span>
            </button>

            {/* External link */}
            <a
              href={url}
              target="_blank"
              rel="noreferrer"
              className="p-1.5 text-slate-500 hover:text-slate-800 rounded hover:bg-slate-200 transition-colors"
              title="在浏览器独立标签页打开"
            >
              <ExternalLink className="w-4 h-4" />
            </a>

            {/* Copy URL */}
            <button
              onClick={handleCopyUrl}
              className="p-1.5 text-slate-500 hover:text-slate-800 rounded hover:bg-slate-200 transition-colors"
              title="复制预览 URL"
            >
              {copied ? <Check className="w-4 h-4 text-emerald-600" /> : <Copy className="w-4 h-4" />}
            </button>

            {/* Maximize */}
            <button
              onClick={() => setIsFullScreen(v => !v)}
              className="p-1.5 text-slate-500 hover:text-slate-800 rounded hover:bg-slate-200 transition-colors"
              title={isFullScreen ? '还原尺寸' : '全屏预览'}
            >
              {isFullScreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>

            {/* Close */}
            <button
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-800 rounded hover:bg-slate-200 transition-colors ml-1"
              title="关闭预览"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Self-recursion warning */}
        {isSelf && (
          <div className="bg-amber-50 border-b border-amber-200 px-4 py-2 flex items-center justify-between text-xs text-amber-800 flex-wrap gap-2">
            <div className="flex items-center gap-2">
              <span className="font-bold">⚠️ 当前打开的是管理看板自身服务 (:3000)，非子项目网页。</span>
              <span className="hidden sm:inline">请确认子项目服务已启动，或点击切换到项目端口：</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const next = 'http://localhost:4001';
                  setUrl(next);
                  setInputUrl(next);
                }}
                className="px-2.5 py-1 bg-amber-600 hover:bg-amber-700 text-white rounded text-[11px] font-medium transition-colors shadow-2xs"
              >
                切换至项目端口 (:4001)
              </button>
            </div>
          </div>
        )}

        {/* Viewport Canvas */}
        <div className="flex-1 bg-slate-200/50 p-2 sm:p-4 overflow-auto flex items-center justify-center">
          <div
            style={{ width: spec.width, height: spec.height }}
            className={`bg-white rounded-lg shadow-lg border border-slate-300 overflow-hidden flex flex-col transition-all duration-300 relative ${
              deviceMode !== 'responsive' ? 'max-h-full' : 'h-full w-full'
            }`}
          >
            <iframe
              ref={iframeRef}
              src={url}
              title="Dev Server Live Preview"
              onLoad={() => setIframeLoadTick(t => t + 1)}
              className="w-full h-full border-none bg-white"
              sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-modals"
            />
          </div>
        </div>

        {/* Picked Element Drawer */}
        {pickedElement && (
          <div className="px-4 py-2.5 bg-indigo-50/90 border-t border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
            <div className="min-w-0 flex-1 space-y-0.5">
              <div className="flex items-center gap-2 flex-wrap">
                <span className="px-1.5 py-0.5 rounded bg-indigo-600 text-white font-mono text-[10px] font-semibold">
                  {pickedElement.tag}
                </span>
                <code className="font-mono text-[11px] text-indigo-950 font-semibold truncate">
                  {pickedElement.selector}
                </code>
                <span className="text-[10px] text-indigo-600 font-mono">({pickedElement.rect})</span>
              </div>
              {pickedElement.text && (
                <p className="text-[11px] text-slate-600 truncate">文本: {pickedElement.text}</p>
              )}
            </div>
            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(pickedElement.markdown);
                    showToast('已复制元素上下文到剪贴板，可直接粘贴给 Agent', 'success');
                  } catch {
                    showToast('复制失败', 'error');
                  }
                }}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 font-medium cursor-pointer"
              >
                <Copy className="w-3.5 h-3.5" />
                <span>复制给 Agent</span>
              </button>
              {onSendToAgent && (
                <button
                  type="button"
                  onClick={() => {
                    onSendToAgent(pickedElement.markdown);
                    onClose();
                  }}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-medium shadow-xs cursor-pointer"
                >
                  <Send className="w-3.5 h-3.5" />
                  <span>写入卡片评论并关闭</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setPickedElement(null)}
                className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
                title="收起"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          </div>
        )}

        {/* Footer info */}
        <div className="px-4 py-1.5 bg-slate-50 border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
          <div className="flex items-center gap-2">
            <span>视口模式：<strong className="text-slate-700">{spec.name}</strong></span>
          </div>
          <div className="flex items-center gap-2">
            <span>若页面无法加载，请确认服务已启动或目标站点未禁止 iframe 嵌入</span>
          </div>
        </div>
      </div>
    </div>
  );
}
