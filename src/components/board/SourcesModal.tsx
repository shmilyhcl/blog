import { useState, useEffect, useCallback, useRef } from 'react';
import { X, RefreshCw, Trash2, Plus, Link2, HardDrive, Zap, Loader2, QrCode, ExternalLink, CheckCircle2, Copy, Check } from 'lucide-react';
import { showToast } from '../feedback';

interface SourceRow {
  id: string;
  board_id: string;
  name: string;
  type: 'cli' | 'local';
  config: any;
  auto_import: number;
  poll_interval_sec: number;
  last_sync_at: string | null;
  last_sync_status: string | null;
  active: number;
}

interface PresetInfo {
  id: string;
  name: string;
  binary: string;
  hint?: string;
  installed: boolean;
  authed: boolean;
  error?: string;
  fetchCommandTemplate: string;
  updateCommandTemplate: string;
}

interface AuthState {
  presetId: string;
  sessionId: string;
  status: 'pending' | 'done' | 'failed' | 'timeout' | 'cancelled';
  authUrl: string | null;
  qrDataUrl: string | null;
  outputTail: string;
}

interface Props {
  boardId: string;
  onClose: () => void;
  /** Called after a sync imports/updates cards so the canvas refreshes instantly. */
  onImported?: () => void;
}

/**
 * Manage external task sources for a board: guided one-click setup for known
 * presets (Feishu CLI: install → QR/online auth → create source), plus the
 * generic manual connector form.
 */
export default function SourcesModal({ boardId, onClose, onImported }: Props) {
  const [activeTab, setActiveTab] = useState<'sources' | 'webhook'>('sources');
  const [copiedUrl, setCopiedUrl] = useState(false);
  const [copiedCurl, setCopiedCurl] = useState(false);
  const [sources, setSources] = useState<SourceRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [syncingId, setSyncingId] = useState<string | null>(null);
  // guided setup
  const [presets, setPresets] = useState<PresetInfo[]>([]);
  const [installingId, setInstallingId] = useState<string | null>(null);
  const [installOutput, setInstallOutput] = useState<{ id: string; output: string } | null>(null);
  const [auth, setAuth] = useState<AuthState | null>(null);
  const authPollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const [creatingId, setCreatingId] = useState<string | null>(null);
  // new-source form
  const [name, setName] = useState('');
  const [type, setType] = useState<'cli' | 'local'>('cli');
  const [fetchCommand, setFetchCommand] = useState('');
  const [updateTemplate, setUpdateTemplate] = useState('');
  const [autoImport, setAutoImport] = useState(false);
  const [pollInterval, setPollInterval] = useState(300);
  // inline edit state for an existing CLI source
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editFetch, setEditFetch] = useState('');
  const [editTemplate, setEditTemplate] = useState('');
  const fetchInputRef = useRef<HTMLInputElement | null>(null);

  const [larkStatus, setLarkStatus] = useState<{
    running: boolean;
    ready: boolean;
    eventCount: number;
    error: string | null;
    hint: string | null;
  } | null>(null);
  const [togglingListener, setTogglingListener] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const r = await fetch(`/api/sources?boardId=${encodeURIComponent(boardId)}`);
      const d = await r.json();
      setSources(d.sources || []);
    } finally {
      setLoading(false);
    }
  }, [boardId]);

  const loadPresets = useCallback(async (force = false) => {
    try {
      const r = await fetch(`/api/sources/presets${force ? '?refresh=1' : ''}`);
      const d = await r.json();
      setPresets(d.presets || []);
    } catch { /* wizard stays hidden */ }
  }, []);

  const loadLarkStatus = useCallback(async () => {
    try {
      const r = await fetch('/api/sources/lark-listener/status');
      if (r.ok) {
        const d = await r.json();
        setLarkStatus(d);
      }
    } catch { /* best effort */ }
  }, []);

  const handleToggleLarkListener = async () => {
    setTogglingListener(true);
    try {
      const action = larkStatus?.running ? 'stop' : 'start';
      const r = await fetch(`/api/sources/lark-listener/${action}`, { method: 'POST' });
      const d = await r.json();
      setLarkStatus(d.status);
      showToast(d.message || (larkStatus?.running ? '已停止监听' : '已启动监听'), d.started || d.stopped ? 'success' : 'error');
    } catch (e: any) {
      showToast(`操作失败：${e?.message || e}`, 'error');
    } finally {
      setTogglingListener(false);
    }
  };

  useEffect(() => { load(); loadPresets(); loadLarkStatus(); }, [load, loadPresets, loadLarkStatus]);

  // Poll the login session while it waits for the QR scan.
  useEffect(() => {
    if (!auth || auth.status !== 'pending') {
      if (authPollRef.current) { clearInterval(authPollRef.current); authPollRef.current = null; }
      return;
    }
    authPollRef.current = setInterval(async () => {
      try {
        const r = await fetch(`/api/sources/presets/${auth.presetId}/auth/${auth.sessionId}`);
        if (!r.ok) return;
        const d = await r.json();
        setAuth(prev => prev ? { ...prev, ...d } : prev);
        if (d.status === 'done') {
          showToast('授权成功', 'success');
          loadPresets(true);
          setAuth(null);
        } else if (d.status === 'failed' || d.status === 'timeout' || d.status === 'cancelled') {
          showToast(d.status === 'timeout' ? '授权超时，请重试' : '授权未完成', 'error', 8000);
        }
      } catch { /* transient */ }
    }, 2000);
    return () => {
      if (authPollRef.current) { clearInterval(authPollRef.current); authPollRef.current = null; }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [auth?.sessionId, auth?.status]);

  const handleCreate = async () => {
    if (!name.trim()) {
      showToast('请先填写数据源名称', 'error');
      return;
    }
    if (type === 'cli' && !fetchCommand.trim()) {
      // Client-side guard — an empty fetchCommand would only 400 at the server.
      showToast('请先填写 fetchCommand（输出 JSON 任务数组的命令）', 'error', 6000);
      fetchInputRef.current?.focus();
      return;
    }
    const config = type === 'cli'
      ? { fetchCommand: fetchCommand.trim(), updateCommandTemplate: updateTemplate.trim() || undefined }
      : {};
    const r = await fetch('/api/sources', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ boardId, name: name.trim(), type, config, autoImport, pollIntervalSec: pollInterval }),
    });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      showToast(`创建失败：${d.error || r.status}`, 'error');
      return;
    }
    setName(''); setFetchCommand(''); setUpdateTemplate('');
    showToast('数据源已创建', 'success');
    load();
  };

  const handleSync = async (id: string) => {
    setSyncingId(id);
    try {
      const r = await fetch(`/api/sources/${id}/sync`, { method: 'POST' });
      const d = await r.json();
      if (d.error) showToast(`同步失败：${d.error}`, 'error');
      else showToast(`同步完成：导入 ${d.imported}，更新 ${d.updated ?? 0}，跳过 ${d.skipped}`, 'success');
      if ((d.imported ?? 0) > 0 || (d.updated ?? 0) > 0) onImported?.();
      load();
    } finally {
      setSyncingId(null);
    }
  };

  const handleToggle = async (s: SourceRow) => {
    await fetch(`/api/sources/${s.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ active: !s.active }),
    });
    load();
  };

  const handleDelete = async (id: string) => {
    await fetch(`/api/sources/${id}`, { method: 'DELETE' });
    load();
  };

  const startEdit = (s: SourceRow) => {
    setEditingId(s.id);
    setEditFetch(String(s.config?.fetchCommand || ''));
    setEditTemplate(String(s.config?.updateCommandTemplate || ''));
  };

  const handleSaveEdit = async (s: SourceRow) => {
    const r = await fetch(`/api/sources/${s.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        config: {
          fetchCommand: editFetch.trim(),
          updateCommandTemplate: editTemplate.trim() || undefined,
        },
      }),
    });
    if (!r.ok) {
      showToast('保存失败', 'error');
      return;
    }
    setEditingId(null);
    showToast('配置已更新', 'success');
    load();
  };

  // ── Guided setup actions ────────────────────────────────────────────────
  const handleInstall = async (p: PresetInfo) => {
    setInstallingId(p.id);
    setInstallOutput(null);
    try {
      const r = await fetch(`/api/sources/presets/${p.id}/install`, { method: 'POST' });
      const d = await r.json().catch(() => ({}));
      if (!r.ok || !d.ok) {
        setInstallOutput({ id: p.id, output: d.output || `安装失败（${r.status}）` });
        showToast(`${p.binary} 安装失败，详见输出`, 'error', 8000);
      } else {
        showToast(`${p.binary} 安装完成`, 'success');
        loadPresets(true);
      }
    } finally {
      setInstallingId(null);
    }
  };

  const handleStartAuth = async (p: PresetInfo) => {
    const r = await fetch(`/api/sources/presets/${p.id}/auth`, { method: 'POST' });
    const d = await r.json().catch(() => ({}));
    if (!r.ok) {
      showToast(`无法启动授权：${d.error || r.status}`, 'error');
      return;
    }
    setAuth({ presetId: p.id, sessionId: d.sessionId, status: 'pending', authUrl: null, qrDataUrl: null, outputTail: '' });
  };

  const handleCancelAuth = async () => {
    if (!auth) return;
    await fetch(`/api/sources/presets/${auth.presetId}/auth/${auth.sessionId}/cancel`, { method: 'POST' }).catch(() => {});
    setAuth(null);
  };

  const handleCreateFromPreset = async (p: PresetInfo) => {
    setCreatingId(p.id);
    try {
      const r = await fetch(`/api/sources/presets/${p.id}/create`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ boardId, autoImport: true, pollIntervalSec: 300 }),
      });
      const d = await r.json().catch(() => ({}));
      if (!r.ok) {
        showToast(`创建失败：${d.error || r.status}`, 'error');
        return;
      }
      showToast('数据源已创建，可立即同步', 'success');
      load();
    } finally {
      setCreatingId(null);
    }
  };

  const presetHasSource = (p: PresetInfo) => sources.some(s => s.config?.preset === p.id);

  /** Fill the manual CLI form from a loaded preset (e.g. feishu) in one click. */
  const fillFromPreset = (presetId: string) => {
    const p = presets.find(x => x.id === presetId);
    if (!p) return;
    setType('cli');
    if (!name.trim()) setName(p.name);
    setFetchCommand(p.fetchCommandTemplate);
    setUpdateTemplate(p.updateCommandTemplate || '');
    showToast(`已填入「${p.name}」预设命令`, 'success');
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40" onClick={onClose}>
      <div className="bg-white rounded-xl shadow-xl w-[560px] max-h-[85vh] flex flex-col" onClick={e => e.stopPropagation()}>
        <div className="flex items-center justify-between px-4 py-3 border-b border-slate-200">
          <h3 className="text-sm font-semibold text-slate-800 flex items-center gap-2">
            <Link2 className="w-4 h-4 text-indigo-500" /> 外部任务数据源
          </h3>
          <button onClick={onClose} className="p-1 text-slate-400 hover:text-slate-700"><X className="w-4 h-4" /></button>
        </div>

        {/* Tab switch */}
        <div className="flex border-b border-slate-200 px-4 bg-slate-50/60 text-xs">
          <button
            onClick={() => setActiveTab('sources')}
            className={`py-2 px-3 border-b-2 font-medium cursor-pointer transition-colors ${
              activeTab === 'sources'
                ? 'border-indigo-600 text-indigo-700 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            数据源配置与飞书
          </button>
          <button
            onClick={() => setActiveTab('webhook')}
            className={`py-2 px-3 border-b-2 font-medium cursor-pointer transition-colors flex items-center gap-1 ${
              activeTab === 'webhook'
                ? 'border-indigo-600 text-indigo-700 font-semibold'
                : 'border-transparent text-slate-500 hover:text-slate-700'
            }`}
          >
            <span>入站 Webhook 直连</span>
            <span className="text-[10px] bg-indigo-100 text-indigo-700 px-1.5 py-0.2 rounded-full font-semibold">New</span>
          </button>
        </div>

        {activeTab === 'webhook' ? (
          <div className="flex-1 overflow-auto p-4 space-y-4 text-xs">
            {/* Header info */}
            <div className="border border-indigo-200 bg-indigo-50/50 rounded-lg p-3 space-y-2">
              <div className="font-semibold text-slate-800 text-sm flex items-center justify-between">
                <span>看板专属入站 Webhook 地址</span>
                <span className="text-[10px] text-indigo-700 bg-indigo-100 px-2 py-0.5 rounded font-mono">POST</span>
              </div>
              <div className="flex items-center gap-2 bg-white border border-indigo-200 rounded p-1.5 font-mono text-[11px] text-slate-700 select-all">
                <span className="flex-1 truncate">{typeof window !== 'undefined' ? `${window.location.origin}/api/boards/${boardId}/inbound-webhook` : `/api/boards/${boardId}/inbound-webhook`}</span>
                <button
                  type="button"
                  onClick={() => {
                    const url = `${window.location.origin}/api/boards/${boardId}/inbound-webhook`;
                    navigator.clipboard.writeText(url);
                    setCopiedUrl(true);
                    setTimeout(() => setCopiedUrl(false), 2000);
                    showToast('已复制 Webhook URL', 'success');
                  }}
                  className="px-2 py-1 bg-indigo-600 hover:bg-indigo-700 text-white rounded font-sans text-xs flex items-center gap-1 cursor-pointer flex-shrink-0"
                >
                  {copiedUrl ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedUrl ? '已复制' : '复制'}</span>
                </button>
              </div>
              <p className="text-[11px] text-slate-500">
                外部系统直接向此端点发送 HTTP POST 请求，即可自动在当前看板新建卡片，无需安装任何客户端。
              </p>
            </div>

            {/* GitHub Issues integration */}
            <div className="border border-slate-200 rounded-lg p-3 space-y-1.5 bg-slate-50/50">
              <div className="font-semibold text-slate-800 flex items-center gap-1.5">
                <span>GitHub Issues 自动化集成</span>
                <span className="text-[10px] bg-slate-200 text-slate-700 px-1.5 py-0.2 rounded font-mono">原生兼容</span>
              </div>
              <ol className="list-decimal list-inside text-slate-600 space-y-1 leading-relaxed pl-1 text-[11px]">
                <li>打开你的 GitHub 仓库 → <strong>Settings</strong> → <strong>Webhooks</strong> → <strong>Add webhook</strong></li>
                <li><strong>Payload URL</strong> 粘贴上方的看板 Webhook 地址</li>
                <li><strong>Content type</strong> 选择 <code className="bg-white border px-1 rounded">application/json</code></li>
                <li><strong>Which events?</strong> 勾选 <code className="bg-white border px-1 rounded">Let me select individual events</code> 并选中 <strong>Issues</strong></li>
              </ol>
              <div className="text-[11px] text-emerald-700 bg-emerald-50 border border-emerald-200 rounded p-2 mt-1">
                ✓ 每次在 GitHub 开启新 Issue 时，将自动在当前看板创建同名卡片，同步 Issue 描述，并打上 <code>github</code> 标签与编号回链。
              </div>
            </div>

            {/* CI / Monitoring alert integration */}
            <div className="border border-slate-200 rounded-lg p-3 space-y-1.5 bg-slate-50/50">
              <div className="font-semibold text-slate-800">CI / CD 与监控告警直通</div>
              <p className="text-slate-600 text-[11px]">支持监控系统或构建脚本自动在看板提单：</p>
              <pre className="text-[11px] font-mono bg-slate-900 text-slate-100 rounded p-2.5 overflow-x-auto leading-relaxed">{`{
  "alert": "生产构建失败: Run #142",
  "message": "前端 TypeScript 编译未通过，需定位修复",
  "url": "https://ci.example.com/job/142"
}`}</pre>
            </div>

            {/* Generic cURL example */}
            <div className="border border-slate-200 rounded-lg p-3 space-y-2 bg-slate-50/50">
              <div className="flex items-center justify-between">
                <span className="font-semibold text-slate-800">通用 cURL 测试请求</span>
                <button
                  type="button"
                  onClick={() => {
                    const origin = typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000';
                    const curlCmd = `curl -X POST "${origin}/api/boards/${boardId}/inbound-webhook" \\\n  -H "Content-Type: application/json" \\\n  -d '{"title": "从外部系统创建的新任务", "description": "详细任务描述", "tags": ["外部", "自动"]}'`;
                    navigator.clipboard.writeText(curlCmd);
                    setCopiedCurl(true);
                    setTimeout(() => setCopiedCurl(false), 2000);
                    showToast('已复制 cURL 调试命令', 'success');
                  }}
                  className="text-indigo-600 hover:text-indigo-800 font-medium flex items-center gap-1 cursor-pointer text-xs"
                >
                  {copiedCurl ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                  <span>{copiedCurl ? '已复制命令' : '复制 cURL'}</span>
                </button>
              </div>
              <pre className="text-[11px] font-mono bg-slate-900 text-slate-100 rounded p-2.5 overflow-x-auto leading-relaxed">{`curl -X POST "${typeof window !== 'undefined' ? window.location.origin : 'http://localhost:3000'}/api/boards/${boardId}/inbound-webhook" \\
  -H "Content-Type: application/json" \\
  -d '{"title": "从外部系统创建的新任务", "description": "详细任务描述", "tags": ["外部", "自动"]}'`}</pre>
            </div>
          </div>
        ) : (
        <div className="flex-1 overflow-auto p-4 space-y-4">
          {/* ── Guided setup presets ──────────────────────────────────────── */}
          {presets.map(p => {
            const hasSource = presetHasSource(p);
            return (
              <div key={p.id} className="border border-indigo-200 bg-indigo-50/40 rounded-lg p-3 space-y-2.5">
                <div className="flex items-center gap-2">
                  <Zap className="w-4 h-4 text-indigo-500" />
                  <span className="text-sm font-semibold text-slate-800">一键接入 {p.name}</span>
                  {hasSource && (
                    <span className="text-[10px] px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700 flex items-center gap-0.5">
                      <CheckCircle2 className="w-3 h-3" /> 已创建数据源
                    </span>
                  )}
                </div>

                {/* Step 1: install */}
                <div className="flex items-center gap-2 text-xs">
                  <span className={`w-4 h-4 rounded-full flex-shrink-0 flex items-center justify-center text-[9px] font-bold ${p.installed ? 'bg-emerald-500 text-white' : 'bg-slate-300 text-white'}`}>1</span>
                  <span className={`w-16 flex-shrink-0 ${p.installed ? 'text-slate-400' : 'text-slate-700'}`}>安装 CLI</span>
                  {p.installed ? (
                    <span className="text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> 已安装 {p.binary}</span>
                  ) : installingId === p.id ? (
                    <span className="text-slate-500 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> 正在安装（最长约 10 分钟）…</span>
                  ) : (
                    <button
                      onClick={() => handleInstall(p)}
                      className="px-2 py-1 rounded bg-slate-900 text-white hover:bg-slate-700"
                      title={`执行：${p.binary} 安装命令（npm 全局安装）`}
                    >
                      一键安装
                    </button>
                  )}
                </div>
                {installOutput?.id === p.id && (
                  <pre className="text-[10px] font-mono bg-slate-900 text-rose-300 rounded p-2 max-h-32 overflow-auto whitespace-pre-wrap">{installOutput.output}</pre>
                )}

                {/* Step 2: auth */}
                <div className="flex items-center gap-2 text-xs">
                  <span className={`w-4 h-4 rounded-full flex-shrink-0 flex items-center justify-center text-[9px] font-bold ${p.authed ? 'bg-emerald-500 text-white' : p.installed ? 'bg-indigo-500 text-white' : 'bg-slate-300 text-white'}`}>2</span>
                  <span className={`w-16 flex-shrink-0 ${p.authed ? 'text-slate-400' : 'text-slate-700'}`}>授权登录</span>
                  {p.authed ? (
                    <div className="flex items-center gap-2">
                      <span className="text-emerald-700 flex items-center gap-1"><CheckCircle2 className="w-3.5 h-3.5" /> 已授权</span>
                      <button
                        onClick={() => handleStartAuth(p)}
                        className="px-2 py-0.5 rounded text-[11px] border border-slate-300 text-slate-600 hover:text-indigo-600 hover:border-indigo-400 hover:bg-indigo-50 flex items-center gap-1 cursor-pointer transition-colors"
                        title="重新登录授权或更新 token"
                      >
                        <RefreshCw className="w-3 h-3" /> 重新绑定
                      </button>
                    </div>
                  ) : !p.installed ? (
                    <span className="text-slate-400">先安装 CLI</span>
                  ) : auth && auth.status === 'pending' ? (
                    <span className="text-indigo-700 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> 等待扫码确认…</span>
                  ) : (
                    <div className="flex items-center gap-2">
                      <button
                        onClick={() => handleStartAuth(p)}
                        className="px-2.5 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700 flex items-center gap-1 font-medium shadow-xs cursor-pointer"
                      >
                        <QrCode className="w-3.5 h-3.5" /> 扫码授权 / 重新绑定
                      </button>
                      {p.error && (
                        <span className="text-rose-600 text-[11px] truncate max-w-[200px]" title={p.error}>
                          ({p.error})
                        </span>
                      )}
                    </div>
                  )}
                </div>

                {/* QR / online auth panel */}
                {auth && auth.status === 'pending' && (
                  <div className="border border-indigo-200 bg-white rounded-lg p-3 space-y-2">
                    {auth.qrDataUrl ? (
                      <div className="flex justify-center">
                        <img src={auth.qrDataUrl} alt="授权二维码" className="w-[180px] h-[180px] rounded border border-slate-200" />
                      </div>
                    ) : (
                      <div className="text-[11px] text-slate-400 text-center py-2 flex items-center justify-center gap-1">
                        <Loader2 className="w-3 h-3 animate-spin" /> 正在获取二维码…
                      </div>
                    )}
                    <div className="flex items-center justify-center gap-2">
                      {auth.authUrl && (
                        <button
                          onClick={() => window.open(auth.authUrl!, '_blank')}
                          className="text-[11px] px-2 py-1 rounded border border-indigo-300 text-indigo-700 hover:bg-indigo-50 flex items-center gap-1"
                          title="不想扫码？直接在浏览器中打开授权页面"
                        >
                          <ExternalLink className="w-3 h-3" /> 在线授权（一键打开）
                        </button>
                      )}
                      <button onClick={handleCancelAuth} className="text-[11px] text-slate-500 hover:text-slate-700">取消</button>
                    </div>
                    {auth.outputTail && (
                      <details className="text-[10px] text-slate-400">
                        <summary className="cursor-pointer select-none">CLI 输出</summary>
                        <pre className="font-mono whitespace-pre-wrap max-h-24 overflow-auto mt-1">{auth.outputTail}</pre>
                      </details>
                    )}
                  </div>
                )}
                {auth && (auth.status === 'failed' || auth.status === 'timeout' || auth.status === 'cancelled') && (
                  <div className="border border-rose-200 bg-rose-50 rounded-lg p-2 text-[11px] text-rose-700 space-y-1">
                    <div>授权{auth.status === 'timeout' ? '超时' : '未完成'}（{auth.status}）</div>
                    {auth.outputTail && <pre className="font-mono whitespace-pre-wrap max-h-24 overflow-auto text-[10px]">{auth.outputTail}</pre>}
                    <button onClick={() => handleStartAuth(p)} className="underline">重试</button>
                  </div>
                )}

                {/* Step 3: create source */}
                <div className="flex items-center gap-2 text-xs">
                  <span className={`w-4 h-4 rounded-full flex-shrink-0 flex items-center justify-center text-[9px] font-bold ${hasSource ? 'bg-emerald-500 text-white' : p.installed && p.authed ? 'bg-indigo-500 text-white' : 'bg-slate-300 text-white'}`}>3</span>
                  <span className={`w-16 flex-shrink-0 ${hasSource ? 'text-slate-400' : 'text-slate-700'}`}>建数据源</span>
                  {hasSource ? (
                    <span className="text-emerald-700">已创建，可在下方同步</span>
                  ) : p.installed && p.authed ? (
                    creatingId === p.id ? (
                      <span className="text-slate-500 flex items-center gap-1"><Loader2 className="w-3.5 h-3.5 animate-spin" /> 创建中…</span>
                    ) : (
                      <button
                        onClick={() => handleCreateFromPreset(p)}
                        className="px-2 py-1 rounded bg-indigo-600 text-white hover:bg-indigo-700"
                        title="使用预设命令模板创建数据源（自动导入已开启）"
                      >
                        一键创建数据源
                      </button>
                    )
                  ) : (
                    <span className="text-slate-400">完成前两步后可一键创建</span>
                  )}
                </div>

                {/* Step 4: real-time event streaming */}
                {p.id === 'feishu' && (
                  <div className="space-y-1.5 pt-1.5 border-t border-indigo-100">
                    <div className="flex items-center gap-2 text-xs">
                      <span className={`w-4 h-4 rounded-full flex-shrink-0 flex items-center justify-center text-[9px] font-bold ${larkStatus?.running ? 'bg-emerald-500 text-white' : 'bg-slate-300 text-white'}`}>4</span>
                      <span className="w-16 flex-shrink-0 text-slate-700">实时推送</span>
                      {larkStatus?.running ? (
                        <div className="flex-1 flex items-center justify-between">
                          <span className="text-emerald-700 flex items-center gap-1 font-medium">
                            <span className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
                            已连接 (接收 {larkStatus.eventCount} 条事件)
                          </span>
                          <button
                            type="button"
                            onClick={handleToggleLarkListener}
                            disabled={togglingListener}
                            className="px-2 py-0.5 rounded border border-rose-300 text-rose-700 hover:bg-rose-50 text-[11px]"
                          >
                            停止
                          </button>
                        </div>
                      ) : (
                        <div className="flex-1 flex items-center justify-between">
                          <span className="text-slate-500 text-[11px]">
                            {larkStatus?.error ? '监听未就绪' : '未启动'}
                          </span>
                          <button
                            type="button"
                            onClick={handleToggleLarkListener}
                            disabled={togglingListener}
                            className="px-2 py-0.5 rounded bg-indigo-600 text-white hover:bg-indigo-700 text-[11px]"
                          >
                            启动实时推送
                          </button>
                        </div>
                      )}
                    </div>
                    {larkStatus?.error && (
                      <div className="text-[11px] text-amber-700 bg-amber-50 border border-amber-200 rounded p-2 space-y-1">
                        <div className="font-medium">⚠️ {larkStatus.error}</div>
                        {larkStatus.hint && (
                          <div className="text-[10px]">
                            提示：
                            {larkStatus.hint.includes('http') ? (
                              <a
                                href={larkStatus.hint.match(/https?:\/\/[^\s]+/)?.[0]}
                                target="_blank"
                                rel="noreferrer"
                                className="text-indigo-600 underline font-medium ml-1 inline-flex items-center gap-0.5"
                              >
                                前往飞书开放平台开通事件订阅 <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            ) : (
                              <span>{larkStatus.hint}</span>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                  </div>
                )}

                {p.hint && <p className="text-[10px] text-slate-400 leading-relaxed">{p.hint}</p>}
              </div>
            );
          })}

          {/* ── Existing sources ──────────────────────────────────────────── */}
          {loading ? (
            <div className="text-xs text-slate-400 text-center py-4">加载中…</div>
          ) : sources.length === 0 ? (
            <div className="text-xs text-slate-400 text-center py-2">尚无数据源。可用上方一键接入，或在下方手动添加连接器。</div>
          ) : sources.map(s => (
            <div key={s.id} className="border border-slate-200 rounded-lg p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  {s.type === 'cli' ? <Link2 className="w-3.5 h-3.5 text-indigo-500" /> : <HardDrive className="w-3.5 h-3.5 text-slate-500" />}
                  <span className="text-sm font-medium text-slate-800">{s.name}</span>
                  <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-600">{s.type}</span>
                  {!s.active && <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-100 text-slate-400">已停用</span>}
                </div>
                <div className="flex items-center gap-1">
                  <button
                    onClick={() => handleSync(s.id)}
                    disabled={syncingId === s.id}
                    className="p-1.5 text-indigo-600 hover:bg-indigo-50 rounded disabled:opacity-50"
                    title="立即同步"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${syncingId === s.id ? 'animate-spin' : ''}`} />
                  </button>
                  {s.type === 'cli' && (
                    <button
                      onClick={() => (editingId === s.id ? setEditingId(null) : startEdit(s))}
                      className="text-[11px] px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50"
                      title="编辑连接器命令"
                    >
                      {editingId === s.id ? '取消' : '编辑'}
                    </button>
                  )}
                  <button
                    onClick={() => handleToggle(s)}
                    className="text-[11px] px-2 py-1 rounded border border-slate-300 text-slate-600 hover:bg-slate-50"
                  >
                    {s.active ? '停用' : '启用'}
                  </button>
                  <button
                    onClick={() => handleDelete(s.id)}
                    className="p-1.5 text-rose-500 hover:bg-rose-50 rounded"
                    title="删除"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
              {editingId === s.id ? (
                <div className="space-y-1.5">
                  <input value={editFetch} onChange={e => setEditFetch(e.target.value)}
                         placeholder="fetchCommand"
                         className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                  <input value={editTemplate} onChange={e => setEditTemplate(e.target.value)}
                         placeholder="updateCommandTemplate（可选）：{ref} {status} {summary}"
                         className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                  <button onClick={() => handleSaveEdit(s)}
                          className="text-[11px] bg-indigo-600 text-white px-2 py-1 rounded hover:bg-indigo-700">
                    保存配置
                  </button>
                </div>
              ) : (
                <div className="text-[11px] text-slate-500 font-mono break-all">
                  {s.type === 'cli' ? s.config?.fetchCommand : '本地项目记忆连接器'}
                </div>
              )}
              <div className="text-[11px] flex items-center gap-2">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={!!s.auto_import}
                    onChange={() => handleToggleAuto(s)}
                  />
                  自动导入（每 {s.poll_interval_sec}s 轮询）
                </label>
                {s.last_sync_at && (
                  <span className={s.last_sync_status?.startsWith('error') ? 'text-rose-600' : 'text-emerald-600'}>
                    上次同步：{new Date(s.last_sync_at).toLocaleTimeString()} · {s.last_sync_status}
                  </span>
                )}
              </div>
            </div>
          ))}

          {/* ── Manual new-source form ────────────────────────────────────── */}
          <div className="border border-dashed border-slate-300 rounded-lg p-3 space-y-2">
            <div className="text-xs font-semibold text-slate-600 flex items-center gap-1"><Plus className="w-3.5 h-3.5" /> 手动添加（其他 CLI / 自定义命令）</div>
            <div className="flex gap-2">
              <input value={name} onChange={e => setName(e.target.value)} placeholder="名称（如：飞书任务）"
                     className="flex-1 text-sm border border-slate-300 rounded px-2 py-1" />
              <select value={type} onChange={e => setType(e.target.value as 'cli' | 'local')}
                      className="text-sm border border-slate-300 rounded px-2 py-1 bg-white">
                <option value="cli">CLI 连接器（飞书 CLI 等）</option>
                <option value="local">本地项目记忆</option>
              </select>
            </div>
            {type === 'cli' && (
              <>
                <input ref={fetchInputRef} value={fetchCommand} onChange={e => setFetchCommand(e.target.value)}
                       placeholder='fetchCommand（必填）：输出 JSON 数组，如 feishu-cli task list --json'
                       className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                <input value={updateTemplate} onChange={e => setUpdateTemplate(e.target.value)}
                       placeholder='updateCommandTemplate（可选）：{ref} {status} {summary} 占位'
                       className="w-full text-xs font-mono border border-slate-300 rounded px-2 py-1" />
                {presets.length > 0 && (
                  <div className="text-[11px] text-slate-500">
                    没有现成命令？
                    {presets.map(p => (
                      <button key={p.id} onClick={() => fillFromPreset(p.id)}
                              className="ml-1 text-indigo-600 hover:text-indigo-800 underline">
                        填入{p.name}预设
                      </button>
                    ))}
                  </div>
                )}
              </>
            )}
            {type === 'cli' && (
              <div className="flex items-center gap-3 text-[11px] text-slate-500">
                <label className="flex items-center gap-1 cursor-pointer">
                  <input type="checkbox" checked={autoImport} onChange={e => setAutoImport(e.target.checked)} />
                  自动导入
                </label>
                <label className="flex items-center gap-1">
                  轮询间隔
                  <input type="number" min={60} value={pollInterval}
                         onChange={e => setPollInterval(Number(e.target.value) || 300)}
                         className="w-20 border border-slate-300 rounded px-1 py-0.5" /> 秒
                </label>
              </div>
            )}
            <button
              onClick={handleCreate}
              disabled={type === 'cli' && !fetchCommand.trim()}
              title={type === 'cli' && !fetchCommand.trim() ? '先填写 fetchCommand，或点下方「填入预设」' : undefined}
              className="text-xs bg-indigo-600 text-white px-3 py-1.5 rounded hover:bg-indigo-700 disabled:bg-slate-300 disabled:cursor-not-allowed">
              创建并启用
            </button>
          </div>

          <p className="text-[11px] text-slate-400 leading-relaxed">
            CLI 连接器约定：fetchCommand 输出 <code>[{"{ref, title, description, url}"}]</code> JSON；
            已完成的卡片会通过 updateCommandTemplate（支持 <code>{"{ref} {status} {summary}"}</code>）回写外部系统。
            外部知识库（MetaRag）在「知识库 → 设置」中配置 metarag_base_url / metarag_api_key。
          </p>
        </div>
        )}
      </div>
    </div>
  );

  async function handleToggleAuto(s: SourceRow) {
    await fetch(`/api/sources/${s.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ autoImport: !s.auto_import }),
    });
    load();
  }
}
