import React, { useState } from 'react';
import { Folder, ArrowUp, X, Check, Loader2 } from 'lucide-react';

/**
 * Working-directory picker.
 *
 * A single text input + folder-pick button. Clicking the button opens a modal
 * that browses the local filesystem via the server's /api/fs/dirs endpoint,
 * lets the user navigate into subdirectories or go up, and confirms the
 * current path. The selected absolute path is written back via `onChange`.
 *
 * The component owns the modal/browse state internally; callers only deal
 * with `value` (the path string) and `onChange`.
 *
 * `accent` switches the accent color so the same widget visually matches the
 * surrounding panel — `indigo` for the developer-agent panel, `amber` for the
 * data-scraper panel.
 */
interface Props {
  value: string;
  onChange: (path: string) => void;
  accent?: 'indigo' | 'amber';
  placeholder?: string;
  /** Inline label shown above the input. Hidden when undefined. */
  label?: string;
}

type DirListing = { current: string; parent: string; dirs: { name: string }[] };

const safeJson = async (res: Response) => {
  if (!res.ok) return null;
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return null;
  try { return await res.json(); } catch { return null; }
};

export default function WorkingDirInput({ value, onChange, accent = 'indigo', placeholder = '绝对路径，如 /Users/me/project', label = '工作目录' }: Props) {
  const [showModal, setShowModal] = useState(false);
  const [browsePath, setBrowsePath] = useState('');
  const [browseParent, setBrowseParent] = useState('');
  const [browseDirs, setBrowseDirs] = useState<{ name: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const focusRing = accent === 'amber' ? 'focus:ring-amber-500/20 focus:border-amber-400' : 'focus:ring-indigo-500/20 focus:border-indigo-400';
  const hoverBorder = accent === 'amber' ? 'hover:text-amber-600 hover:border-amber-300 hover:bg-amber-50/50' : 'hover:text-indigo-600 hover:border-indigo-300 hover:bg-indigo-50/50';
  const accentText = accent === 'amber' ? 'text-amber-500' : 'text-indigo-500';
  const accentButton = accent === 'amber' ? 'bg-amber-600 hover:bg-amber-700' : 'bg-indigo-600 hover:bg-indigo-700';
  const accentHoverItem = accent === 'amber' ? 'hover:bg-amber-50/60 hover:text-amber-700' : 'hover:bg-indigo-50/60 hover:text-indigo-700';
  const accentUpButton = accent === 'amber' ? 'hover:text-amber-600 hover:border-amber-200' : 'hover:text-indigo-600 hover:border-indigo-200';

  const loadDirListing = async (dir?: string) => {
    setLoading(true);
    setError('');
    try {
      const url = dir ? `/api/fs/dirs?dir=${encodeURIComponent(dir)}` : '/api/fs/dirs';
      const res = await fetch(url);
      const data = await safeJson(res) as DirListing | null;
      if (data) {
        setBrowsePath(data.current);
        setBrowseParent(data.parent);
        setBrowseDirs(data.dirs || []);
      } else {
        setError('无法读取该目录');
      }
    } catch (e: any) {
      setError(e?.message || '读取目录失败');
    } finally {
      setLoading(false);
    }
  };

  const openBrowser = () => {
    // If value is already an absolute path, start browsing there; otherwise home dir.
    const start = value && value.startsWith('/') ? value : undefined;
    setShowModal(true);
    loadDirListing(start);
  };

  const confirm = () => {
    if (browsePath) onChange(browsePath);
    setShowModal(false);
  };

  return (
    <div className="space-y-1">
      {label && (
        <label className="text-[11px] text-slate-500 font-medium flex justify-between">
          <span>{label}</span>
          <span className={`font-mono ${accentText} text-[10px] truncate max-w-[180px]`} title={value}>{value}</span>
        </label>
      )}
      <div className="flex gap-1.5">
        <input
          type="text"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          className={`flex-1 min-w-0 bg-slate-50 border border-slate-200 text-xs text-slate-700 px-2.5 py-1.5 rounded-lg font-mono focus:ring-2 ${focusRing} focus:outline-none transition-all`}
        />
        <button
          type="button"
          onClick={openBrowser}
          title="选择本地文件夹"
          className={`flex-shrink-0 flex items-center justify-center bg-slate-50 border border-slate-200 text-slate-500 ${hoverBorder} px-2.5 rounded-lg transition-all cursor-pointer`}
        >
          <Folder className="w-3.5 h-3.5" />
        </button>
      </div>

      {showModal && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/40 backdrop-blur-sm p-4"
          onClick={() => setShowModal(false)}
        >
          <div
            className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg max-h-[70vh] flex flex-col overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-4 py-3 border-b border-slate-100">
              <div className="flex items-center gap-2 text-slate-700">
                <Folder className={`w-4 h-4 ${accentText}`} />
                <h3 className="text-sm font-semibold">选择工作目录</h3>
              </div>
              <button
                onClick={() => setShowModal(false)}
                className="p-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-all cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="px-4 py-2.5 border-b border-slate-100 bg-slate-50/60">
              <div className="flex items-center gap-2">
                <button
                  onClick={() => browseParent && browseParent !== browsePath && loadDirListing(browseParent)}
                  disabled={!browseParent || browseParent === browsePath}
                  className={`flex items-center gap-1 text-[11px] font-medium px-2 py-1 rounded-md border border-slate-200 bg-white text-slate-600 ${accentUpButton} disabled:opacity-30 disabled:cursor-not-allowed transition-all cursor-pointer`}
                >
                  <ArrowUp className="w-3 h-3" />
                  上级
                </button>
                <span className="font-mono text-[11px] text-slate-600 truncate" title={browsePath}>{browsePath}</span>
              </div>
            </div>

            <div className="flex-1 overflow-y-auto custom-scrollbar p-2">
              {loading ? (
                <div className="flex items-center justify-center py-8 text-[11px] text-slate-400">
                  <Loader2 className="w-4 h-4 animate-spin mr-2" />
                  读取中...
                </div>
              ) : error ? (
                <div className="text-center py-8 text-[11px] text-rose-500">{error}</div>
              ) : browseDirs.length === 0 ? (
                <div className="text-center py-8 text-[11px] text-slate-400 font-mono">无子目录</div>
              ) : (
                browseDirs.map((d) => (
                  <button
                    key={d.name}
                    onClick={() => loadDirListing(browsePath + '/' + d.name)}
                    className={`w-full flex items-center gap-2 px-2.5 py-2 rounded-lg text-left text-[12px] text-slate-700 ${accentHoverItem} transition-all cursor-pointer`}
                  >
                    <Folder className="w-3.5 h-3.5 text-amber-400 flex-shrink-0" />
                    <span className="font-mono truncate">{d.name}</span>
                  </button>
                ))
              )}
            </div>

            <div className="flex items-center justify-between gap-2 px-4 py-3 border-t border-slate-100 bg-slate-50/60">
              <span className="font-mono text-[11px] text-slate-500 truncate" title={browsePath}>
                当前: {browsePath}
              </span>
              <button
                onClick={confirm}
                className={`flex items-center gap-1.5 ${accentButton} text-white text-xs font-medium px-3.5 py-1.5 rounded-lg transition-all cursor-pointer`}
              >
                <Check className="w-3.5 h-3.5" />
                选择此目录
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
