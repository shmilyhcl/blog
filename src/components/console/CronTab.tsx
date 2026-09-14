import React, { useState, useEffect } from 'react';
import { ToggleLeft, ToggleRight, Trash2, Calendar, PlusCircle } from 'lucide-react';
import { CronSchedule } from '../../types';

interface CronTabProps {
  schedules: CronSchedule[];
  onDataChanged: () => void;
  onRefreshStatus: () => void;
}

export default function CronTab({ schedules, onDataChanged, onRefreshStatus }: CronTabProps) {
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

  const handleToggleSchedule = async (id: string) => {
    try {
      const res = await fetch(`/api/cron/schedules/${id}/toggle`, { method: 'POST' });
      if (res.ok) {
        onDataChanged();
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
        onDataChanged();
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
        onDataChanged();
        onRefreshStatus();
      }
    } catch (e) {
      console.error(e);
    }
  };

  return (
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
  );
}
