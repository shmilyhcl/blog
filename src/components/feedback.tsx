/**
 * Global feedback layer — toasts and promise-based confirm dialogs.
 * Usable from anywhere without context plumbing:
 *   showToast('已删除', 'success');
 *   if (await confirmDialog({ title: '删除？', danger: true })) { ... }
 * Mount <ToastHost /> and <ConfirmHost /> once in App.
 */
import { useEffect, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

// ─── Toasts ──────────────────────────────────────────────────────────────────

export type ToastType = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  type: ToastType;
  message: string;
  durationMs: number;
}

const TOAST_EVENT = 'app-toast';
let toastSeq = 0;

export function showToast(message: string, type: ToastType = 'info', durationMs = 4000): void {
  window.dispatchEvent(new CustomEvent(TOAST_EVENT, {
    detail: { id: ++toastSeq, message, type, durationMs } satisfies ToastItem,
  }));
}

export function ToastHost() {
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  useEffect(() => {
    const onToast = (e: Event) => {
      const item = (e as CustomEvent).detail as ToastItem;
      setToasts(t => [...t.slice(-4), item]);
      window.setTimeout(() => {
        setToasts(t => t.filter(x => x.id !== item.id));
      }, item.durationMs);
    };
    window.addEventListener(TOAST_EVENT, onToast);
    return () => window.removeEventListener(TOAST_EVENT, onToast);
  }, []);

  const dismiss = (id: number) => setToasts(t => t.filter(x => x.id !== id));

  const icons = { success: CheckCircle2, error: XCircle, info: Info };
  const styles = {
    success: 'border-emerald-300 bg-emerald-50 text-emerald-900',
    error: 'border-rose-300 bg-rose-50 text-rose-900',
    info: 'border-slate-300 bg-white text-slate-900',
  };

  return (
    <div className="fixed top-16 right-4 z-[100] flex flex-col gap-2 w-80 max-w-[90vw]">
      <AnimatePresence>
        {toasts.map(t => {
          const Icon = icons[t.type];
          return (
            <motion.div
              key={t.id}
              initial={{ opacity: 0, x: 40 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: 40 }}
              transition={{ duration: 0.18 }}
              className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 shadow-lg ${styles[t.type]}`}
            >
              <Icon className="w-4 h-4 mt-0.5 flex-shrink-0" />
              <div className="text-xs leading-relaxed break-words whitespace-pre-wrap flex-1">{t.message}</div>
              <button onClick={() => dismiss(t.id)} className="opacity-50 hover:opacity-100 cursor-pointer">
                <X className="w-3.5 h-3.5" />
              </button>
            </motion.div>
          );
        })}
      </AnimatePresence>
    </div>
  );
}

// ─── Promise-based confirm dialog ────────────────────────────────────────────

export interface ConfirmOptions {
  title: string;
  message?: string;
  confirmText?: string;
  cancelText?: string;
  danger?: boolean;
}

const CONFIRM_EVENT = 'app-confirm';

export function confirmDialog(options: ConfirmOptions): Promise<boolean> {
  return new Promise(resolve => {
    window.dispatchEvent(new CustomEvent(CONFIRM_EVENT, { detail: { options, resolve } }));
  });
}

export function ConfirmHost() {
  const [current, setCurrent] = useState<{ options: ConfirmOptions; resolve: (v: boolean) => void } | null>(null);

  useEffect(() => {
    const onConfirm = (e: Event) => {
      const { options, resolve } = (e as CustomEvent).detail;
      setCurrent({ options, resolve });
    };
    window.addEventListener(CONFIRM_EVENT, onConfirm);
    return () => window.removeEventListener(CONFIRM_EVENT, onConfirm);
  }, []);

  const close = (result: boolean) => {
    current?.resolve(result);
    setCurrent(null);
  };

  if (!current) return null;
  const { options } = current;

  return (
    <div
      className="fixed inset-0 z-[110] flex items-center justify-center bg-slate-900/40 backdrop-blur-sm"
      onClick={() => close(false)}
    >
      <motion.div
        initial={{ opacity: 0, scale: 0.95 }}
        animate={{ opacity: 1, scale: 1 }}
        transition={{ duration: 0.15 }}
        className="bg-white rounded-2xl border border-slate-200 shadow-2xl max-w-sm w-[90vw] p-5"
        onClick={e => e.stopPropagation()}
      >
        <div className="flex items-start gap-3">
          {options.danger && (
            <div className="w-9 h-9 rounded-full bg-rose-100 flex items-center justify-center flex-shrink-0">
              <AlertTriangle className="w-4 h-4 text-rose-600" />
            </div>
          )}
          <div className="flex-1">
            <h3 className="text-sm font-bold text-slate-900">{options.title}</h3>
            {options.message && (
              <p className="mt-1.5 text-xs text-slate-500 leading-relaxed whitespace-pre-wrap">{options.message}</p>
            )}
          </div>
        </div>
        <div className="mt-4 flex justify-end gap-2">
          <button
            onClick={() => close(false)}
            className="px-3.5 py-1.5 text-xs font-medium rounded-lg border border-slate-200 text-slate-600 hover:bg-slate-50 cursor-pointer"
          >
            {options.cancelText || '取消'}
          </button>
          <button
            onClick={() => close(true)}
            className={`px-3.5 py-1.5 text-xs font-bold rounded-lg text-white cursor-pointer ${
              options.danger ? 'bg-rose-600 hover:bg-rose-700' : 'bg-slate-900 hover:bg-slate-700'
            }`}
          >
            {options.confirmText || '确定'}
          </button>
        </div>
      </motion.div>
    </div>
  );
}
