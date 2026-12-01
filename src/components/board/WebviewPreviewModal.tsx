import { useState, useRef, useEffect } from 'react';
import {
  X, RotateCw, ExternalLink, Smartphone, Tablet, Monitor,
  Maximize2, Minimize2, Copy, Check, Globe
} from 'lucide-react';
import { showToast } from '../feedback';

interface Props {
  initialUrl?: string;
  boardId?: string;
  onClose: () => void;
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

export default function WebviewPreviewModal({ initialUrl = 'http://localhost:4001', boardId, onClose }: Props) {
  const initialResolved = resolveEffectivePreviewUrl(initialUrl, boardId);
  const [url, setUrl] = useState(initialResolved.effectiveUrl);
  const [inputUrl, setInputUrl] = useState(initialResolved.effectiveUrl);
  const [isProxied, setIsProxied] = useState(initialResolved.isProxied);
  const [deviceMode, setDeviceMode] = useState<DeviceMode>('responsive');
  const [isFullScreen, setIsFullScreen] = useState(false);
  const [copied, setCopied] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement | null>(null);

  useEffect(() => {
    const next = resolveEffectivePreviewUrl(initialUrl, boardId);
    setUrl(next.effectiveUrl);
    setInputUrl(next.effectiveUrl);
    setIsProxied(next.isProxied);
  }, [initialUrl, boardId]);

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
              className="w-full h-full border-none bg-white"
              sandbox="allow-same-origin allow-scripts allow-forms allow-popups allow-modals"
            />
          </div>
        </div>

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
