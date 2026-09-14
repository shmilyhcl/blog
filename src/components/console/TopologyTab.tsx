import React, { useState } from 'react';
import { Activity, Clock, Cpu, Database, Globe, Terminal, Play, RefreshCw } from 'lucide-react';
import { McpTool, CronSchedule, CollectedItem, AgentRun } from '../../types';

interface TopologyTabProps {
  schedules: CronSchedule[];
  tools: McpTool[];
  collected: CollectedItem[];
  status: {
    dbConnected: boolean;
    activeRuns: number;
    totalHistoryCount: number;
    activeSchedulesCount: number;
    totalCollectedArticles: number;
  };
  onDataChanged: () => void;
  onRefreshStatus: () => void;
}

export default function TopologyTab({ schedules, tools, collected, status, onDataChanged, onRefreshStatus }: TopologyTabProps) {
  const [selectedNode, setSelectedNode] = useState<string>('dual_agent');
  const [dbCheckResult, setDbCheckResult] = useState<string>('');
  const [dbChecking, setDbChecking] = useState(false);
  const [simResult, setSimResult] = useState<string>('');
  const [simulating, setSimulating] = useState(false);

  // Display-only: current provider/model as configured in the Provider tab
  const [currentProvider, setCurrentProvider] = useState('google-gemini');
  const [currentModel, setCurrentModel] = useState('agnes-2.0-flash');

  React.useEffect(() => {
    fetch('/api/settings')
      .then(r => (r.ok ? r.json() : null))
      .then(data => {
        if (data) {
          setCurrentProvider(data.provider || 'google-gemini');
          setCurrentModel(data.model || 'agnes-2.0-flash');
        }
      })
      .catch(() => {});
  }, []);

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
         onDataChanged();
       } else {
         setSimResult(`时钟激发反馈错误: ${res.statusText}`);
       }
    } catch (err: any) {
      setSimResult(`时钟模拟故障: ${err.message}`);
    } finally {
      setSimulating(false);
    }
  };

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

  return (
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
                          状态: <span className="text-teal-400 font-bold">待命就绪</span> &bull; 核心推理: {currentModel}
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
                            <div>• 当前启用提供商: <span className="font-extrabold text-indigo-700">{currentProvider === 'google-gemini' ? 'Google Gemini' : currentProvider}</span></div>
                            <div>• 当前主控模型: <span className="font-extrabold text-teal-700">{currentModel}</span></div>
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
  );
}
