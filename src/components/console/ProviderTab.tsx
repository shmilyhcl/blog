import React, { useState, useEffect } from 'react';
import { Terminal, RefreshCw } from 'lucide-react';

// Provider metadata: display name, default URL, key/URL setting names
const PROVIDER_META: Record<string, { label: string; defaultUrl: string; keyLabel: string }> = {
  'google-gemini':    { label: 'Google Gemini',        defaultUrl: '', keyLabel: 'Google Gemini 凭证 (GEMINI_API_KEY)' },
  'openai-api':       { label: 'OpenAI (ChatGPT)',     defaultUrl: 'https://api.openai.com/v1', keyLabel: 'OpenAI API Key' },
  'deepseek-api':     { label: 'DeepSeek',             defaultUrl: 'https://api.deepseek.com/v1', keyLabel: 'DeepSeek API Key' },
  'openrouter-api':   { label: 'OpenRouter',           defaultUrl: 'https://openrouter.ai/api/v1', keyLabel: 'OpenRouter API Key' },
  'dashscope-api':    { label: '阿里百炼 (DashScope)', defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyLabel: '百炼 API Key' },
};

const MODELS_BY_PROVIDER: Record<string, Array<{ id: string; name: string; badge: string; desc: string }>> = {
  'google-gemini': [
    {
      id: 'agnes-2.0-flash',
      name: 'Agnes 2.0 Flash',
      badge: 'Speed / Default',
      desc: '系统默认首选模型。秒级超高速并发响应，工具链逻辑整合最为灵巧稳健，极致节约 Token 吞吐。'
    },
    {
      id: 'gemini-2.5-pro',
      name: 'Gemini 2.5 Pro',
      badge: 'Reasoning / Quality',
      desc: '最强逻辑推理、程序 Debug 以及极端复杂的多层并发任务代码编排能力。'
    },
    {
      id: 'gemini-2.5-flash',
      name: 'Gemini 2.5 Flash',
      badge: 'Balanced',
      desc: '平衡型次世代模型。兼备出色的自然语言理解能力以及流畅的高效并发数据爬虫控制力。'
    },
    {
      id: 'gemini-1.5-pro',
      name: 'Gemini 1.5 Pro',
      badge: 'Context',
      desc: '前代标志性专业大型推理端。拥有超强的百万字符长文本容纳宽度，能提供超全面的执行历史。'
    }
  ],
  'deepseek-api': [
    {
      id: 'deepseek-chat',
      name: 'deepseek-chat (V3)',
      badge: 'V3 / Chat',
      desc: 'DeepSeek-V3 旗舰通用模型。采用自研多阶段自适应混合架构，自然语言推理表现出众。'
    },
    {
      id: 'deepseek-reasoner',
      name: 'deepseek-reasoner (R1)',
      badge: 'R1 / Reasoning',
      desc: 'DeepSeek-R1 先锋推理模型。包含超大规模的思维逻辑链辅助演算，面对高级程序查错和复杂计算得心应手。'
    }
  ],
  'openai-api': [
    {
      id: 'agnes-3.0-flash',
      name: 'Agnes 3.0 Flash',
      badge: 'Latest / Default',
      desc: 'AgnesAI 最新一代 3.0 Flash 高速模型，兼顾极速响应与强工程推理能力，支持多 API Key 轮询负载均衡与 429 自动切换。'
    },
    {
      id: 'agnes-2.0-flash',
      name: 'Agnes 2.0 Flash',
      badge: 'Speed',
      desc: '通过 OpenAI 兼容端点接入的 Agnes 2.0 Flash。秒级超高速并发响应，工具链逻辑整合灵巧稳健，极致节约 Token 吞吐。'
    },
    {
      id: 'gpt-4o-mini',
      name: 'gpt-4o-mini',
      badge: 'Fast / Standard',
      desc: 'OpenAI 极速微型智能核心。兼重高性价比与快速决策，适合密集循环调度、快速微型探针。'
    },
    {
      id: 'gpt-4o',
      name: 'gpt-4o',
      badge: 'Flagship',
      desc: 'OpenAI 标志性多模态旗舰模型。推理精确，指令遵循完美，尤其适合硬核编程与多层脚本设计。'
    },
    {
      id: 'o3-mini',
      name: 'o3-mini',
      badge: 'Reasoning',
      desc: 'OpenAI 新一代低成本深度推理模型。通过自带思考链机制，提供更完美的复杂科学难题求解能力。'
    }
  ],
  'openrouter-api': [
    {
      id: 'anthropic/claude-sonnet-4-20250514',
      name: 'Claude Sonnet 4',
      badge: 'Best / Popular',
      desc: 'Anthropic Claude Sonnet 4，通过 OpenRouter 接入。平衡速度和质量，适合大多数编码和推理任务。'
    },
    {
      id: 'openai/gpt-4o-mini',
      name: 'GPT-4o mini (via OpenRouter)',
      badge: 'Fast',
      desc: '通过 OpenRouter 接入的 GPT-4o mini，快速低成本执行大量循环任务。'
    },
    {
      id: 'google/gemini-2.5-pro',
      name: 'Gemini 2.5 Pro (via OpenRouter)',
      badge: 'Reasoning',
      desc: '通过 OpenRouter 接入的 Gemini 2.5 Pro，强力推理和复杂任务。'
    },
    {
      id: 'deepseek/deepseek-chat',
      name: 'DeepSeek V3 (via OpenRouter)',
      badge: 'Value',
      desc: '通过 OpenRouter 接入的 DeepSeek V3，高性价比通用模型。'
    }
  ],
  'dashscope-api': [
    {
      id: 'qwen-plus',
      name: '通义千问 Qwen-Plus',
      badge: 'Balanced',
      desc: '阿里百炼 Qwen-Plus，平衡性能与成本，适合大多数编码和文本任务。'
    },
    {
      id: 'qwen-max',
      name: '通义千问 Qwen-Max',
      badge: 'Quality',
      desc: '阿里百炼 Qwen-Max，最强推理和复杂任务处理。'
    },
    {
      id: 'qwen-turbo',
      name: '通义千问 Qwen-Turbo',
      badge: 'Fast',
      desc: '阿里百炼 Qwen-Turbo，极速响应，适合高频次快速调用。'
    }
  ]
};

interface ProviderTabProps {
  onRefreshStatus: () => void;
}

export default function ProviderTab({ onRefreshStatus }: ProviderTabProps) {
  // Model & Provider settings states
  const [selectedProvider, setSelectedProvider] = useState('google-gemini');
  const [selectedModel, setSelectedModel] = useState('agnes-2.0-flash');
  const [keyState, setKeyState] = useState('Checking...');
  const [isChanging, setIsChanging] = useState(false);

  // Expanded fields for custom connections
  const [googleKey, setGoogleKey] = useState('');
  const [deepseekKey, setDeepseekKey] = useState('');
  const [deepseekUrl, setDeepseekUrl] = useState('https://api.deepseek.com/v1');
  const [openaiKey, setOpenaiKey] = useState('');
  const [openaiUrl, setOpenaiUrl] = useState('https://api.openai.com/v1');
  const [openrouterKey, setOpenrouterKey] = useState('');
  const [openrouterUrl, setOpenrouterUrl] = useState('https://openrouter.ai/api/v1');
  const [dashscopeKey, setDashscopeKey] = useState('');
  const [dashscopeUrl, setDashscopeUrl] = useState('https://dashscope.aliyuncs.com/compatible-mode/v1');

  // Server state presence flags
  const [hasGoogleKey, setHasGoogleKey] = useState(false);
  const [hasDeepseekKey, setHasDeepseekKey] = useState(false);
  const [hasOpenaiKey, setHasOpenaiKey] = useState(false);
  const [hasOpenrouterKey, setHasOpenrouterKey] = useState(false);
  const [hasDashscopeKey, setHasDashscopeKey] = useState(false);
  const [keyCounts, setKeyCounts] = useState<Record<string, number>>({});

  // Dynamic model list fetched from the provider's /models endpoint
  const [dynamicModels, setDynamicModels] = useState<Array<{ id: string; name: string }>>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState('');

  const fetchSettings = async () => {
    try {
      const res = await fetch('/api/settings');
      if (res.ok) {
        const data = await res.json();
        setSelectedProvider(data.provider || 'google-gemini');
        setSelectedModel(data.model || 'agnes-3.0-flash');
        setDeepseekUrl(data.deepseekUrl || 'https://api.deepseek.com/v1');
        setOpenaiUrl(data.openaiUrl || 'https://api.openai.com/v1');
        setOpenrouterUrl(data.openrouterUrl || 'https://openrouter.ai/api/v1');
        setDashscopeUrl(data.dashscopeUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1');
        setHasGoogleKey(!!data.hasGoogleKey);
        setHasDeepseekKey(!!data.hasDeepseekKey);
        setHasOpenaiKey(!!data.hasOpenaiKey);
        setHasOpenrouterKey(!!data.hasOpenrouterKey);
        setHasDashscopeKey(!!data.hasDashscopeKey);
        if (data.keyCounts) setKeyCounts(data.keyCounts);
        setKeyState(data.hasGoogleKey ? '已配置 (系统环境变量)' : '未配置 (将回退使用默认安全沙箱)');
        // After settings load, fetch dynamic model list for the active provider
        fetchDynamicModels(data.provider || 'google-gemini');
      }
    } catch (e) {
      console.error('Failed to fetch settings', e);
    }
  };

  useEffect(() => {
    fetchSettings();
  }, []);

  // Pull the real available model list from the provider's OpenAI-compatible /models endpoint.
  const fetchDynamicModels = async (provider: string) => {
    const compatibleProviders = ['openai-api', 'deepseek-api', 'openrouter-api', 'dashscope-api'];
    if (!compatibleProviders.includes(provider)) {
      setDynamicModels([]);
      setModelsError('');
      return;
    }
    setModelsLoading(true);
    setModelsError('');
    try {
      const res = await fetch(`/api/provider/models?provider=${encodeURIComponent(provider)}`);
      const data = await res.json();
      if (!res.ok) {
        setModelsError(data.error || '拉取模型列表失败');
        setDynamicModels([]);
      } else {
        setDynamicModels(data.models || []);
      }
    } catch (e: any) {
      setModelsError(e?.message || '拉取模型列表失败');
      setDynamicModels([]);
    } finally {
      setModelsLoading(false);
    }
  };

  const handleSaveSettings = async (
    prov: string,
    mdl: string,
    gKey?: string,
    dsKey?: string,
    dsUrl?: string,
    oaKey?: string,
    oaUrl?: string,
    orKey?: string,
    orUrl?: string,
    dashKey?: string,
    dashUrl?: string
  ) => {
    setIsChanging(true);
    try {
      const res = await fetch('/api/settings', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({
          provider: prov,
          model: mdl,
          googleKey: gKey !== undefined ? gKey : googleKey,
          deepseekKey: dsKey !== undefined ? dsKey : deepseekKey,
          deepseekUrl: dsUrl !== undefined ? dsUrl : deepseekUrl,
          openaiKey: oaKey !== undefined ? oaKey : openaiKey,
          openaiUrl: oaUrl !== undefined ? oaUrl : openaiUrl,
          openrouterKey: orKey !== undefined ? orKey : openrouterKey,
          openrouterUrl: orUrl !== undefined ? orUrl : openrouterUrl,
          dashscopeKey: dashKey !== undefined ? dashKey : dashscopeKey,
          dashscopeUrl: dashUrl !== undefined ? dashUrl : dashscopeUrl
        })
      });
      if (res.ok) {
        setSelectedProvider(prov);
        setSelectedModel(mdl);
        if (gKey !== undefined) setGoogleKey('');
        if (dsKey !== undefined) setDeepseekKey('');
        if (oaKey !== undefined) setOpenaiKey('');
        await fetchSettings();
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    } finally {
      setIsChanging(false);
    }
  };

  return (
            <div className="space-y-6">
              <div className="pb-4 border-b border-slate-200">
                <h3 className="text-md font-display font-black uppercase text-slate-900">智能体大语言模型与供应厂商配置</h3>
                <p className="text-xs text-slate-500 mt-1 leading-normal">
                  自主配置当前系统中所有决策智能体（Developer Agent 和 Task Automation Agent）底座的大模型推理架构。
                </p>
              </div>

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Provider Selector */}
                <div className="lg:col-span-1 space-y-4">
                  <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-5 space-y-4">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900">供应商选择</h4>

                    <select
                      value={selectedProvider}
                      onChange={(e) => {
                        const prov = e.target.value;
                        setSelectedProvider(prov);
                        const models = MODELS_BY_PROVIDER[prov];
                        if (models && models.length > 0) {
                          handleSaveSettings(prov, models[0].id);
                        } else {
                          fetchDynamicModels(prov);
                        }
                      }}
                      className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none focus:outline-none focus:ring-2 focus:ring-slate-950"
                    >
                      {Object.entries(PROVIDER_META).map(([id, meta]) => (
                        <option key={id} value={id}>{meta.label}</option>
                      ))}
                    </select>

                    <div className="text-[10px] text-slate-500 leading-relaxed">
                      {PROVIDER_META[selectedProvider]?.label} — {selectedProvider === 'google-gemini' ? 'Google 原生 SDK，无需额外配置' : '通过 OpenAI 兼容协议 /chat/completions 接入'}
                    </div>
                  </div>

                  {/* Dynamic Connection Form */}
                  <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-4 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900 border-b border-slate-100 pb-2">
                      ⚙️ {PROVIDER_META[selectedProvider]?.label} — {selectedProvider === 'google-gemini' ? '凭证重载' : '路由与认证'}
                    </h4>

                    {selectedProvider === 'google-gemini' ? (
                      <div className="space-y-3">
                        <div className="space-y-1">
                          <label className="text-[10px] uppercase font-bold text-slate-500 font-display block">API Key</label>
                          <input
                            type="password"
                            placeholder={hasGoogleKey ? '•••••••••••••••• (已配置)' : '输入 GEMINI_API_KEY'}
                            value={googleKey}
                            onChange={(e) => setGoogleKey(e.target.value)}
                            className="w-full text-xs font-mono bg-slate-50 border-2 border-slate-300 rounded-none p-2 focus:border-slate-900 focus:outline-none"
                          />
                        </div>
                        <button
                          onClick={() => handleSaveSettings(selectedProvider, selectedModel, googleKey)}
                          className="w-full text-xs font-display font-black uppercase tracking-wider bg-indigo-600 hover:bg-slate-900 text-white p-2.5 transition-all text-center cursor-pointer"
                        >
                          更新并重载 Gemini 凭证
                        </button>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        {/* API Key (Multi-Key Load Balancing & 429 Failover) */}
                        <div className="space-y-1">
                          <div className="flex items-center justify-between gap-2">
                            <label className="text-[10px] uppercase font-bold text-slate-500 font-display block">
                              API Key（支持多 Key 负载均衡）
                            </label>
                            {(keyCounts[selectedProvider] || 0) > 0 && (
                              <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 bg-emerald-50 text-emerald-700 border border-emerald-300">
                                已配 {keyCounts[selectedProvider]} 个 Key · 轮询 + 429 自动切换
                              </span>
                            )}
                          </div>
                          <textarea
                            rows={3}
                            placeholder={
                              (keyCounts[selectedProvider] || 0) > 0
                                ? `已配置 ${keyCounts[selectedProvider]} 个 Key（留空则保持原配置；输入多个 Key 请每行一个或用英文逗号分隔）`
                                : `支持多个 ${PROVIDER_META[selectedProvider]?.label} API Key（每行一个或逗号分隔，遇 429/403 自动切换下一个）`
                            }
                            value={
                              selectedProvider === 'deepseek-api' ? deepseekKey :
                              selectedProvider === 'openai-api' ? openaiKey :
                              selectedProvider === 'openrouter-api' ? openrouterKey :
                              selectedProvider === 'dashscope-api' ? dashscopeKey :
                              ''
                            }
                            onChange={(e) => {
                              if (selectedProvider === 'deepseek-api') setDeepseekKey(e.target.value);
                              else if (selectedProvider === 'openai-api') setOpenaiKey(e.target.value);
                              else if (selectedProvider === 'openrouter-api') setOpenrouterKey(e.target.value);
                              else if (selectedProvider === 'dashscope-api') setDashscopeKey(e.target.value);
                            }}
                            className="w-full text-xs font-mono bg-slate-50 border-2 border-slate-300 rounded-none p-2 focus:border-slate-900 focus:outline-none resize-y"
                          />
                          <p className="text-[10px] text-slate-400">
                            每行填入一个 Key（或英文逗号分隔），系统自动轮询负载均衡；单个 Key 触发 429 限流或 403 额度不足时立即切换下一个 Key。
                          </p>
                        </div>
                        {/* API Base URL */}
                        <div className="space-y-1">
                          <label className="text-[10px] uppercase font-bold text-slate-500 font-display block">API Base URL</label>
                          <input
                            type="text"
                            placeholder={PROVIDER_META[selectedProvider]?.defaultUrl}
                            value={
                              selectedProvider === 'deepseek-api' ? deepseekUrl :
                              selectedProvider === 'openai-api' ? openaiUrl :
                              selectedProvider === 'openrouter-api' ? openrouterUrl :
                              selectedProvider === 'dashscope-api' ? dashscopeUrl :
                              ''
                            }
                            onChange={(e) => {
                              if (selectedProvider === 'deepseek-api') setDeepseekUrl(e.target.value);
                              else if (selectedProvider === 'openai-api') setOpenaiUrl(e.target.value);
                              else if (selectedProvider === 'openrouter-api') setOpenrouterUrl(e.target.value);
                              else if (selectedProvider === 'dashscope-api') setDashscopeUrl(e.target.value);
                            }}
                            className="w-full text-xs font-mono bg-slate-50 border-2 border-slate-300 rounded-none p-2 focus:border-slate-900 focus:outline-none"
                          />
                        </div>
                        <button
                          onClick={() => {
                            if (selectedProvider === 'deepseek-api') handleSaveSettings(selectedProvider, selectedModel, undefined, deepseekKey, deepseekUrl);
                            else if (selectedProvider === 'openai-api') handleSaveSettings(selectedProvider, selectedModel, undefined, undefined, undefined, openaiKey, openaiUrl);
                            else if (selectedProvider === 'openrouter-api') handleSaveSettings(selectedProvider, selectedModel, undefined, undefined, undefined, undefined, undefined, openrouterKey, openrouterUrl);
                            else if (selectedProvider === 'dashscope-api') handleSaveSettings(selectedProvider, selectedModel, undefined, undefined, undefined, undefined, undefined, undefined, undefined, dashscopeKey, dashscopeUrl);
                          }}
                          className="w-full text-xs font-display font-black uppercase tracking-wider bg-indigo-600 hover:bg-slate-900 text-white p-2.5 transition-all text-center cursor-pointer"
                        >
                          更新并应用参数
                        </button>
                      </div>
                    )}
                  </div>
                </div>

                {/* Model Selector & Status */}
                <div className="lg:col-span-2 space-y-6">
                  {/* Model selector list */}
                  <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-4 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900 flex items-center justify-between">
                      <span>已启用大模型选择 ({PROVIDER_META[selectedProvider]?.label || selectedProvider})</span>
                      <span className="flex items-center gap-2">
                        {isChanging && <span className="text-[10px] text-amber-600 font-mono font-bold animate-pulse">配置向 SQLite 写入保存中...</span>}
                        {['openai-api', 'deepseek-api', 'openrouter-api', 'dashscope-api'].includes(selectedProvider) && (
                          <button
                            onClick={() => fetchDynamicModels(selectedProvider)}
                            disabled={modelsLoading}
                            title="从端点重新拉取可用模型列表"
                            className="flex items-center gap-1 text-[10px] font-mono font-bold uppercase border-2 border-slate-900 bg-slate-50 hover:bg-slate-100 text-slate-700 px-2 py-0.5 disabled:opacity-40 cursor-pointer transition-all"
                          >
                            <RefreshCw className={`w-3 h-3 ${modelsLoading ? 'animate-spin' : ''}`} />
                            刷新模型列表
                          </button>
                        )}
                      </span>
                    </h4>

                    {['openai-api', 'deepseek-api', 'openrouter-api', 'dashscope-api'].includes(selectedProvider) && (
                      <div className="text-[10px] text-slate-500 font-mono leading-relaxed border-l-2 border-slate-300 pl-2">
                        模型列表由端点 <span className="text-slate-700">/models</span> 实时拉取，非写死。{modelsLoading ? '拉取中...' : modelsError ? <span className="text-rose-600">{modelsError}</span> : `共 ${dynamicModels.length} 个可用模型`}
                      </div>
                    )}

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                      {(['openai-api', 'deepseek-api', 'openrouter-api', 'dashscope-api'].includes(selectedProvider)
                        ? (dynamicModels.length > 0
                          ? dynamicModels
                          : [{ id: '_empty', name: '暂无模型', badge: '', desc: modelsError || '请先在左侧配置该供应商的 API Key 与 Base URL，并点击「刷新模型列表」' }])
                        : (MODELS_BY_PROVIDER[selectedProvider] || MODELS_BY_PROVIDER['google-gemini'])
                      ).map((mdl: any) => {
                        const isStatic = mdl.desc !== undefined;
                        const isEmpty = mdl.id === '_empty';
                        return (
                        <div
                          key={mdl.id}
                          onClick={() => !isEmpty && handleSaveSettings(selectedProvider, mdl.id)}
                          className={`p-4 border-2 rounded-none transition-all relative flex flex-col justify-between ${
                            isEmpty ? 'border-dashed border-slate-300 bg-slate-50 cursor-default'
                            : selectedModel === mdl.id
                              ? 'border-indigo-600 bg-indigo-50/20 shadow-[2px_2px_0px_0px_rgba(79,70,229,1)] cursor-pointer'
                              : 'border-slate-900 bg-white hover:bg-slate-50 cursor-pointer'
                          }`}
                        >
                          <div className="space-y-1">
                            <div className="flex items-center justify-between">
                              <span className="text-xs font-mono font-extrabold text-slate-900">{mdl.name}</span>
                              {isStatic && mdl.badge && (
                                <span className="text-[8px] uppercase tracking-wider font-display font-black bg-slate-900 text-white px-1.5 py-0.5">{mdl.badge}</span>
                              )}
                              {!isStatic && !isEmpty && (
                                <span className="text-[8px] uppercase tracking-wider font-display font-black bg-emerald-600 text-white px-1.5 py-0.5">动态</span>
                              )}
                            </div>
                            <p className="text-[11px] text-slate-500 leading-relaxed font-sans pt-1">
                              {isStatic ? mdl.desc : isEmpty ? mdl.desc : `模型 ID: ${mdl.id}（由端点动态拉取）`}
                            </p>
                          </div>

                          <div className="flex items-center justify-end pt-3">
                            <span className={`text-[10px] font-bold font-mono px-2 py-0.5 border-2 ${
                              isEmpty ? 'bg-slate-100 text-slate-400 border-slate-300'
                              : selectedModel === mdl.id
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'bg-slate-50 text-slate-600 border-slate-900 hover:bg-slate-100'
                            }`}>
                              {isEmpty ? '待配置' : selectedModel === mdl.id ? '当前启用中' : '点击进行切换'}
                            </span>
                          </div>
                        </div>
                        );
                      })}
                    </div>
                  </div>

                  {/* System API Key info */}
                  <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-5 space-y-3">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900 flex items-center gap-2">
                      <Terminal className="w-4 h-4 text-indigo-600" />
                      <span>系统底层安全信道与凭证状态</span>
                    </h4>

                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-1">
                      <div className="space-y-1">
                        <span className="text-[10px] uppercase font-bold text-slate-500 font-display block">当前供应厂商凭证部署情况</span>
                        <div className="flex items-center gap-2 pt-0.5">
                          <span className={`w-2.5 h-2.5 rounded-full ${
                            (selectedProvider === 'google-gemini' && hasGoogleKey) ||
                            (selectedProvider === 'deepseek-api' && hasDeepseekKey) ||
                            (selectedProvider === 'openai-api' && hasOpenaiKey)
                              ? 'bg-emerald-500 border border-slate-900 animate-pulse' 
                              : 'bg-amber-500 border border-slate-900'
                          }`}></span>
                          <span className="text-xs font-mono font-black text-slate-950">
                            {selectedProvider === 'google-gemini'
                              ? (hasGoogleKey ? '已就绪 (自定义覆盖密钥或内置配置)' : '使用默认安全沙箱密钥')
                              : selectedProvider === 'deepseek-api'
                              ? (hasDeepseekKey ? '已部署 (自定义密钥已安全注入本端)' : '未配置 (将回退至系统内置沙箱)')
                              : (hasOpenaiKey ? '已部署 (自定义密钥已安全注入本端)' : '未配置 (将回退至系统内置沙箱)')
                            }
                          </span>
                        </div>
                      </div>

                      <div className="space-y-1">
                        <span className="text-[10px] uppercase font-bold text-slate-500 font-display block">凭证安全保护</span>
                        <span className="text-xs text-slate-600 leading-normal block font-sans">
                          所有请求均通过沙箱服务端的私有网关进行反向代理，API 凭证终身隐匿在 SQLite 安全介质或底层系统环境变量中，绝不暴露至前端浏览器。
                        </span>
                      </div>
                    </div>

                    <div className="border-t border-slate-200 pt-3 mt-1">
                      <p className="text-[10px] text-slate-500 leading-relaxed font-sans">
                        💡 <strong>温馨提示：</strong>如果您未输入自定义的 API 密钥，系统将自动回退使用 AI Studio 的 <strong>Gemini 默认安全中坚沙箱</strong> 运行所有智能体链条。您可以输入任何兼容开发接口（如 <code>https://api.deepseek.com/v1</code> 或您的自建中继代理）进行深度定制化开发。
                      </p>
                    </div>
                  </div>
                </div>
              </div>
            </div>
  );
}
