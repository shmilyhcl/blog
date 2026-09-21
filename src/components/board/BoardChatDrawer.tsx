import { useState, useRef, useEffect, useMemo } from 'react';
import { MessageSquare, X, Send, Trash2, Loader2, ChevronDown, ChevronUp, Plus } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useBoardChat, type ChatMessage } from './hooks/useBoardChat';

interface Props {
  boardId: string | null;
}

export default function BoardChatDrawer({ boardId }: Props) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const { messages, sessionId, isRunning, send, clear, newSession } = useBoardChat(boardId);

  // Auto-scroll to bottom on new messages
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages]);

  // Auto-resize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 160) + 'px';
    }
  }, [draft]);

  const handleSend = () => {
    if (!draft.trim() || isRunning) return;
    send(draft);
    setDraft('');
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const toggleLogs = (id: string) => {
    setExpandedLogs(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const pendingCount = useMemo(() =>
    messages.filter(m => m.status === 'running' || m.status === 'sending').length,
  [messages]);

  if (!boardId) return null;

  return (
    <>
      {/* Floating toggle button */}
      {!open && (
        <button
          onClick={() => setOpen(true)}
          className="fixed bottom-6 right-6 z-40 bg-indigo-600 hover:bg-indigo-700 text-white rounded-full shadow-lg px-4 py-3 flex items-center gap-2 transition-all hover:scale-105"
          title="开发助手"
        >
          <MessageSquare className="w-5 h-5" />
          <span className="text-sm font-medium">开发助手</span>
          {pendingCount > 0 && (
            <span className="bg-white text-indigo-600 text-[10px] font-bold rounded-full px-1.5 py-0.5 min-w-[18px] text-center">
              {pendingCount}
            </span>
          )}
        </button>
      )}

      {/* Drawer */}
      {open && (
        <div className="fixed bottom-0 right-0 z-40 w-[420px] h-[640px] max-h-[90vh] bg-white border-l border-t border-slate-200 rounded-tl-xl shadow-2xl flex flex-col">
          {/* Header */}
          <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-200 bg-gradient-to-r from-indigo-600 to-indigo-500 text-white rounded-tl-xl">
            <div className="flex items-center gap-2">
              <MessageSquare className="w-4 h-4" />
              <h3 className="text-sm font-semibold">开发助手</h3>
              {isRunning ? (
                <span className="flex items-center gap-1 text-[10px] bg-white/20 px-1.5 py-0.5 rounded">
                  <Loader2 className="w-3 h-3 animate-spin" /> 运行中
                </span>
              ) : sessionId ? (
                <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded" title={`sessionId: ${sessionId.slice(0, 12)}…`}>
                  连续会话
                </span>
              ) : (
                <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded">
                  新会话
                </span>
              )}
            </div>
            <div className="flex items-center gap-1">
              <button
                onClick={() => { if (!isRunning) newSession(); }}
                disabled={isRunning}
                className="p-1 hover:bg-white/20 rounded disabled:opacity-40"
                title="开启新会话（保留历史，但 Claude 下次回复不带之前上下文）"
              >
                <Plus className="w-3.5 h-3.5" />
              </button>
              {messages.length > 0 && (
                <button
                  onClick={() => { if (confirm('清空对话历史？')) clear(); }}
                  className="p-1 hover:bg-white/20 rounded"
                  title="清空历史"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              <button
                onClick={() => setOpen(false)}
                className="p-1 hover:bg-white/20 rounded"
                title="折叠"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          {/* Messages */}
          <div ref={scrollRef} className="flex-1 overflow-y-auto px-3 py-3 space-y-3 bg-slate-50">
            {messages.length === 0 ? (
              <div className="h-full flex flex-col items-center justify-center text-slate-400 text-xs text-center px-6 gap-3">
                <MessageSquare className="w-10 h-10 text-slate-300" />
                <div>
                  <p className="font-medium text-slate-600">连续对话开发助手</p>
                  <p className="mt-1">发送消息驱动 Claude 开发助手；同一会话内助手会记住之前的上下文。</p>
                  <p className="mt-2 text-slate-500">点右上角 <span className="inline-flex items-center gap-0.5 bg-slate-200 text-slate-700 rounded px-1"><Plus className="w-3 h-3" /> +</span> 可开启新会话（清空上下文，历史保留）。</p>
                </div>
              </div>
            ) : (
              messages.map(m => {
                if (m.role === 'divider') {
                  return (
                    <div key={m.id} className="flex items-center gap-2 py-1">
                      <div className="flex-1 border-t border-dashed border-slate-300" />
                      <span className="text-[10px] text-slate-400 px-1 whitespace-nowrap">
                        {m.content}
                      </span>
                      <div className="flex-1 border-t border-dashed border-slate-300" />
                    </div>
                  );
                }
                return (
                  <MessageBubble
                    key={m.id}
                    message={m}
                    expanded={!!expandedLogs[m.id]}
                    onToggleLogs={() => toggleLogs(m.id)}
                  />
                );
              })
            )}
          </div>

          {/* Input */}
          <div className="border-t border-slate-200 p-3 bg-white">
            <div className="flex gap-2 items-end">
              <textarea
                ref={textareaRef}
                value={draft}
                onChange={e => setDraft(e.target.value)}
                onKeyDown={handleKeyDown}
                placeholder={isRunning ? '助手正在响应…' : '输入开发任务，Enter 发送 / Shift+Enter 换行'}
                disabled={isRunning}
                rows={1}
                className="flex-1 text-sm border border-slate-300 rounded-lg px-3 py-2 resize-none focus:outline-none focus:border-indigo-400 disabled:bg-slate-50 disabled:text-slate-400"
              />
              <button
                onClick={handleSend}
                disabled={!draft.trim() || isRunning}
                className="bg-indigo-600 hover:bg-indigo-700 disabled:bg-slate-300 text-white p-2 rounded-lg transition-colors flex-shrink-0"
                title="发送"
              >
                <Send className="w-4 h-4" />
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

function MessageBubble({ message, expanded, onToggleLogs }: {
  message: ChatMessage;
  expanded: boolean;
  onToggleLogs: () => void;
}) {
  const isUser = message.role === 'user';
  return (
    <div className={`flex ${isUser ? 'justify-end' : 'justify-start'}`}>
      <div className={`max-w-[85%] ${isUser ? 'order-2' : ''}`}>
        <div className={`rounded-lg px-3 py-2 text-sm ${
          isUser
            ? 'bg-indigo-600 text-white'
            : 'bg-white border border-slate-200 text-slate-800'
        }`}>
          {isUser ? (
            <div className="whitespace-pre-wrap break-words">{message.content}</div>
          ) : (
            <AssistantBody message={message} />
          )}
        </div>
        {!isUser && message.status === 'running' && (
          <div className="text-[10px] text-slate-400 mt-1 flex items-center gap-1 px-1">
            <Loader2 className="w-3 h-3 animate-spin" /> 思考中…
          </div>
        )}
        {!isUser && message.logs.length > 0 && (message.status === 'completed' || message.status === 'failed') && (
          <button
            onClick={onToggleLogs}
            className="text-[10px] text-slate-500 hover:text-slate-700 mt-1 px-1 flex items-center gap-0.5"
          >
            {expanded ? <ChevronDown className="w-3 h-3" /> : <ChevronUp className="w-3 h-3" />}
            {expanded ? '收起' : '查看'}完整日志 ({message.logs.length})
          </button>
        )}
        {expanded && !isUser && (
          <div className="mt-1 max-h-60 overflow-auto bg-slate-900 text-slate-100 rounded p-2 font-mono text-[11px] leading-snug">
            {message.logs.map((l, i) => (
              <div key={i} className="flex gap-2">
                <span className="text-slate-500 w-16 flex-shrink-0">{l.sender || '—'}</span>
                <span className="text-slate-200 whitespace-pre-wrap break-all flex-1">{l.message}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function AssistantBody({ message }: { message: ChatMessage }) {
  const content = message.content;
  if (message.status === 'sending') {
    return <div className="text-slate-400 italic">发送中…</div>;
  }
  if (message.status === 'running' && !content) {
    // Show live streaming content from logs
    const live = message.logs
      .filter(l => l.sender === 'claude' || l.sender === 'result')
      .map(l => l.message)
      .join('\n\n');
    if (!live) return <div className="text-slate-400 italic">思考中…</div>;
    return (
      <div className="prose prose-sm max-w-none text-slate-800">
        <ReactMarkdown remarkPlugins={[remarkGfm]}>{live}</ReactMarkdown>
      </div>
    );
  }
  if (!content) {
    if (message.status === 'failed') return <div className="text-rose-600">失败（无输出）</div>;
    return <div className="text-slate-400 italic">（无输出）</div>;
  }
  return (
    <div className="prose prose-sm max-w-none text-slate-800">
      <ReactMarkdown remarkPlugins={[remarkGfm]}>{content}</ReactMarkdown>
    </div>
  );
}
