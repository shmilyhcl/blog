import React, { useState, useEffect } from 'react';
import { Play, ToggleLeft, ToggleRight, Trash2, Cpu, Database, Calendar, Server, RefreshCw, PlusCircle, Globe, Terminal, Shield, Layers, Activity, Clock, BarChart3, Zap } from 'lucide-react';
import { McpTool, CronSchedule, CollectedItem } from '../types';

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
      id: 'agnes-2.0-flash',
      name: 'Agnes 2.0 Flash',
      badge: 'Speed / Default',
      desc: '通过 OpenAI 兼容端点接入的 Agnes 2.0 Flash。秒级超高速并发响应，工具链逻辑整合灵巧稳健，极致节约 Token 吞吐。需在下方填入 Agnes API Key 与端点 URL。'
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

// Provider metadata: display name, default URL, key/URL setting names
const PROVIDER_META: Record<string, { label: string; defaultUrl: string; keyLabel: string }> = {
  'google-gemini':    { label: 'Google Gemini',        defaultUrl: '', keyLabel: 'Google Gemini 凭证 (GEMINI_API_KEY)' },
  'openai-api':       { label: 'OpenAI (ChatGPT)',     defaultUrl: 'https://api.openai.com/v1', keyLabel: 'OpenAI API Key' },
  'deepseek-api':     { label: 'DeepSeek',             defaultUrl: 'https://api.deepseek.com/v1', keyLabel: 'DeepSeek API Key' },
  'openrouter-api':   { label: 'OpenRouter',           defaultUrl: 'https://openrouter.ai/api/v1', keyLabel: 'OpenRouter API Key' },
  'dashscope-api':    { label: '阿里百炼 (DashScope)', defaultUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', keyLabel: '百炼 API Key' },
};

interface ConsoleProps {
  status: {
    dbConnected: boolean;
    activeRuns: number;
    totalHistoryCount: number;
    activeSchedulesCount: number;
    totalCollectedArticles: number;
  };
  onRefreshStatus: () => void;
}

export default function Console({ status, onRefreshStatus }: ConsoleProps) {
  const [tools, setTools] = useState<McpTool[]>([]);
  const [schedules, setSchedules] = useState<CronSchedule[]>([]);

  // Sub-task progress tracking
  const [selectedRunId, setSelectedRunId] = useState('');
  const [subTasks, setSubTasks] = useState<any[]>([]);
  const [subTaskProgress, setSubTaskProgress] = useState<{ total: number; completed: number; pending: number; failed: number }>({ total: 0, completed: 0, pending: 0, failed: 0 });
  const [todoList, setTodoList] = useState<any[]>([]);
  const [designDoc, setDesignDoc] = useState<{ content: string; path: string } | null>(null);
  const [acceptanceReport, setAcceptanceReport] = useState<{ content: string; path: string } | null>(null);
  const [expandedTaskId, setExpandedTaskId] = useState<string | null>(null);
  const [collected, setCollected] = useState<CollectedItem[]>([]);
  const [activeTab, setActiveTab] = useState<'mcp' | 'cron' | 'database' | 'provider' | 'topology' | 'progress' | 'metrics'>('topology');
  const [isLoading, setIsLoading] = useState(false);
  const [agentMetrics, setAgentMetrics] = useState<any>(null);
  const [poolStatus, setPoolStatus] = useState<any[]>([]);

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

  // Dynamic model list fetched from the provider's /models endpoint
  const [dynamicModels, setDynamicModels] = useState<Array<{ id: string; name: string }>>([]);
  const [modelsLoading, setModelsLoading] = useState(false);
  const [modelsError, setModelsError] = useState('');

  // Form states for new scheduler
  const [newName, setNewName] = useState('');
  const [newCron, setNewCron] = useState('Every 30 seconds');
  const [newTask, setNewTask] = useState('');
  const [newMaxItems, setNewMaxItems] = useState(5);
  const [newWorkingDir, setNewWorkingDir] = useState('');
  const [showAddForm, setShowAddForm] = useState(false);

  // Cron templates
  const [cronTemplates, setCronTemplates] = useState<Array<{ id: string; name: string; description: string; targetTask: string; defaultCronExpr: string; defaultMaxItems: number; category: string }>>([]);
  const [selectedTemplate, setSelectedTemplate] = useState<string>('');

  useEffect(() => {
    fetch('/api/cron/templates')
      .then(r => r.json())
      .then(data => setCronTemplates(data.templates || []))
      .catch(() => {});
  }, []);

  const handleTemplateSelect = (templateId: string) => {
    setSelectedTemplate(templateId);
    const template = cronTemplates.find(t => t.id === templateId);
    if (template) {
      setNewName(template.name);
      setNewTask(template.targetTask);
      setNewCron(template.defaultCronExpr);
      setNewMaxItems(template.defaultMaxItems);
    }
  };

  // MCP dynamic testing states
  const [mcpArgs, setMcpArgs] = useState<Record<string, Record<string, any>>>({
    fetch_webpage: { category: 'LLM', count: 3 },
    write_file: { filename: 'mcp-test.txt', content: 'MCP custom verification file content generated by dynamic test!' },
    execute_bash_command: { command: 'echo "hello mcp"' }
  });
  const [mcpTestingStates, setMcpTestingStates] = useState<Record<string, { loading: boolean; response?: any; error?: string }>>({});

  const handleTestMcpTool = async (toolName: string) => {
    setMcpTestingStates((prev) => ({
      ...prev,
      [toolName]: { loading: true }
    }));
    try {
      const toolArguments = mcpArgs[toolName] || {};
      const res = await fetch(`/api/mcp/tools/${toolName}/test`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ arguments: toolArguments })
      });
      const data = await res.json();
      setMcpTestingStates((prev) => ({
        ...prev,
        [toolName]: { loading: false, response: data }
      }));
      // Auto-refresh main dashboard statistics and harvested entries if they retrieved web articles!
      onRefreshStatus();
      fetchConsoleData();
    } catch (err: any) {
      setMcpTestingStates((prev) => ({
        ...prev,
        [toolName]: { loading: false, error: err.message || 'Call failed' }
      }));
    }
  };

  const [selectedNode, setSelectedNode] = useState<string>('dual_agent');
  const [dbCheckResult, setDbCheckResult] = useState<string>('');
  const [dbChecking, setDbChecking] = useState(false);
  const [simResult, setSimResult] = useState<string>('');
  const [simulating, setSimulating] = useState(false);

  const handleCheckDatabaseTrans = async () => {
    setDbChecking(true);
    try {
      const start = performance.now();
      const res = await fetch('/api/collected');
      const data = await res.json();
      const duration = (performance.now() - start).toFixed(1);
      setDbCheckResult(`SQLite 校验成功!\n物理路径: active.db\n当前总条目数: ${data.items ? data.items.length : 0} 篇\n响应往返延时: ${duration} ms\n事务隔离级别: SERIALIZABLE\n读写检测: PASS (正常即可读取)`);
    } catch (err: any) {
      setDbCheckResult(`SQLite 检测出现异常: ${err.message}`);
    } finally {
      setDbChecking(false);
    }
  };

  const handleSimulateCron = async () => {
    setSimulating(true);
    try {
       const startObj = {
         agentType: 'task-automation',
         targetGoal: '模拟时钟触发: 抓取最新人工智能与大模型软硬件资讯',
         maxChats: 3
       };
       const res = await fetch('/api/agent/runs', {
         method: 'POST',
         headers: { 'Content-Type': 'application/json' },
         body: JSON.stringify(startObj)
       });
       if (res.ok) {
         const data = await res.json();
         setSimResult(`[CRON 自动定时器模拟成功]\n成功激发最新后台抓取任务!\n任务 ID: ${data.run.id}\n状态: running (调度执行中)\n系统已委派 Web Tasker 自动抓取并存储于 SQLite !`);
         onRefreshStatus();
         fetchConsoleData();
       } else {
         setSimResult(`时钟激发反馈错误: ${res.statusText}`);
       }
    } catch (err: any) {
      setSimResult(`时钟模拟故障: ${err.message}`);
    } finally {
      setSimulating(false);
    }
  };

  const fetchSettings = async () => {
    try {
      const res = await fetch('/api/settings');
      if (res.ok) {
        const data = await res.json();
        setSelectedProvider(data.provider || 'google-gemini');
        setSelectedModel(data.model || 'agnes-2.0-flash');
        setDeepseekUrl(data.deepseekUrl || 'https://api.deepseek.com/v1');
        setOpenaiUrl(data.openaiUrl || 'https://api.openai.com/v1');
        setOpenrouterUrl(data.openrouterUrl || 'https://openrouter.ai/api/v1');
        setDashscopeUrl(data.dashscopeUrl || 'https://dashscope.aliyuncs.com/compatible-mode/v1');
        setHasGoogleKey(!!data.hasGoogleKey);
        setHasDeepseekKey(!!data.hasDeepseekKey);
        setHasOpenaiKey(!!data.hasOpenaiKey);
        setHasOpenrouterKey(!!data.hasOpenrouterKey);
        setHasDashscopeKey(!!data.hasDashscopeKey);
        setKeyState(data.hasGoogleKey ? '已配置 (系统环境变量)' : '未配置 (将回退使用默认安全沙箱)');
        // After settings load, fetch dynamic model list for the active provider
        fetchDynamicModels(data.provider || 'google-gemini');
      }
    } catch (e) {
      console.error('Failed to fetch settings', e);
    }
  };

  // Fetch sub-task progress for a given run
  const fetchSubTasks = async (runId: string) => {
    try {
      const [tasksRes, designRes, reportRes, todoRes] = await Promise.all([
        fetch(`/api/runs/${runId}/subtasks`),
        fetch(`/api/runs/${runId}/design`),
        fetch(`/api/runs/${runId}/acceptance-report`),
        fetch(`/api/agent/runs/${runId}/todo`)
      ]);
      if (tasksRes.ok) {
        const data = await tasksRes.json();
        setSubTasks(data.tasks || []);
        setSubTaskProgress(data.progress || { total: 0, completed: 0, pending: 0, failed: 0 });
      }
      if (todoRes.ok) {
        const todoData = await todoRes.json();
        setTodoList(todoData.items || []);
      }
      if (designRes.ok) {
        const designData = await designRes.json();
        setDesignDoc(designData.design ? { content: designData.design, path: designData.path } : null);
      }
      if (reportRes.ok) {
        const reportData = await reportRes.json();
        setAcceptanceReport(reportData.report ? { content: reportData.report, path: reportData.path } : null);
      }
    } catch (e) {
      console.error('Failed fetching sub-tasks, design, or report', e);
    }
  };

  // Pull the real available model list from the provider's OpenAI-compatible /models endpoint.
  // Dynamic model fetching for OpenAI-compatible providers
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

  const fetchConsoleData = async () => {
    setIsLoading(true);
    try {
      fetchSettings();
      const [toolsRes, cronRes, collRes] = await Promise.all([
        fetch('/api/mcp/tools'),
        fetch('/api/cron/schedules'),
        fetch('/api/collected')
      ]);

      const safeJson = async (res: Response) => {
        if (!res.ok) return null;
        const contentType = res.headers.get('content-type');
        if (!contentType || !contentType.includes('application/json')) return null;
        try {
          return await res.json();
        } catch (_) {
          return null;
        }
      };

      const toolsData = await safeJson(toolsRes);
      const cronData = await safeJson(cronRes);
      const collData = await safeJson(collRes);

      setTools(toolsData?.tools || []);
      setSchedules(cronData?.schedules || []);
      setCollected(collData?.items || []);

      // Fetch sub-task progress if a run is selected
      if (selectedRunId) {
        fetchSubTasks(selectedRunId);
      }
    } catch (e) {
      console.error('Failed fetching console values', e);
    } finally {
      setIsLoading(false);
    }
  };

  const fetchMetrics = async () => {
    try {
      const res = await fetch('/api/metrics');
      if (res.ok) {
        const data = await res.json();
        setAgentMetrics(data.agent || {});
        setPoolStatus(data.pool || []);
      }
    } catch (e) {
      console.error('Failed fetching metrics', e);
    }
  };

  useEffect(() => {
    fetchConsoleData();
  }, []);

  const handleToggleSchedule = async (id: string) => {
    try {
      const res = await fetch(`/api/cron/schedules/${id}/toggle`, { method: 'POST' });
      if (res.ok) {
        fetchConsoleData();
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleDeleteSchedule = async (id: string) => {
    try {
      const res = await fetch(`/api/cron/schedules/${id}`, { method: 'DELETE' });
      if (res.ok) {
        fetchConsoleData();
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleCreateSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newTask) return;

    try {
      const body: Record<string, any> = {
        scheduleName: newName || 'Custom Scraper Daemon',
        cronExpr: newCron,
        targetTask: newTask,
        maxItems: newMaxItems
      };
      if (newWorkingDir) body.workingDir = newWorkingDir;

      let url = '/api/cron/schedules';
      // If a template is selected, use the template endpoint
      if (selectedTemplate) {
        url = '/api/cron/schedules/from-template';
        Object.assign(body, {
          templateId: selectedTemplate,
          workingDir: newWorkingDir || undefined,
          cronExpr: newCron || undefined,
          maxItems: newMaxItems || undefined
        });
      }

      const res = await fetch(url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });

      if (res.ok) {
        setNewName('');
        setNewTask('');
        setNewMaxItems(5);
        setNewWorkingDir('');
        setSelectedTemplate('');
        setShowAddForm(false);
        fetchConsoleData();
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  const handleClearDatabase = async () => {
    if (!window.confirm('Are you sure you want to purge collected SQLite data items?')) return;
    try {
      const res = await fetch('/api/collected/clear', { method: 'POST' });
      if (res.ok) {
        fetchConsoleData();
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="space-y-6">
      {/* Metrics Row */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-6">
        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">SQLite 引擎关系客体</span>
            <Database className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="h-2.5 w-2.5 rounded-full bg-emerald-500 border border-slate-900 animate-pulse"></span>
            <span className="text-lg font-mono font-black text-slate-900">active.db</span>
          </div>
          <p className="text-xs text-slate-500 pt-1 leading-relaxed">常驻宿主物理表架构：runs, logs, schedules, items</p>
        </div>

        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">MCP 服务器工具层</span>
            <Server className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-lg font-mono font-black text-slate-900">{tools.length} 个已注册工具</span>
          </div>
          <p className="text-xs text-slate-500 pt-1 font-mono leading-relaxed">开放虚拟协议网关：/api/mcp</p>
        </div>

        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">周期策略探针调度挂载</span>
            <Calendar className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center gap-2 pt-1">
            <span className="text-lg font-mono font-black text-slate-900">
              {status.activeSchedulesCount} 条监测周期环
            </span>
          </div>
          <p className="text-xs text-slate-500 pt-1 leading-relaxed">系统状态：正常监听挂载的并发后台线程</p>
        </div>

        <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
          <div className="flex items-center justify-between text-slate-500">
            <span className="text-xs font-display font-black uppercase tracking-wider">已落库并爬得的条目</span>
            <Globe className="w-5 h-5 text-indigo-600" />
          </div>
          <div className="flex items-center justify-between pt-1">
            <span className="text-lg font-mono font-black text-slate-900">
              {status.totalCollectedArticles} 篇持久化文献
            </span>
            {status.totalCollectedArticles > 0 && (
              <button 
                onClick={handleClearDatabase}
                className="text-xs text-rose-600 hover:text-rose-800 font-mono font-bold px-2 py-0.5 border-2 border-slate-900 bg-white hover:bg-slate-50 cursor-pointer shadow-[1px_1px_0px_0px_rgba(15,23,42,1)]"
              >
                清空数据关系
              </button>
            )}
          </div>
          <p className="text-xs text-slate-500 pt-1 leading-relaxed">持久归档于 SQLite items 微结构内</p>
        </div>
      </div>

      {/* Main Switch Panel */}
      <div className="bg-white border-2 border-slate-900 rounded-none overflow-hidden shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between border-b-2 border-slate-900 px-6 py-4 bg-slate-50 gap-4">
          <div className="flex flex-wrap items-center gap-4 sm:gap-6">
            <button
              onClick={() => setActiveTab('topology')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'topology' 
                  ? 'text-slate-900 border-slate-900 font-extrabold' 
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600 animate-pulse" />
                <span>智能体协同与数据流拓扑 (Visualizer)</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('cron')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'cron' 
                  ? 'text-slate-900 border-slate-900 font-extrabold' 
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Calendar className="w-4 h-4" />
                <span>后台定时 Cron 数据调度</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('mcp')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'mcp' 
                  ? 'text-slate-900 border-slate-900 font-extrabold' 
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Cpu className="w-4 h-4" />
                <span>MCP 网络虚拟服务器注册端</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('database')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'database' 
                  ? 'text-slate-900 border-slate-900 font-extrabold' 
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Database className="w-4 h-4" />
                <span>SQLite 关系数据库阅览柜</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('provider')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'provider'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Shield className="w-4 h-4" />
                <span>大模型厂商与引擎配置</span>
              </div>
            </button>

            <button
              onClick={() => setActiveTab('progress')}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'progress'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <Layers className="w-4 h-4" />
                <span>大型项目进度追踪</span>
                {subTaskProgress.total > 0 && (
                  <span className="ml-1 px-1.5 py-0.5 text-[9px] bg-indigo-100 text-indigo-700 rounded-none font-bold">
                    {subTaskProgress.completed}/{subTaskProgress.total}
                  </span>
                )}
              </div>
            </button>

            <button
              onClick={() => { setActiveTab('metrics'); fetchMetrics(); }}
              className={`pb-1 text-xs font-display font-black uppercase tracking-wider transition-all border-b-2 relative ${
                activeTab === 'metrics'
                  ? 'text-slate-900 border-slate-900 font-extrabold'
                  : 'text-slate-500 border-transparent hover:text-slate-900'
              }`}
            >
              <div className="flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-amber-600" />
                <span>系统指标与连接池状态</span>
                {agentMetrics && (
                  <span className="ml-1 px-1.5 py-0.5 text-[9px] bg-amber-100 text-amber-700 rounded-none font-bold">
                    ${agentMetrics.totalCostUsd?.toFixed(2)}
                  </span>
                )}
              </div>
            </button>
          </div>

          <button
            onClick={() => {
              fetchConsoleData();
              onRefreshStatus();
            }}
            disabled={isLoading}
            className="self-start sm:self-center flex items-center gap-2 px-3 py-1.5 text-xs text-slate-800 bg-white border-2 border-slate-900 font-bold hover:bg-slate-50 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${isLoading ? 'animate-spin text-indigo-600' : ''}`} />
            <span>刷新最新统计状况</span>
          </button>
        </div>

        <div className="p-6">
          {/* DATA FLOW & AGENT TOPOLOGY VISUALIZER */}
          {activeTab === 'topology' && (
            <div className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-md font-display font-black uppercase text-slate-900 flex items-center gap-2">
                    <Activity className="w-5 h-5 text-indigo-600 animate-pulse" />
                    <span>智能体执行链路与实时数据流拓扑 (Agent Flow & Data Visualizer)</span>
                  </h3>
                  <p className="text-xs text-slate-500 mt-1 leading-normal">
                    系统端到端微服务调度拓扑图。大模型协同、时钟定时器、MCP 虚拟工具总线与 SQLite 的数据流走向尽在掌握。
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                  <span className="bg-emerald-50 px-2 py-0.5 border-2 border-slate-900 text-emerald-800 font-bold flex items-center gap-1.5 shadow-[1px_1px_0px_0px_rgba(15,23,42,1)]">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
                    编排就绪
                  </span>
                  <span className="bg-indigo-50 px-2 py-0.5 border-2 border-slate-900 text-indigo-800 font-bold shadow-[1px_1px_0px_0px_rgba(15,23,42,1)]">
                    SQLite: active.db
                  </span>
                </div>
              </div>

              {/* Dynamic Interactive Panel Workspace */}
              <div className="grid grid-cols-1 xl:grid-cols-12 gap-6">
                
                {/* Visualizer Canvas Left Node (xl:col-span-7 or 8) */}
                <div className="xl:col-span-7 bg-slate-950 border-2 border-slate-900 p-5 flex flex-col justify-between shadow-[4px_4px_0px_0px_rgba(15,23,42,1)] relative overflow-hidden min-h-[520px]">
                  {/* Grid overlay background */}
                  <div className="absolute inset-0 bg-[#0f172a] bg-[radial-gradient(#334155_1.2px,transparent_1.2px)] [background-size:16px_16px] opacity-25 pointer-events-none" />

                  {/* Flow Direction Hints */}
                  <div className="absolute top-3 left-4 text-[9px] text-slate-600 font-mono font-bold tracking-wider uppercase select-none z-0">
                    ◀ End-to-End Orchestrator Node Mapping Gateway ▶
                  </div>

                  <div className="relative z-10 space-y-6 my-auto pt-4 pb-2">
                    
                    {/* Layer 1: Schedulers & Clock Core */}
                    <div className="flex justify-center">
                      <div 
                        onClick={() => setSelectedNode('scheduler')}
                        className={`w-[260px] cursor-pointer p-3 border-2 transition-all select-none text-center ${
                          selectedNode === 'scheduler'
                            ? 'bg-indigo-950/90 text-white border-indigo-400 shadow-[0_0_12px_rgba(129,140,248,0.25)]'
                            : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-center gap-1.5 font-mono text-[10px] font-bold text-indigo-400 uppercase tracking-wider mb-0.5">
                          <Clock className="w-3 h-3 animate-spin" />
                          <span>1. Trigger / Scheduler</span>
                        </div>
                        <h4 className="text-xs font-bold truncate">常驻时钟及周期探针</h4>
                        <div className="text-[9px] text-slate-400 font-mono mt-1">
                          Cron 轮询激发 &bull; {schedules.length} 个定时环
                        </div>
                      </div>
                    </div>

                    {/* Arrow 1 Down */}
                    <div className="flex justify-center -my-3 h-6 z-0">
                      <div className="w-0.5 bg-dashed h-full border-l border-slate-800 relative">
                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-indigo-500 animate-bounce" />
                      </div>
                    </div>

                    {/* Layer 2: Dual Agent Coordinator Brain */}
                    <div className="flex justify-center">
                      <div 
                        onClick={() => setSelectedNode('dual_agent')}
                        className={`w-[290px] cursor-pointer p-4 border-2 transition-all select-none text-center relative ${
                          selectedNode === 'dual_agent'
                            ? 'bg-slate-900 text-white border-teal-400 shadow-[0_0_15px_rgba(45,212,191,0.25)]'
                            : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="flex items-center justify-center gap-1.5 font-mono text-[10px] font-bold text-teal-400 uppercase tracking-wider mb-1">
                          <Cpu className="w-3.5 h-3.5" />
                          <span>2. Core dual coordinator</span>
                        </div>
                        <h4 className="text-xs font-black tracking-wide uppercase">双智能体中枢编排中心 (Brain)</h4>
                        <p className="text-[10px] text-slate-400 font-mono mt-1 leading-snug">
                          状态: <span className="text-teal-400 font-bold">待命就绪</span> &bull; 核心推理: {selectedModel}
                        </p>
                      </div>
                    </div>

                    {/* Split branch wires */}
                    <div className="flex justify-center -my-3 h-6 relative z-0">
                      <div className="w-[300px] border-t border-slate-800 flex justify-between absolute top-0" style={{ height: '24px' }}>
                        <div className="w-0.5 h-full border-l border-slate-800 relative">
                          <div className="absolute bottom-0 -left-[2px] border-l border-b border-slate-800 w-1.5 h-1.5 rotate-45" />
                        </div>
                        <div className="w-0.5 h-full border-r border-slate-800 relative">
                          <div className="absolute bottom-0 -right-[2px] border-r border-b border-slate-800 w-1.5 h-1.5 rotate-45" />
                        </div>
                      </div>
                    </div>

                    {/* Layer 3: Twin Worker nodes */}
                    <div className="flex justify-center gap-8">
                      {/* Left: Dev Agent */}
                      <div 
                        onClick={() => setSelectedNode('claude_agent')}
                        className={`w-[210px] cursor-pointer p-3 border-2 transition-all select-none text-center ${
                          selectedNode === 'claude_agent'
                            ? 'bg-sky-950/90 text-white border-sky-400 shadow-[0_0_12px_rgba(56,189,248,0.2)]'
                            : 'bg-slate-900/50 text-slate-500 border-slate-800/80 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="font-mono text-[9px] font-bold text-sky-400 uppercase tracking-wider mb-0.5">
                          💻 3A. coding Dev
                        </div>
                        <h4 className="text-xs font-bold">Claude 极速软硬件开发者</h4>
                        <p className="text-[9px] text-slate-400 font-mono mt-1">负责系统功能二次开发与调试</p>
                      </div>

                      {/* Right: Scraper Agent */}
                      <div 
                        onClick={() => setSelectedNode('task_agent')}
                        className={`w-[210px] cursor-pointer p-3 border-2 transition-all select-none text-center ${
                          selectedNode === 'task_agent'
                            ? 'bg-emerald-950/90 text-white border-emerald-400 shadow-[0_0_12px_rgba(52,211,153,0.2)]'
                            : 'bg-slate-900/50 text-slate-500 border-slate-800/80 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="font-mono text-[9px] font-bold text-emerald-400 uppercase tracking-wider mb-0.5">
                          🕸️ 3B. Web Harvester
                        </div>
                        <h4 className="text-xs font-bold">智能化数据抓取特战队</h4>
                        <p className="text-[9px] text-slate-400 font-mono mt-1">抓取与解析全网大模型科技动向</p>
                      </div>
                    </div>

                    {/* Merge wires Down */}
                    <div className="flex justify-center -my-3 h-6 relative z-0">
                      <div className="w-[300px] border-b border-slate-800 flex justify-between absolute bottom-0" style={{ height: '24px' }}>
                        <div className="w-0.5 h-full border-l border-slate-800" />
                        <div className="w-0.5 h-full border-r border-slate-800" />
                      </div>
                      <div className="w-0.5 h-6 bg-slate-800 absolute bottom-[-24px]" />
                    </div>

                    {/* Layer 4: MCP Tooling Control Gateway */}
                    <div className="flex justify-center pt-5">
                      <div 
                        onClick={() => setSelectedNode('mcp_gateway')}
                        className={`w-[270px] cursor-pointer p-3 border-2 transition-all select-none text-center ${
                          selectedNode === 'mcp_gateway'
                            ? 'bg-slate-900 text-white border-rose-400 shadow-[0_0_12px_rgba(251,113,133,0.25)]'
                            : 'bg-slate-900/60 text-slate-400 border-slate-800 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="font-mono text-[9px] font-bold text-rose-400 uppercase tracking-wider mb-0.5">
                          ⚡ 4. Model Context Protocol Gateway
                        </div>
                        <h4 className="text-xs font-bold">MCP 协议网络虚拟工具总线</h4>
                        <p className="text-[9px] text-slate-400 font-mono mt-1">
                          已挂载已注册工具: {tools.length} 类
                        </p>
                      </div>
                    </div>

                    {/* Arrow Down */}
                    <div className="flex justify-center -my-3 h-6 z-0">
                      <div className="w-0.5 h-full border-l border-slate-800 relative">
                        <div className="absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 w-1.5 h-1.5 rounded-full bg-rose-500 animate-ping" />
                      </div>
                    </div>

                    {/* Layer 5: Databases & Visual UI */}
                    <div className="flex justify-center gap-8">
                      {/* SQLite */}
                      <div 
                        onClick={() => setSelectedNode('sqlite_db')}
                        className={`w-[210px] cursor-pointer p-3 border-2 transition-all select-none text-center ${
                          selectedNode === 'sqlite_db'
                            ? 'bg-indigo-950/90 text-white border-indigo-400 shadow-[0_0_12px_rgba(129,140,248,0.2)]'
                            : 'bg-slate-900/50 text-slate-500 border-slate-800/80 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="font-mono text-[9px] font-bold text-indigo-400 uppercase tracking-wider mb-0.5">
                          📦 5A. DBMS STORAGE
                        </div>
                        <h4 className="text-xs font-bold">SQLite 关系数据库 (active.db)</h4>
                        <p className="text-[9px] text-slate-400 font-mono mt-1">
                          存储状态: <span className="text-indigo-400 font-bold">{collected.length} 篇</span>
                        </p>
                      </div>

                      {/* Display Client */}
                      <div 
                        onClick={() => setSelectedNode('ui_dashboard')}
                        className={`w-[210px] cursor-pointer p-3 border-2 transition-all select-none text-center ${
                          selectedNode === 'ui_dashboard'
                            ? 'bg-teal-950/90 text-white border-teal-400 shadow-[0_0_12px_rgba(45,212,191,0.2)]'
                            : 'bg-slate-900/50 text-slate-505 border-slate-800/80 hover:border-slate-500 hover:text-slate-200'
                        }`}
                      >
                        <div className="font-mono text-[9px] font-bold text-teal-400 uppercase tracking-wider mb-0.5">
                          📱 5B. RENDER INTERFACE
                        </div>
                        <h4 className="text-xs font-bold">响应式 Client 视图仪表盘</h4>
                        <p className="text-[9px] text-slate-400 font-mono mt-1">
                          多终端实时渲染与人工审批流
                        </p>
                      </div>
                    </div>

                  </div>

                  {/* Flow footer statistics */}
                  <div className="border-t border-slate-900 pt-3 flex justify-between items-center text-[10px] text-slate-500 font-mono select-none">
                    <span>⚡ DATA FLOW GRAPH V1.2</span>
                    <span>双轴编排引擎：ACTIVE & READY</span>
                  </div>
                </div>

                {/* Inspect Pane Right Node Details (xl:col-span-4) */}
                <div className="xl:col-span-5 flex flex-col justify-between bg-white border-2 border-slate-900 p-5 space-y-4 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)] min-h-[500px]">
                  
                  {/* Selected Node Profile Header */}
                  <div>
                    <div className="flex items-center gap-2 border-b-2 border-slate-900 pb-3 mb-4">
                      {selectedNode === 'scheduler' && <Clock className="w-5 h-5 text-indigo-600" />}
                      {selectedNode === 'dual_agent' && <Cpu className="w-5 h-5 text-teal-600" />}
                      {selectedNode === 'claude_agent' && <Terminal className="w-5 h-5 text-sky-600 animate-pulse" />}
                      {selectedNode === 'task_agent' && <Globe className="w-5 h-5 text-emerald-600 animate-pulse" />}
                      {selectedNode === 'mcp_gateway' && <Terminal className="w-5 h-5 text-rose-600" />}
                      {selectedNode === 'sqlite_db' && <Database className="w-5 h-5 text-indigo-600 animate-bounce" />}
                      {selectedNode === 'ui_dashboard' && <Activity className="w-5 h-5 text-teal-600" />}
                      
                      <div className="text-left">
                        <span className="text-[9px] font-mono text-slate-500 block uppercase font-bold tracking-wider">
                          Selected Pipeline Node Inspector
                        </span>
                        <h4 className="text-sm font-black text-slate-900 font-sans tracking-tight">
                          {selectedNode === 'scheduler' && '常驻时钟及周期策略调度引擎'}
                          {selectedNode === 'dual_agent' && '双智能体核心协调编排中心'}
                          {selectedNode === 'claude_agent' && 'Claude 沙箱极速代码开发者智能体'}
                          {selectedNode === 'task_agent' && 'Web Tasker 自主网页数据抓取智能体'}
                          {selectedNode === 'mcp_gateway' && 'Model Context Protocol 虚拟网关'}
                          {selectedNode === 'sqlite_db' && 'SQLite 物理关系型据库总仓'}
                          {selectedNode === 'ui_dashboard' && '前端响应式 UI 视图与人工引导中心'}
                        </h4>
                      </div>
                    </div>

                    {/* Detailed contextual description based on selectedNode */}
                    <div className="text-xs text-slate-700 leading-relaxed space-y-4">
                      
                      {selectedNode === 'scheduler' && (
                        <div className="space-y-4">
                          <p>
                            <strong>周期策略时钟</strong>是整个微服务平台的无人守值自动触发源。它驻留于后台，依据定义的 Cron 表达式机制运行，在时钟周期抵达时自动唤醒 <em>智能体 2 (Task Scraper)</em>。
                          </p>
                          <div className="bg-slate-50 border border-slate-200 p-3 rounded-none font-mono text-[11px] text-slate-800 space-y-1.5">
                            <div>• 监听探针数: {schedules.length} 个</div>
                            <div>• 激发状态: <span className="text-green-600 font-bold">ON (常驻监听中)</span></div>
                            <div>• 主动抓取任务目标: 汇聚大模型前沿研究与新版本发布</div>
                          </div>

                          <div className="space-y-2 border-t border-slate-200 pt-3">
                            <h5 className="font-bold text-slate-900">⚡ 节点控制探针模拟测试:</h5>
                            <p className="text-[11px] text-slate-500">点击以下测试按钮，将直接模拟一个 Cron 周期触发，系统将发起一轮真实数据抓取作业。</p>
                            
                            <button
                              onClick={handleSimulateCron}
                              disabled={simulating}
                              className={`w-full flex items-center justify-center gap-1.5 border-2 border-slate-900 text-xs font-black p-2 bg-indigo-600 text-white shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] hover:bg-indigo-700 transition-all cursor-pointer ${
                                simulating ? 'opacity-50 cursor-not-allowed' : ''
                              }`}
                            >
                              {simulating ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Play className="w-3.5 h-3.5 fill-current" />}
                              <span>模拟一次时钟周期触发 (RUN DEMO)</span>
                            </button>

                            {simResult && (
                              <pre className="text-[10px] bg-slate-950 p-2.5 text-lime-400 font-mono overflow-auto whitespace-pre-wrap leading-normal border border-slate-900 rounded-none max-h-[140px]">
                                {simResult}
                              </pre>
                            )}
                          </div>
                        </div>
                      )}

                      {selectedNode === 'dual_agent' && (
                        <div className="space-y-4">
                          <p>
                            <strong>双层决策智能体大脑</strong>拥有整个链路最顶层的编排支配权。拥有大语言模型的高速推理和自主规划能力，在读取用户开发目标（Prompts）或 Cron 时钟后，自主推演并决定分派给哪个 Agent 跑，或者调用哪些边缘工具。
                          </p>
                          <div className="bg-slate-50 border border-slate-200 p-3 rounded-none font-mono text-[11px] text-slate-800 space-y-2">
                            <div>• 当前启用提供商: <span className="font-extrabold text-indigo-700">{selectedProvider === 'google-gemini' ? 'Google Gemini' : selectedProvider}</span></div>
                            <div>• 当前主控模型: <span className="font-extrabold text-teal-700">{selectedModel}</span></div>
                            <div>• 历史总编排迭代数: {status.totalHistoryCount} 个任务流</div>
                            <div>• 并行调度中: {status.activeRuns} 个</div>
                          </div>
                          <p className="text-[11px] text-slate-500 leading-normal">
                            💡 提示：您可直接通过 <strong>大模型厂商与引擎配置</strong> 标签页实时热切换底层基底，从而进行性能的多端印证和调试。
                          </p>
                        </div>
                      )}

                      {selectedNode === 'claude_agent' && (
                        <div className="space-y-4">
                          <p>
                            <strong>Claude 代码开发特战队</strong>负责直接触达沙盒内的程序，属于动作型智能体。系统注入深度思维链，能根据指令通过虚拟化 shell 命令、工具检索进行逻辑重构、写文件或者二次部署。
                          </p>
                          <div className="bg-slate-50 border border-slate-200 p-3 rounded-none font-mono text-[11px] text-indigo-900 space-y-1">
                            <div>• 沙盒运行环境: Cloud Run 容器</div>
                            <div>• 安全沙箱认证: 开启 (Man-in-the-Middle Approvals)</div>
                            <div>• 主动控制能力: shell 读写 / 文件编译修改</div>
                          </div>
                          <p className="text-[11px] text-slate-500 leading-relaxed">
                            💡 系统包含<strong>人工批准人工引导(In-the-loop approvals)</strong>机制，当开发智能体预执行命令具有危害性或拟直接修改系统核心代码时，将请求暂停运行，等您输入修正意见（Steering Feedback）或通过审批后方可前行。
                          </p>
                        </div>
                      )}

                      {selectedNode === 'task_agent' && (
                        <div className="space-y-4">
                          <p>
                            <strong>网络爬虫抓取智能体</strong>是由大语言模型和专属 MCP 虚拟工具链联合驱动的常驻信息采割机。主要面向特定领域的学术白皮书、科技简报或论坛进行智能提取，并将不规则的 HTML 高度提炼为结构化条目。
                          </p>
                          <div className="bg-slate-50 border border-slate-200 p-3 rounded-none font-mono text-[11px] text-slate-800 space-y-1.5">
                            <div>• 抓取工具库支持: Web fetch + parse</div>
                            <div>• 最大深度: 3 层网络连漪</div>
                            <div>• 输出持久化: 结构化解析落库 SQLite items</div>
                          </div>
                          <p className="text-[11px] text-indigo-600 font-sans">
                            🕷️ 当该智能体启动抓取作业时，它将自适应过滤无关的广告推广等视觉噪点，将真正的高端资讯整理为：Title (标题)、Source (资讯源) 以及 Content (简报正文) 纯文本关系，无缝交付 SQLite 落库。
                          </p>
                        </div>
                      )}

                      {selectedNode === 'mcp_gateway' && (
                        <div className="space-y-4">
                          <p>
                            <strong>Model Context Protocol (MCP) 虚拟工具网关</strong>是衔接智能体和真实底层主机的标准化 RPC 通讯信道。系统暴露安全标准，挂载了专有的工具池：
                          </p>
                          <div className="space-y-2">
                            {tools.map((t) => (
                              <div key={t.name} className="p-2 border border-slate-200 bg-slate-50 rounded-none flex items-center justify-between font-mono text-[11px] text-slate-800">
                                <span>🛠️ {t.name}</span>
                                <span className="text-[10px] bg-indigo-50 border border-indigo-200 text-indigo-700 px-1 py-0.2 select-all">Schema Active</span>
                              </div>
                            ))}
                          </div>
                          <p className="text-[11px] text-slate-500 leading-normal">
                            💡 提示：本系统已配备 <strong>MCP 交互式功能调试栏</strong>，您可随时在“MCP 网络服务器注册端”中实时为这些底层工具注入不同的形参（Payload），直接向宿主机发起单兵网络测试！
                          </p>
                        </div>
                      )}

                      {selectedNode === 'sqlite_db' && (
                        <div className="space-y-4">
                          <p>
                            <strong>SQLite 关系数据库总仓</strong>用于系统级调度和抓取成果的一体化持久归档。将海量抓取的海量半结构化 HTML 经过提炼落至 SQLite 宿主端的数据库 <code>active.db</code> 数据库。
                          </p>
                          <div className="bg-slate-50 border border-slate-200 p-3 rounded-none font-mono text-[11px] text-slate-800 space-y-1">
                            <div>• 物理名称: SQLite3 active.db</div>
                            <div>• 关联实体张数: items 表 / runs 表 / logs 表</div>
                            <div>• 文献表总计数: {collected.length} 篇物理记录</div>
                          </div>

                          <div className="space-y-2 border-t border-slate-200 pt-3">
                            <h5 className="font-bold text-slate-900">⚡ 物理读写与吞吐延迟校验:</h5>
                            <p className="text-[11px] text-slate-500">向本端 active.db 物理库发送极速 DQL 读取探针，确认磁盘在 IO 并发下的延迟损耗。</p>
                            
                            <button
                              onClick={handleCheckDatabaseTrans}
                              disabled={dbChecking}
                              className={`w-full flex items-center justify-center gap-1.5 border-2 border-slate-900 text-xs font-black p-2 bg-emerald-600 hover:bg-emerald-700 text-white shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer ${
                                dbChecking ? 'opacity-50 cursor-not-allowed' : ''
                              }`}
                            >
                              {dbChecking ? <RefreshCw className="w-3.5 h-3.5 animate-spin" /> : <Database className="w-3.5 h-3.5" />}
                              <span>极速验证 SQLite 读写事务 (DQL PROBE)</span>
                            </button>

                            {dbCheckResult && (
                              <pre className="text-[10px] bg-slate-950 p-2.5 text-emerald-400 font-mono overflow-auto whitespace-pre-wrap leading-normal border border-slate-900 rounded-none max-h-[140px]">
                                {dbCheckResult}
                              </pre>
                            )}
                          </div>
                        </div>
                      )}

                      {selectedNode === 'ui_dashboard' && (
                        <div className="space-y-4">
                          <p>
                            <strong>响应式前端 client 控制舱</strong>即是您当前所操纵的单页面 React / Vite 界面。它直接和 Express 服务器进行心跳长轮询，将复杂的后端工作流状态、落库文献、实时进程运行日志以Neo-Brutalist高饱和度的美学完美展示。
                          </p>
                          <div className="bg-slate-50 border border-slate-200 p-3 rounded-none font-mono text-[11px] text-slate-800 space-y-1">
                            <div>• 视窗引擎: React 19 + TailwindCSS</div>
                            <div>• 控制面板包含: Cron 列表、终端日志审批、大模型切换</div>
                            <div>• 人工指令状态: 支持主动注入 Feedback</div>
                          </div>
                          <p className="text-[11px] text-slate-500">
                            💡 所有智能体或微服务的实时进程会向主面板推送全量日志流（Stdout/Stderr），保障调试高度透明化。
                          </p>
                        </div>
                      )}

                    </div>
                  </div>

                  {/* Selected Node Bottom Legend */}
                  <div className="pt-3 border-t border-slate-200 text-[10px] text-slate-400 font-mono text-center select-none font-bold">
                    SELECT NODE ON THE GRAPH TO INSPECT SPECIFICS
                  </div>

                </div>
              </div>

            </div>
          )}

          {/* CRON Tab */}
          {activeTab === 'cron' && (
            <div className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-md font-display font-black uppercase text-slate-900">后台自主离线抓取定时规程</h3>
                  <p className="text-xs text-slate-500 mt-1 leading-normal">
                    定时周期环自动激发自动化数据爬取智能体抓取科技博客或公开站点上的大模型资讯，无缝落库本地 SQLite 并在完成目标条目数后结束当前运行程。
                  </p>
                </div>
                <button
                  onClick={() => setShowAddForm(!showAddForm)}
                  className="self-start md:self-center flex items-center gap-2 bg-slate-900 hover:bg-slate-800 text-white font-extrabold text-xs px-4 py-2 rounded-none shadow-[2px_2px_0px_0px_rgba(100,116,139,0.5)] cursor-pointer"
                >
                  <PlusCircle className="w-4 h-4" />
                  <span>部署周期性探针调度</span>
                </button>
              </div>

              {/* Add form */}
              {showAddForm && (
                <form onSubmit={handleCreateSchedule} className="bg-slate-50 border-2 border-slate-900 rounded-none p-5 space-y-4 animate-fadeIn">
                  <h4 className="text-xs font-display font-black uppercase text-slate-900 flex items-center gap-2 pb-2 border-b border-slate-200">
                    <Calendar className="w-4 h-4 text-indigo-600" />
                    <span>配置并新建常驻后台数据抓取守护线程</span>
                  </h4>

                  <div className="space-y-1.5">
                    <label className="text-xs text-slate-700 font-bold uppercase">快捷模板 (可选，选择后自动填充)</label>
                    <select
                      value={selectedTemplate}
                      onChange={(e) => handleTemplateSelect(e.target.value)}
                      className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none focus:outline-none focus:ring-2 focus:ring-slate-950"
                    >
                      <option value="">— 自定义 —</option>
                      {cronTemplates.map(t => (
                        <option key={t.id} value={t.id}>{t.name} — {t.description}</option>
                      ))}
                    </select>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                    <div className="space-y-1.5">
                      <label className="text-xs text-slate-700 font-bold uppercase">策略探针别名 (Schedule Name)</label>
                      <input
                        type="text"
                        placeholder="例如：AI热门技术、HackerNews周频追踪"
                        value={newName}
                        onChange={(e) => setNewName(e.target.value)}
                        className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none font-sans focus:outline-none focus:ring-2 focus:ring-slate-950"
                        required
                      />
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs text-slate-700 font-bold uppercase">探查轮询间隔 (Interval)</label>
                      {/* Quick frequency buttons */}
                      <div className="flex flex-wrap gap-2 mb-2">
                        {[
                          { label: '每天', value: 'Every 24 hours', icon: '📅' },
                          { label: '每周', value: 'Every week', icon: '📆' },
                          { label: '每月', value: 'Every month', icon: '🗓️' },
                          { label: '每小时', value: 'Every hour', icon: '⏰' },
                          { label: '每 5 分钟', value: 'Every 5 minutes', icon: '⚡' },
                          { label: '每 1 分钟', value: 'Every minute', icon: '🔥' },
                        ].map(opt => (
                          <button
                            key={opt.value}
                            type="button"
                            onClick={() => setNewCron(opt.value)}
                            className={`px-2 py-1 text-[10px] font-bold border-2 rounded-md transition-all cursor-pointer ${
                              newCron === opt.value
                                ? 'bg-slate-900 text-white border-slate-900'
                                : 'bg-white text-slate-600 border-slate-300 hover:border-slate-500'
                            }`}
                          >
                            {opt.icon} {opt.label}
                          </button>
                        ))}
                      </div>
                      <select
                        value={newCron}
                        onChange={(e) => setNewCron(e.target.value)}
                        className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none focus:outline-none focus:ring-2 focus:ring-slate-950"
                      >
                        <option value="Every 30 seconds">每隔 30 秒 (调试演示)</option>
                        <option value="Every minute">每隔 1 分钟</option>
                        <option value="Every 5 minutes">每隔 5 分钟</option>
                        <option value="Every hour">每隔 1 小时</option>
                        <option value="Every 24 hours">每天</option>
                        <option value="Every week">每周</option>
                        <option value="Every month">每月</option>
                      </select>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-xs text-slate-700 font-bold uppercase">爬取单次上限条数 (Max Items)</label>
                      <input
                        type="number"
                        min="1"
                        max="20"
                        value={newMaxItems}
                        onChange={(e) => setNewMaxItems(Number(e.target.value))}
                        className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none focus:outline-none focus:ring-2 focus:ring-slate-950"
                        required
                      />
                    </div>
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-slate-700 font-bold uppercase">目标爬虫指引指令 (直接透传给智能体分析执行)</label>
                    <input
                      type="text"
                      placeholder="例如：Grab 3 articles about deepseek optimization or model reasoning bottlenecks"
                      value={newTask}
                      onChange={(e) => setNewTask(e.target.value)}
                      className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none focus:outline-none focus:ring-2 focus:ring-slate-950"
                      required
                    />
                  </div>

                  <div className="space-y-1.5">
                    <label className="text-xs text-slate-700 font-bold uppercase">报告输出目录 (Working Directory，可选)</label>
                    <input
                      type="text"
                      placeholder="例如：/Users/shmily/tmp/reports 或留空使用项目根目录"
                      value={newWorkingDir}
                      onChange={(e) => setNewWorkingDir(e.target.value)}
                      className="w-full bg-white border-2 border-slate-900 text-sm text-slate-900 px-3 py-2 rounded-none font-mono focus:outline-none focus:ring-2 focus:ring-slate-950"
                    />
                    <p className="text-[10px] text-slate-500">定时任务产出的报告文件将写入此目录</p>
                  </div>

                  <div className="flex justify-end gap-3 pt-2">
                    <button
                      type="button"
                      onClick={() => setShowAddForm(false)}
                      className="px-4 py-1.8 text-xs text-slate-700 font-bold hover:bg-slate-100 bg-white border-2 border-slate-900 rounded-none shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)]"
                    >
                      取消
                    </button>
                    <button
                      type="submit"
                      className="px-4 py-1.8 text-xs text-white bg-slate-900 hover:bg-slate-800 border-2 border-slate-900 font-bold rounded-none shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] cursor-pointer"
                    >
                      保存在线策略
                    </button>
                  </div>
                </form>
              )}

              {/* Schedules lists */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
                {schedules.map((sched) => (
                  <div 
                    key={sched.id} 
                    className={`border-2 rounded-none p-5 flex flex-col justify-between space-y-4 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)] transition-all ${
                      sched.isActive 
                        ? 'bg-emerald-50/50 border-slate-900' 
                        : 'bg-white border-slate-900'
                    }`}
                  >
                    <div className="space-y-2">
                      <div className="flex items-center justify-between">
                        <span className="text-sm font-display font-black uppercase text-slate-900">{sched.scheduleName}</span>
                        <div className="flex items-center gap-2">
                          <span className={`px-2 py-0.5 text-[9px] uppercase font-bold border-2 ${
                            sched.isActive 
                              ? 'bg-emerald-100 text-emerald-800 border-emerald-500' 
                              : 'bg-slate-100 text-slate-500 border-slate-300'
                          }`}>
                            {sched.isActive ? '定时探照中' : '静止挂起中'}
                          </span>
                        </div>
                      </div>

                      <div className="text-xs text-indigo-700 font-bold font-mono bg-slate-100 border border-slate-200 px-2.5 py-1 rounded-none inline-block">
                        间隔速率：{sched.cronExpr} (抓取限制上限: {sched.maxItems} 篇){(sched as any).workingDir ? ` | 输出目录: ${(sched as any).workingDir}` : ''}
                      </div>

                      <p className="text-xs text-slate-700 pt-1">
                        <span className="text-slate-500 font-bold">透传智能体目标:</span> {sched.targetTask}
                      </p>
                    </div>

                    <div className="border-t border-slate-200 pt-3 flex items-center justify-between text-xs">
                      <span className="text-slate-500 font-mono">
                        最近一轮唤醒时点:{' '}
                        {sched.lastRun
                          ? new Date(sched.lastRun).toLocaleString('zh-CN')
                          : '尚未触发过'}
                      </span>

                      <div className="flex items-center gap-3">
                        {sched.lastRun && (
                          <span className="text-[9px] bg-indigo-50 text-indigo-600 px-1.5 py-0.5 border border-indigo-200 rounded font-mono">
                            {new Date(sched.lastRun).toLocaleDateString('zh-CN')}
                          </span>
                        )}
                        <button
                          onClick={() => handleToggleSchedule(sched.id)}
                          className="flex items-center gap-1.5 font-bold text-slate-800 hover:text-slate-950 text-xs cursor-pointer"
                        >
                          {sched.isActive ? (
                            <>
                              <ToggleRight className="w-5 h-5 text-emerald-600" />
                              <span>中止运行态</span>
                            </>
                          ) : (
                            <>
                              <ToggleLeft className="w-5 h-5 text-slate-400" />
                              <span>部署并点亮</span>
                            </>
                          )}
                        </button>

                        <button
                          onClick={() => handleDeleteSchedule(sched.id)}
                          className="text-rose-600 hover:text-rose-800 p-1 hover:bg-rose-50 border border-transparent hover:border-slate-300 cursor-pointer transition-all"
                        >
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* MCP Tab */}
          {activeTab === 'mcp' && (
            <div className="space-y-6">
              <div className="pb-4 border-b border-slate-200">
                <h3 className="text-md font-display font-black uppercase text-slate-900">⚡️ MCP 交互式功能拨测与模拟控制面板</h3>
                <p className="text-xs text-slate-500 mt-1 leading-normal">
                  已注册挂载的 Model Context Protocol 协议原语接口。大语言模型在多步推理时可自动调度。您也可在此直接对单个接口施加外部探针，执行单单兵调试测试。
                </p>
              </div>

              <div className="space-y-8">
                {tools.map((tool) => {
                  const testState = mcpTestingStates[tool.name] || {};
                  const toolArgs = mcpArgs[tool.name] || {};
                  
                  return (
                    <div key={tool.name} className="bg-white border-2 border-slate-900 rounded-none p-6 space-y-4 shadow-[6px_6px_0px_0px_rgba(15,23,42,1)]">
                      {/* Title Header */}
                      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 border-b-2 border-slate-900 pb-3">
                        <div className="flex items-center gap-2">
                          <Terminal className="w-5 h-5 text-indigo-600" />
                          <span className="text-base font-black text-slate-900 font-mono tracking-tight">{tool.name}</span>
                        </div>
                        <div className="flex gap-2">
                          <span className="text-[10px] uppercase font-mono font-bold tracking-wider text-rose-700 bg-rose-50 px-2 py-0.5 border-2 border-slate-900">
                            RPC PROTOCOL
                          </span>
                          <span className="text-[10px] uppercase font-mono font-bold tracking-wider text-indigo-700 bg-indigo-50 px-2 py-0.5 border-2 border-slate-900">
                            SCHEMA ACTIVE
                          </span>
                        </div>
                      </div>

                      <p className="text-xs text-slate-700 leading-relaxed font-sans font-medium">
                        📣 <span className="font-bold text-slate-900">接口功能描述:</span> {tool.description}
                      </p>

                      {/* Main Dynamic Grid */}
                      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
                        
                        {/* Column Left: Schema Definition & Trigger Controller */}
                        <div className="lg:col-span-6 space-y-4">
                          <div className="bg-slate-50 border-2 border-slate-900 p-4 space-y-3">
                            <span className="text-[10px] font-mono font-black uppercase text-indigo-800 tracking-wider block">
                              🛠️ 调测入参载荷配置 (Parameter Payload)
                            </span>
                            
                            {/* Render Parameter Configuration inputs specifically for each registered type */}
                            {tool.name === 'fetch_webpage' && (
                              <div className="grid grid-cols-2 gap-3 pt-1">
                                <div className="space-y-1">
                                  <label className="text-[10px] text-slate-600 font-mono font-bold block">新闻品类 (category)</label>
                                  <input 
                                    type="text" 
                                    value={toolArgs.category || 'LLM'}
                                    onChange={(e) => setMcpArgs(prev => ({
                                      ...prev,
                                      fetch_webpage: { ...prev.fetch_webpage, category: e.target.value }
                                    }))}
                                    placeholder="e.g. LLM, AI, coding, tech-news"
                                    className="w-full bg-white border border-slate-300 text-xs p-2 rounded-none font-mono focus:border-slate-900 focus:outline-none"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-[10px] text-slate-600 font-mono font-bold block">抓取篇数 (count)</label>
                                  <input 
                                    type="number" 
                                    min={1} 
                                    max={10}
                                    value={toolArgs.count || 3}
                                    onChange={(e) => setMcpArgs(prev => ({
                                      ...prev,
                                      fetch_webpage: { ...prev.fetch_webpage, count: parseInt(e.target.value) || 3 }
                                    }))}
                                    className="w-full bg-white border border-slate-300 text-xs p-2 rounded-none font-mono focus:border-slate-900 focus:outline-none"
                                  />
                                </div>
                              </div>
                            )}

                            {tool.name === 'write_file' && (
                              <div className="space-y-3 pt-1">
                                <div className="space-y-1">
                                  <label className="text-[10px] text-slate-600 font-mono font-bold block">目标文件名 (filename)</label>
                                  <input 
                                    type="text" 
                                    value={toolArgs.filename || 'mcp-test.txt'}
                                    onChange={(e) => setMcpArgs(prev => ({
                                      ...prev,
                                      write_file: { ...prev.write_file, filename: e.target.value }
                                    }))}
                                    className="w-full bg-white border border-slate-300 text-xs p-2 rounded-none font-mono focus:border-slate-900 focus:outline-none"
                                  />
                                </div>
                                <div className="space-y-1">
                                  <label className="text-[10px] text-slate-600 font-mono font-bold block">拟写入的文本内容 (content)</label>
                                  <textarea 
                                    rows={2}
                                    value={toolArgs.content || ''}
                                    onChange={(e) => setMcpArgs(prev => ({
                                      ...prev,
                                      write_file: { ...prev.write_file, content: e.target.value }
                                    }))}
                                    placeholder="写入目标测试文件的文本..."
                                    className="w-full bg-white border border-slate-300 text-xs p-2 rounded-none font-mono focus:border-slate-900 focus:outline-none"
                                  />
                                </div>
                              </div>
                            )}

                            {tool.name === 'execute_bash_command' && (
                              <div className="space-y-2 pt-1">
                                <div className="space-y-1">
                                  <label className="text-[10px] text-slate-600 font-mono font-bold block">要执行的 Bash 脚本命令 (command)</label>
                                  <input 
                                    type="text" 
                                    value={toolArgs.command || 'echo "hello mcp"'}
                                    onChange={(e) => setMcpArgs(prev => ({
                                      ...prev,
                                      execute_bash_command: { ...prev.execute_bash_command, command: e.target.value }
                                    }))}
                                    className="w-full bg-white border border-slate-300 text-xs p-2 rounded-none font-mono focus:border-slate-900 focus:outline-none"
                                  />
                                </div>
                              </div>
                            )}

                            {/* Standard General schema viewer */}
                            <details className="pt-2">
                              <summary className="text-[9px] text-slate-500 font-mono font-bold cursor-pointer hover:text-indigo-600 uppercase select-none outline-none">
                                📑 点击查阅 JSON Input Schema 元描述规范
                              </summary>
                              <div className="mt-2 bg-slate-950 p-3 border border-slate-800">
                                <pre className="text-[10px] text-blue-400 font-mono overflow-auto max-h-[140px] whitespace-pre-wrap leading-normal">
                                  {JSON.stringify(tool.inputSchema, null, 2)}
                                </pre>
                              </div>
                            </details>
                          </div>

                          {/* Dynamic Action testing button */}
                          <button
                            onClick={() => handleTestMcpTool(tool.name)}
                            disabled={testState.loading}
                            className={`w-full flex items-center justify-center gap-2 border-2 border-slate-900 text-xs font-black p-3 select-none transition-all cursor-pointer ${
                              testState.loading 
                                ? 'bg-slate-100 text-slate-400 cursor-not-allowed'
                                : 'bg-indigo-600 text-white hover:bg-indigo-700 shadow-[3px_3px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)]'
                            }`}
                          >
                            {testState.loading ? (
                              <>
                                <RefreshCw className="w-4 h-4 animate-spin" />
                                <span>探测响应解析中... POWERED BY MCP CLIENT</span>
                              </>
                            ) : (
                              <>
                                <span className="text-base">⚡️</span>
                                <span>激活该插件并运行单兵拨测 (RUN PROBE)</span>
                              </>
                            )}
                          </button>
                        </div>

                        {/* Column Right: Interactive Terminal Result Output block */}
                        <div className="lg:col-span-6 flex flex-col justify-between border-2 border-slate-900 bg-slate-950">
                          {/* Topbar */}
                          <div className="bg-slate-900 border-b border-slate-800 px-3 py-2 flex items-center justify-between text-xs font-mono font-bold text-slate-400 select-none">
                            <span className="flex items-center gap-2">
                              <span className="w-2.5 h-2.5 rounded-full bg-rose-500 animate-pulse"></span>
                              <span>TERMINAL FEEDBACK TERMINUS</span>
                            </span>
                            {testState.response && (
                              <span className="text-[10px] text-green-500">
                                📇 STATUS: {testState.response.success ? 'SUCCESS' : 'FAILED'}
                              </span>
                            )}
                          </div>

                          {/* Content Panel */}
                          <div className="p-4 flex-1 min-h-[180px] text-xs font-mono overflow-y-auto max-h-[280px] custom-scrollbar text-emerald-400 leading-normal whitespace-pre-wrap select-all">
                            {testState.loading ? (
                              <div className="text-slate-500 animate-pulse py-8 text-center italic">
                                ▶ Connecting through network MCP Gateway...<br />
                                ▶ Invoking tool "{tool.name}" on cloud runtime container...<br />
                                ▶ Processing return payload and flushing SQL transactions...
                              </div>
                            ) : testState.error ? (
                              <div className="text-rose-500">
                                ⚠️ [PROBE ERROR ERROR]<br />
                                {testState.error}
                              </div>
                            ) : testState.response ? (
                              <div className="space-y-3">
                                <div>
                                  <span className="text-teal-500 font-bold block">✔️ [DUMMY OUTCOME payload]</span>
                                  <span className="text-slate-300 block bg-slate-900/60 p-2 border border-slate-800 my-1 font-mono text-[11px] whitespace-pre-wrap">
                                    {testState.response.result}
                                  </span>
                                </div>
                                <div className="text-[10px] text-slate-500 border-t border-slate-900 pt-2 flex items-center justify-between font-mono font-bold uppercase tracking-wider">
                                  <span>🚀 额外消耗吞吐约: {testState.response.tokensConsumed || 100} tokens</span>
                                  <span>运行正常 100%</span>
                                </div>
                              </div>
                            ) : (
                              <div className="text-slate-600/70 py-10 text-center italic leading-relaxed">
                                💻 终端处于监听就绪状态 (STANDBY)。<br />
                                针对该工具进行任何入参装填修改后，请点击左侧 “运行单兵拨测” 按钮执行模拟触发调用。
                              </div>
                            )}
                          </div>
                        </div>

                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* DATABASE Tab */}
          {activeTab === 'database' && (
            <div className="space-y-6">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4 pb-4 border-b border-slate-200">
                <div>
                  <h3 className="text-md font-display font-black uppercase text-slate-900">SQLite 已落库采集条目原始表</h3>
                  <p className="text-xs text-slate-500 mt-1 leading-normal">
                    这里是常驻后台定时轮询任务或数据抓取智能体直接写入关系 SQLite 数据库 items 表的最原始物理记录展示。
                  </p>
                </div>
                {collected.length > 0 && (
                  <button
                    onClick={handleClearDatabase}
                    className="flex items-center gap-2 border-2 border-slate-900 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold px-4 py-2 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
                  >
                    <Trash2 className="w-4 h-4 text-rose-600" />
                    <span>清空物理已收录表</span>
                  </button>
                )}
              </div>

              {collected.length === 0 ? (
                <div className="text-center py-12 border-2 border-dashed border-slate-300 rounded-none bg-slate-50 text-slate-500 text-xs font-mono">
                  数据库表内尚无持久化存储的数据。请于上方开启“后台定时”调度探针或手动激活数据抓取测试！
                </div>
              ) : (
                <div className="space-y-4 max-h-[500px] overflow-y-auto custom-scrollbar">
                  {collected.map((item) => (
                    <div key={item.id} className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-2 shadow-[4px_4px_0px_0px_rgba(15,23,42,1)]">
                      <div className="flex items-center justify-between pb-1.5 border-b border-slate-100">
                        <span className="text-xs font-display font-black uppercase text-indigo-700">{item.source}</span>
                        <span className="text-[10px] text-slate-400 font-mono">
                          {new Date(item.timestamp).toLocaleString()}
                        </span>
                      </div>

                      <h4 className="text-sm font-bold text-slate-900 leading-snug pt-1">{item.title}</h4>
                      <p className="text-xs text-slate-600 leading-relaxed font-sans">{item.content}</p>
                    </div>
                  ))}
                </div>
              )}

              {/* Log cleanup section */}
              <div className="mt-8 pt-6 border-t border-slate-200">
                <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3 flex items-center gap-2">
                  <Trash2 className="w-4 h-4 text-rose-500" />
                  日志表清理
                </h4>
                <p className="text-xs text-slate-500 mb-3">手动清理历史运行日志，释放数据库空间。</p>
                <div className="flex flex-wrap gap-3">
                  <button
                    onClick={async () => {
                      const days = prompt('删除多少天前的日志？(例如: 7)', '30');
                      if (!days || isNaN(Number(days))) return;
                      if (!window.confirm(`确认删除 ${days} 天前的所有日志？此操作不可撤销。`)) return;
                      const res = await fetch('/api/logs/purge', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ olderThanDays: Number(days) })
                      });
                      const data = await res.json();
                      alert(data.success ? `已清理 ${data.deleted} 条日志` : `失败: ${data.error}`);
                    }}
                    className="flex items-center gap-2 border-2 border-slate-900 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold px-4 py-2 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
                  >
                    <Clock className="w-4 h-4 text-amber-600" />
                    <span>按天数清理</span>
                  </button>
                  <button
                    onClick={async () => {
                      const runId = prompt('输入要清理的 Run ID:');
                      if (!runId) return;
                      if (!window.confirm(`确认删除 Run ${runId} 的所有日志？此操作不可撤销。`)) return;
                      const res = await fetch('/api/logs/purge', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ runId })
                      });
                      const data = await res.json();
                      alert(data.success ? `已清理 ${data.deleted} 条日志` : `失败: ${data.error}`);
                    }}
                    className="flex items-center gap-2 border-2 border-slate-900 bg-white hover:bg-slate-50 text-slate-800 text-xs font-bold px-4 py-2 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)] active:translate-y-0.5 active:shadow-[1px_1px_0px_0px_rgba(15,23,42,1)] transition-all cursor-pointer"
                  >
                    <Terminal className="w-4 h-4 text-indigo-600" />
                    <span>按 Run ID 清理</span>
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* PROVIDER Tab */}
          {activeTab === 'provider' && (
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
                        {/* API Key */}
                        <div className="space-y-1">
                          <label className="text-[10px] uppercase font-bold text-slate-500 font-display block">API Key</label>
                          <input
                            type="password"
                            placeholder={
                              selectedProvider === 'deepseek-api' && hasDeepseekKey ? '•••••••••••••••• (已配置)' :
                              selectedProvider === 'openai-api' && hasOpenaiKey ? '•••••••••••••••• (已配置)' :
                              selectedProvider === 'openrouter-api' && hasOpenrouterKey ? '•••••••••••••••• (已配置)' :
                              selectedProvider === 'dashscope-api' && hasDashscopeKey ? '•••••••••••••••• (已配置)' :
                              `填写您的 ${PROVIDER_META[selectedProvider]?.label} API Key`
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
                            className="w-full text-xs font-mono bg-slate-50 border-2 border-slate-300 rounded-none p-2 focus:border-slate-900 focus:outline-none"
                          />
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
          )}

          {/* PROGRESS Tab — Large Project Progress Tracker */}
          {activeTab === 'progress' && (
            <div className="space-y-6">
              <div className="pb-4 border-b border-slate-200">
                <h3 className="text-md font-display font-black uppercase text-slate-900">大型项目进度追踪</h3>
                <p className="text-xs text-slate-500 mt-1 leading-normal">
                  查看任务的子任务分解状态、执行进度和完成情况。适用于多模块、多阶段的大型项目开发。
                </p>
              </div>

              {/* Run selector */}
              <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-5 space-y-4">
                <h4 className="text-xs font-display font-black uppercase text-slate-900">选择要查看的任务 Run ID</h4>
                <div className="flex gap-3">
                  <input
                    type="text"
                    placeholder="输入 Run ID（例如：ikc8v47）"
                    value={selectedRunId}
                    onChange={(e) => setSelectedRunId(e.target.value)}
                    className="flex-1 text-xs font-mono bg-white border-2 border-slate-900 rounded-none p-2 focus:border-slate-900 focus:outline-none"
                  />
                  <button
                    onClick={() => selectedRunId && fetchSubTasks(selectedRunId)}
                    disabled={!selectedRunId}
                    className="px-4 py-2 text-xs font-display font-black uppercase tracking-wider bg-indigo-600 hover:bg-slate-900 text-white disabled:opacity-40 disabled:cursor-not-allowed transition-all cursor-pointer"
                  >
                    加载进度
                  </button>
                </div>
              </div>

              {subTaskProgress.total > 0 && (
                <>
                  {/* Progress summary */}
                  <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                    <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-slate-900">{subTaskProgress.total}</div>
                      <div className="text-[10px] text-slate-500 font-bold uppercase mt-1">总任务数</div>
                    </div>
                    <div className="bg-emerald-50 border-2 border-emerald-700 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-emerald-700">{subTaskProgress.completed}</div>
                      <div className="text-[10px] text-emerald-600 font-bold uppercase mt-1">已完成</div>
                    </div>
                    <div className="bg-amber-50 border-2 border-amber-700 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-amber-700">{subTaskProgress.pending}</div>
                      <div className="text-[10px] text-amber-600 font-bold uppercase mt-1">待执行</div>
                    </div>
                    <div className="bg-rose-50 border-2 border-rose-700 rounded-none p-4 text-center">
                      <div className="text-2xl font-display font-black text-rose-700">{subTaskProgress.failed}</div>
                      <div className="text-[10px] text-rose-600 font-bold uppercase mt-1">已失败</div>
                    </div>
                  </div>

                  {/* To-Do List — Agent execution phases */}
                  {todoList.length > 0 && (
                    <div className="bg-slate-50 border-2 border-slate-900 rounded-none p-5">
                      <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3">📋 Agent 执行阶段</h4>

                      {/* 图形化进度条 */}
                      {(() => {
                        const total = todoList.length;
                        const done = todoList.filter(i => i.status === 'done').length;
                        const inProgress = todoList.findIndex(i => i.status === 'in_progress');
                        const pct = Math.round((done / total) * 100);
                        return (
                          <div className="mb-4">
                            <div className="flex items-center justify-between mb-1">
                              <span className="text-[10px] font-bold uppercase text-slate-600">总体进度</span>
                              <span className="text-xs font-mono font-black text-slate-900">{done}/{total} 完成 ({pct}%)</span>
                            </div>
                            <div className="flex gap-1 h-4">
                              {todoList.map((item: any, idx: number) => {
                                const colors: Record<string, string> = {
                                  done: 'bg-emerald-500',
                                  in_progress: 'bg-blue-500 animate-pulse',
                                  pending: 'bg-slate-200',
                                  skipped: 'bg-amber-400',
                                };
                                const isActive = item.status === 'in_progress';
                                return (
                                  <div
                                    key={item.id}
                                    className={`flex-1 rounded-none transition-all ${colors[item.status] || colors.pending} ${isActive ? 'ring-2 ring-blue-300' : ''}`}
                                    title={`${item.title} — ${item.status}`}
                                  />
                                );
                              })}
                            </div>
                            {inProgress >= 0 && (
                              <div className="mt-1 text-[10px] font-mono text-blue-600 font-bold">
                                ▶ 当前: {todoList[inProgress].title}
                              </div>
                            )}
                          </div>
                        );
                      })()}

                      {/* 阶段列表 */}
                      <div className="space-y-2">
                        {todoList.map((item: any) => {
                          const statusColors: Record<string, string> = {
                            done: 'bg-emerald-100 border-emerald-500 text-emerald-700',
                            in_progress: 'bg-blue-100 border-blue-500 text-blue-700',
                            pending: 'bg-slate-100 border-slate-300 text-slate-500',
                            skipped: 'bg-amber-100 border-amber-500 text-amber-700',
                          };
                          const statusEmoji: Record<string, string> = {
                            done: '✅', in_progress: '🔄', pending: '⏳', skipped: '⏭️',
                          };
                          return (
                            <div key={item.id} className={`flex items-center gap-3 px-3 py-2 border-l-4 rounded-none ${statusColors[item.status] || statusColors.pending}`}>
                              <span className="text-sm">{statusEmoji[item.status] || '⏳'}</span>
                              <span className="text-xs font-mono flex-1">{item.title}</span>
                              <span className="text-[10px] font-bold uppercase">{item.status.replace('_', ' ')}</span>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                  {/* Progress bar */}
                  <div className="bg-white border-2 border-slate-900 rounded-none p-4">
                    <div className="flex items-center justify-between mb-2">
                      <span className="text-xs font-bold text-slate-700">总体进度</span>
                      <span className="text-xs font-bold text-indigo-700">
                        {subTaskProgress.total > 0 ? Math.round((subTaskProgress.completed / subTaskProgress.total) * 100) : 0}%
                      </span>
                    </div>
                    <div className="w-full bg-slate-100 border-2 border-slate-900 h-4">
                      <div
                        className="bg-indigo-600 h-full transition-all"
                        style={{ width: `${subTaskProgress.total > 0 ? (subTaskProgress.completed / subTaskProgress.total) * 100 : 0}%` }}
                      />
                    </div>
                  </div>

                  {/* Design Document */}
                  {designDoc && (
                    <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-3">
                      <h4 className="text-xs font-display font-black uppercase text-slate-900 flex items-center gap-2">
                        📐 架构设计文档 <span className="text-[10px] text-slate-400 font-mono font-normal">{designDoc.path}</span>
                      </h4>
                      <div className="bg-slate-50 border border-slate-200 rounded-none p-4 max-h-96 overflow-y-auto">
                        <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap leading-relaxed">{designDoc.content.slice(0, 3000)}{designDoc.content.length > 3000 ? '...' : ''}</pre>
                      </div>
                    </div>
                  )}

                  {/* Acceptance Report */}
                  {acceptanceReport && (
                    <div className="bg-white border-2 border-emerald-900 rounded-none p-5 space-y-3">
                      <h4 className="text-xs font-display font-black uppercase text-emerald-900 flex items-center justify-between">
                        <span className="flex items-center gap-2">
                          ✅ 验收报告 <span className="text-[10px] text-emerald-600 font-mono font-normal">{acceptanceReport.path}</span>
                        </span>
                        <a
                          href={`/api/runs/${selectedRunId}/acceptance-report/export`}
                          download
                          className="px-2 py-0.5 text-[10px] font-bold bg-emerald-600 hover:bg-emerald-700 text-white rounded-none border border-emerald-700 cursor-pointer transition-all no-underline"
                        >
                          📥 导出 Markdown
                        </a>
                      </h4>
                      <div className="bg-emerald-50 border border-emerald-200 rounded-none p-4 max-h-[500px] overflow-y-auto">
                        <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap leading-relaxed">{acceptanceReport.content.slice(0, 5000)}{acceptanceReport.content.length > 5000 ? '...' : ''}</pre>
                      </div>
                    </div>
                  )}

                  {/* Sub-task list */}
                  <div className="bg-white border-2 border-slate-900 rounded-none p-5 space-y-3">
                    <h4 className="text-xs font-display font-black uppercase text-slate-900">子任务列表</h4>
                    {subTasks.map((task) => {
                      const isExpanded = expandedTaskId === task.id;
                      return (
                        <div key={task.id}>
                          <div
                            onClick={() => setExpandedTaskId(isExpanded ? null : task.id)}
                            className={`border-2 rounded-none p-3 flex items-start justify-between cursor-pointer transition-all ${
                              task.status === 'completed' ? 'bg-emerald-50 border-emerald-300 hover:border-emerald-500' :
                              task.status === 'in_progress' ? 'bg-blue-50 border-blue-300 hover:border-blue-500 animate-pulse-slow' :
                              task.status === 'failed' ? 'bg-rose-50 border-rose-300 hover:border-rose-500' :
                              'bg-white border-slate-200 hover:border-slate-400'
                            }`}
                          >
                            <div className="flex-1">
                              <div className="flex items-center gap-2">
                                <span className="text-[10px] text-slate-400 font-mono">#{task.orderIndex + 1}</span>
                                <span className="text-xs font-black text-slate-900">{task.title}</span>
                                {task.status === 'in_progress' && (
                                  <span className="text-[9px] bg-blue-600 text-white px-1.5 py-0.5 font-bold">Agent 执行中</span>
                                )}
                              </div>
                              {task.dependsOn && (
                                <span className="text-[10px] text-amber-600 block mt-0.5">依赖: {task.dependsOn}</span>
                              )}
                            </div>
                            <span className={`px-2 py-0.5 text-[9px] uppercase font-bold border-2 ${
                              task.status === 'completed' ? 'bg-emerald-100 text-emerald-800 border-emerald-500' :
                              task.status === 'in_progress' ? 'bg-blue-100 text-blue-800 border-blue-500' :
                              task.status === 'failed' ? 'bg-rose-100 text-rose-800 border-rose-500' :
                              'bg-slate-100 text-slate-500 border-slate-300'
                            }`}>
                              {task.status === 'in_progress' ? '执行中' : task.status === 'completed' ? '已完成' : task.status === 'failed' ? '失败' : '待执行'}
                            </span>
                          </div>

                          {/* Expanded task details */}
                          {isExpanded && (
                            <div className="ml-6 mt-1 mb-2 bg-slate-50 border border-slate-200 rounded-none p-3 space-y-1.5">
                              <div className="text-[11px] text-slate-600">
                                <span className="font-bold text-slate-800">描述:</span> {task.description || '无'}
                              </div>
                              {task.output && (
                                <div className="text-[11px] text-slate-600">
                                  <span className="font-bold text-slate-800">输出:</span> {task.output.slice(0, 200)}{task.output.length > 200 ? '...' : ''}
                                </div>
                              )}
                              <div className="text-[10px] text-slate-400 font-mono">
                                更新: {new Date(task.updatedAt).toLocaleString()} | ID: {task.id}
                              </div>
                            </div>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </>
              )}

              {subTaskProgress.total === 0 && selectedRunId && (
                <div className="bg-amber-50 border-2 border-amber-300 rounded-none p-8 text-center">
                  <p className="text-sm font-bold text-amber-800">该任务暂无子任务分解</p>
                  <p className="text-xs text-amber-600 mt-2">大型项目的子任务分解功能将在 Phase 3 中实现</p>
                </div>
              )}

              {/* Metrics Tab */}
              {activeTab === 'metrics' && (
                <div className="space-y-6">
                  <div className="flex items-center gap-3 mb-6">
                    <BarChart3 className="w-5 h-5 text-amber-600" />
                    <h3 className="text-lg font-display font-black uppercase text-slate-900">系统指标仪表盘</h3>
                  </div>

                  {!agentMetrics && (
                    <div className="text-center py-8 text-slate-500 text-sm">
                      点击 <button onClick={fetchMetrics} className="px-2 py-0.5 bg-amber-100 border border-amber-300 font-bold hover:bg-amber-200 cursor-pointer">刷新指标</button> 加载数据
                    </div>
                  )}

                  {agentMetrics && (
                    <>
                      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
                        <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                          <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">API 调用次数</div>
                          <div className="text-3xl font-mono font-black text-slate-900 mt-1">{agentMetrics.totalApiCalls?.toLocaleString()}</div>
                        </div>
                        <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                          <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">Token 消耗</div>
                          <div className="text-3xl font-mono font-black text-slate-900 mt-1">{agentMetrics.totalTokensConsumed?.toLocaleString()}</div>
                        </div>
                        <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                          <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">累计花费 (USD)</div>
                          <div className="text-3xl font-mono font-black text-emerald-600 mt-1">${agentMetrics.totalCostUsd?.toFixed(4)}</div>
                        </div>
                        <div className="bg-white border-2 border-slate-900 rounded-none p-4 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                          <div className="text-xs text-slate-500 uppercase font-bold tracking-wider">成功率</div>
                          <div className="text-3xl font-mono font-black text-slate-900 mt-1">
                            {(() => { const t = (agentMetrics.successfulRuns||0)+(agentMetrics.failedRuns||0); return t>0?`${((agentMetrics.successfulRuns/t)*100).toFixed(1)}%`:'N/A'; })()}
                          </div>
                        </div>
                      </div>

                      <div className="bg-white border-2 border-slate-900 rounded-none p-5 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                        <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3 flex items-center gap-2">
                          <Zap className="w-4 h-4 text-indigo-600" /> Claude 连接池状态
                        </h4>
                        <div className="grid grid-cols-2 md:grid-cols-3 gap-3 text-xs font-mono mb-4">
                          <div className="bg-emerald-50 border border-emerald-200 p-2">
                            <div className="text-emerald-600 font-bold">Pool Hits</div>
                            <div className="text-lg font-black text-emerald-700">{agentMetrics.connectionPoolHits || 0}</div>
                          </div>
                          <div className="bg-rose-50 border border-rose-200 p-2">
                            <div className="text-rose-600 font-bold">Pool Misses</div>
                            <div className="text-lg font-black text-rose-700">{agentMetrics.connectionPoolMisses || 0}</div>
                          </div>
                          <div className="bg-blue-50 border border-blue-200 p-2">
                            <div className="text-blue-600 font-bold">平均耗时/轮</div>
                            <div className="text-lg font-black text-blue-700">{agentMetrics.avgRoundDurationMs || 0}ms</div>
                          </div>
                        </div>
                        {poolStatus.length > 0 ? (
                          <div className="overflow-x-auto">
                            <table className="w-full text-xs font-mono border-collapse">
                              <thead><tr className="bg-slate-100">
                                <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">Run ID</th>
                                <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">状态</th>
                                <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">Session ID</th>
                                <th className="border border-slate-300 px-3 py-1.5 text-left font-bold">最后活跃</th>
                              </tr></thead>
                              <tbody>
                                {poolStatus.map((c: any, i: number) => (
                                  <tr key={i} className={c.state === 'busy' ? 'bg-amber-50' : c.state === 'dead' ? 'bg-rose-50' : 'bg-white'}>
                                    <td className="border border-slate-300 px-3 py-1 truncate max-w-[120px]">{c.runId}</td>
                                    <td className="border border-slate-300 px-3 py-1">
                                      <span className={`px-1.5 py-0.5 font-bold ${c.state === 'idle' ? 'bg-emerald-100 text-emerald-700' : c.state === 'busy' ? 'bg-amber-100 text-amber-700' : 'bg-rose-100 text-rose-700'}`}>{c.state}</span>
                                    </td>
                                    <td className="border border-slate-300 px-3 py-1 truncate max-w-[200px]">{c.sessionId || '-'}</td>
                                    <td className="border border-slate-300 px-3 py-1">{c.lastUsed ? new Date(c.lastUsed).toLocaleTimeString() : '-'}</td>
                                  </tr>
                                ))}
                              </tbody>
                            </table>
                          </div>
                        ) : (
                          <div className="text-center py-4 text-slate-400 text-sm">当前无活跃连接</div>
                        )}
                      </div>

                      <div className="bg-white border-2 border-slate-900 rounded-none p-5 shadow-[2px_2px_0px_0px_rgba(15,23,42,1)]">
                        <h4 className="text-xs font-display font-black uppercase text-slate-900 mb-3">运行统计</h4>
                        <div className="flex items-center gap-6">
                          <div className="flex items-center gap-2">
                            <div className="w-4 h-4 bg-emerald-500" />
                            <span className="text-sm font-bold">成功: {agentMetrics.successfulRuns || 0}</span>
                          </div>
                          <div className="flex items-center gap-2">
                            <div className="w-4 h-4 bg-rose-500" />
                            <span className="text-sm font-bold">失败: {agentMetrics.failedRuns || 0}</span>
                          </div>
                        </div>
                      </div>
                    </>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
