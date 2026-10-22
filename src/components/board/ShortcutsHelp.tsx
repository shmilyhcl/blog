import React from 'react';
import { X, Command } from 'lucide-react';

interface ShortcutGroup {
  group: string;
  items: Array<{ keys: string[]; desc: string }>;
}

const SHORTCUT_GROUPS: ShortcutGroup[] = [
  {
    group: '基础与视图',
    items: [
      { keys: ['n'], desc: '新建卡片 (聚焦输入)' },
      { keys: ['/'], desc: '聚焦搜索框' },
      { keys: ['v'], desc: '切换 分栏 ⇄ 画布视图' },
      { keys: ['z'], desc: '切换 沉浸全屏工作模式' },
      { keys: ['Esc'], desc: '关闭弹窗 / 详情' },
      { keys: ['?'], desc: '显示快捷键速查' },
    ],
  },
  {
    group: '工程与开发',
    items: [
      { keys: ['g'], desc: '代码仓库与 Git 变动' },
      { keys: ['d'], desc: '本地服务 Dev Server 控制台' },
      { keys: ['p'], desc: '网页实时预览 (Webview)' },
      { keys: ['r'], desc: '发版审批与飞书流程' },
      { keys: ['e'], desc: '数据源 / 外部连接器' },
      { keys: ['h'], desc: '全网 TOP 热点与灵感发现' },
    ],
  },
  {
    group: '敏捷迭代',
    items: [
      { keys: ['s'], desc: '显示 / 隐藏 Sprint 侧栏' },
      { keys: ['t'], desc: '显示 / 隐藏 敏捷时间线' },
    ],
  },
];

export default function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[90] bg-black/40 flex items-center justify-center p-4 backdrop-blur-xs animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-md p-6 border border-slate-200"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-100">
          <div className="flex items-center gap-2">
            <div className="p-1.5 bg-indigo-50 text-indigo-600 rounded-lg">
              <Command className="w-4 h-4" />
            </div>
            <h3 className="text-base font-bold text-slate-900">快捷键速查</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-slate-400 hover:text-slate-700 rounded-lg hover:bg-slate-100 transition-colors cursor-pointer"
            title="关闭 (Esc)"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="space-y-4 max-h-[70vh] overflow-y-auto pr-1">
          {SHORTCUT_GROUPS.map(grp => (
            <div key={grp.group} className="space-y-2">
              <h4 className="text-[11px] font-bold text-slate-400 uppercase tracking-wider">
                {grp.group}
              </h4>
              <ul className="flex flex-col gap-1.5">
                {grp.items.map(s => (
                  <li
                    key={s.keys.join('+')}
                    className="flex items-center justify-between text-xs py-1 px-1.5 rounded-lg hover:bg-slate-50 transition-colors"
                  >
                    <span className="text-slate-600 font-medium">{s.desc}</span>
                    <span className="flex gap-1">
                      {s.keys.map(k => (
                        <kbd
                          key={k}
                          className="min-w-[24px] text-center px-1.5 py-0.5 text-xs font-mono font-semibold bg-slate-100 border border-slate-300 rounded shadow-xs text-slate-700"
                        >
                          {k}
                        </kbd>
                      ))}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>

        <div className="mt-4 pt-3 border-t border-slate-100 text-center">
          <p className="text-[11px] text-slate-400">
            提示：在输入框内输入时快捷键自动静默；左侧菜单栏悬浮也可查看对应键位。
          </p>
        </div>
      </div>
    </div>
  );
}
