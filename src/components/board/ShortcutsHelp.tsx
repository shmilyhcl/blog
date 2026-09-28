import { X } from 'lucide-react';

const SHORTCUTS: Array<{ keys: string[]; desc: string }> = [
  { keys: ['n'], desc: '新建卡片' },
  { keys: ['/'], desc: '聚焦搜索框' },
  { keys: ['s'], desc: '显示 / 隐藏 Sprint 侧栏' },
  { keys: ['t'], desc: '显示 / 隐藏时间线' },
  { keys: ['Esc'], desc: '关闭弹窗或本帮助' },
  { keys: ['?'], desc: '显示快捷键帮助' },
];

export default function ShortcutsHelp({ onClose }: { onClose: () => void }) {
  return (
    <div
      className="fixed inset-0 z-[90] bg-black/40 flex items-center justify-center p-4"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-xl shadow-2xl w-80 max-w-[90vw] p-5"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-slate-900">快捷键</h3>
          <button
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-100"
            title="关闭"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
        <ul className="flex flex-col gap-2">
          {SHORTCUTS.map(s => (
            <li key={s.keys.join('+')} className="flex items-center justify-between text-sm">
              <span className="text-slate-600">{s.desc}</span>
              <span className="flex gap-1">
                {s.keys.map(k => (
                  <kbd
                    key={k}
                    className="min-w-[24px] text-center px-1.5 py-0.5 text-xs font-mono bg-slate-100 border border-slate-300 rounded shadow-sm text-slate-700"
                  >
                    {k}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
