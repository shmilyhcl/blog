import { useState, useRef, useEffect, useMemo } from 'react';
import { ArrowUpRight } from 'lucide-react';
import { MessageSquare, X, Send, Trash2, Loader2, ChevronDown, ChevronUp, Plus, Bot, BookOpen, Save } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useBoardChat, type ChatMessage } from './hooks/useBoardChat';
import { confirmDialog, showToast } from '../feedback';

interface Props {
  boardId: string | null;
}

interface ModelMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  pending?: boolean;
}

export default function BoardChatDrawer({ boardId }: Props) {
  const [open, setOpen] = useState(false);
  const [converting, setConverting] = useState(false);
  const [draft, setDraft] = useState('');
  const [expandedLogs, setExpandedLogs] = useState<Record<string, boolean>>({});
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stickToBottomRef = useRef(true);
  const { messages, sessionId, isRunning, send, clear, newSession } = useBoardChat(boardId);

  // ⑦ 会话转卡片：把当前对话提炼成待办卡片（标题=最后一条用户消息，描述=对话摘要）
  const convertLastExchangeToCard = async () => {
    const conv = messages.filter(m => m.role !== 'divider' && m.status === 'completed' && m.content.trim());
    if (conv.length === 0) {
      showToast('当前会话还没有可转换的内容', 'info');
      return;
    }
    const lastUser = [...conv].reverse().find(m => m.role === 'user');
    if (!lastUser) {
      showToast('最后一条消息不是需求描述，无法转换', 'info');
      return;
    }
    const title = lastUser.content.trim().split('\n')[0].slice(0, 60) || '来自会话的任务';
    const digest = conv.slice(-6).map(m =>
      `**${m.role === 'user' ? '用户' : '助手'}**：${m.content.trim().slice(0, 400)}`
    ).join('\n\n');
    const ok = await confirmDialog({
      title: '转为任务卡片',
      message: `将创建卡片：\n标题：${title}\n\n描述将携带最近 ${Math.min(6, conv.length)} 条对话摘要（会经过就绪门评估，上下文不足会先要求澄清）。`,
      confirmText: '创建卡片',
    });
    if (!ok) return;
    setConverting(true);
    try {
      const r = await fetch(`/api/boards/${boardId}/cards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title,
          description: `（来自 AI 会话）\n\n${digest}`,
          tags: ['from-chat'],
        }),
      });
      const d = await r.json();
      if (!r.ok) throw new Error(d.error || '建卡失败');
      showToast(`✅ 卡片已创建——启动流水会经过就绪门评估后自动拆分派发`, 'success');
    } catch (e: any) {
      showToast(`建卡失败: ${e?.message || e}`, 'error');
    } finally {
      setConverting(false);
    }
  };
  // 'claude' → supervised CLI session; 'model' → stateless model-config chat
  const [mode, setMode] = useState<'claude' | 'model'>('claude');
  const [useKnowledge, setUseKnowledge] = useState(false);
  const [modelMessages, setModelMessages] = useState<ModelMessage[]>([]);
  const [modelBusy, setModelBusy] = useState(false);

  const busy = mode === 'claude' ? isRunning : modelBusy;

  // Only auto-scroll when the user is already near the bottom, so reading
  // history isn't interrupted by streaming updates
  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    stickToBottomRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
  };

  useEffect(() => {
    if (stickToBottomRef.current && scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [messages, modelMessages]);

  // Auto-resize textarea
  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
      textareaRef.current.style.height = Math.min(textareaRef.current.scrollHeight, 160) + 'px';
    }
  }, [draft]);

  const sendViaModel = async (text: string) => {
    const userMsg: ModelMessage = { id: `u-${Date.now()}`, role: 'user', content: text };
    const assistantMsg: ModelMessage = { id: `a-${Date.now()}`, role: 'assistant', content: '', pending: true };
    const history = [...modelMessages, userMsg];
    setModelMessages(history.concat(assistantMsg));
    setModelBusy(true);
    try {
      const r = await fetch('/api/assistant/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          messages: history.map(m => ({ role: m.role, content: m.content })),
          useKnowledge,
        }),
      });
      const d = await r.json();
      assistantMsg.content = r.ok ? d.reply : `调用失败：${d.error || r.status}`;
    } catch (e: any) {
      assistantMsg.content = `调用失败：${e?.message || e}`;
    } finally {
      assistantMsg.pending = false;
      setModelMessages(prev => prev.map(m => (m.id === assistantMsg.id ? assistantMsg : m)));
      setModelBusy(false);
    }
  };

  // Distill an assistant answer into a board card (title = first line).
  const saveModelMessageAsCard = async (m: ModelMessage) => {
    if (!boardId || !m.content) return;
    const firstLine = m.content.split('\n').find(l => l.trim()) || '新任务';
    const title = firstLine.replace(/^[#*\-\s]+/, '').slice(0, 60) || '新任务';
    try {
      const r = await fetch(`/api/boards/${boardId}/cards`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, description: m.content }),
      });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      showToast('已存为看板卡片', 'success');
    } catch (e: any) {
      showToast(`存为卡片失败：${e?.message || e}`, 'error');
    }
  };

  const handleSend = () => {
    if (!draft.trim() || busy) return;
    if (mode === 'claude') {
      send(draft);
    } else {
      sendViaModel(draft.trim());
    }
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

  const handleClear = async () => {
    if (isRunning) return;
    const ok = await confirmDialog({
      title: '清空对话历史？',
      message: '当前会话的消息记录将被移除。',
      danger: true,
      confirmText: '清空',
    });
    if (ok) clear();
  };

  const pendingCount = useMemo(() =>
    messages.filter(m => m.status === 'running' || m.status === 'sending').length,
  [messages]);

  // Rendered transcript depends on the active mode.
  const renderedModelMessages = modelMessages;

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
              <select
                value={mode}
                onChange={e => setMode(e.target.value as 'claude' | 'model')}
                className="text-xs font-semibold bg-transparent text-white outline-none cursor-pointer [&>option]:text-slate-800"
                title="选择会话模式"
              >
                <option value="claude">开发助手（Claude CLI 会话）</option>
                <option value="model">AI 会话（模型配置）</option>
              </select>
              {mode === 'claude' ? (
                isRunning ? (
                  <span className="flex items-center gap-1 text-[10px] bg-white/20 px-1.5 py-0.5 rounded">
                    <Loader2 className="w-3 h-3 animate-spin" /> 运行中
                  </span>
                ) : sessionId ? (
                  <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded" title={`sessionId: ${sessionId.slice(0, 12)}…`}>
                    连续会话
                  </span>
                ) : (
                  <span className="text-[10px] bg-white/20 px-1.5 py-0.5 rounded">新会话</span>
                )
              ) : (
                <button
                  onClick={() => setUseKnowledge(v => !v)}
                  className={`flex items-center gap-1 text-[10px] px-1.5 py-0.5 rounded ${useKnowledge ? 'bg-white text-indigo-600' : 'bg-white/20'}`}
                  title="开启后先检索外部知识库（MetaRag），把相关内容注入回答"
                >
                  <BookOpen className="w-3 h-3" /> 知识库{useKnowledge ? '开' : '关'}
                </button>
              )}
            </div>
            <div className="flex items-center gap-1">
              {mode === 'claude' && messages.length > 0 && (
                <button
                  onClick={() => void convertLastExchangeToCard()}
                  disabled={converting}
                  className="p-1 hover:bg-white/20 rounded disabled:opacity-40"
                  title="转任务卡片：把当前对话提炼成待办卡片（经就绪门评估后自动拆分派发）"
                >
                  <ArrowUpRight className="w-3.5 h-3.5" />
                </button>
              )}
              {mode === 'claude' && (
                <button
                  onClick={() => { if (!isRunning) newSession(); }}
                  disabled={isRunning}
                  className="p-1 hover:bg-white/20 rounded disabled:opacity-40"
                  title="开启新会话（保留历史，但 Claude 下次回复不带之前上下文）"
                >
                  <Plus className="w-3.5 h-3.5" />
                </button>
              )}
              {mode === 'model' && modelMessages.length > 0 && (
                <button
                  onClick={() => setModelMessages([])}
                  disabled={modelBusy}
                  className="p-1 hover:bg-white/20 rounded disabled:opacity-40"
                  title="清空模型会话"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              )}
              {mode === 'claude' && messages.length > 0 && (
                <button
                  onClick={handleClear}
                  disabled={isRunning}
                  className="p-1 hover:bg-white/20 rounded disabled:opacity-40"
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
          <div ref={scrollRef} onScroll={handleScroll} className="flex-1 overflow-y-auto px-3 py-3 space-y-3 bg-slate-50">
            {mode === 'model' ? (
              renderedModelMessages.length === 0 ? (
                <div className="h-full flex flex-col items-center justify-center text-slate-400 text-xs text-center px-6 gap-3">
                  <Bot className="w-10 h-10 text-slate-300" />
                  <div>
                    <p className="font-medium text-slate-600">AI 会话（模型配置）</p>
                    <p className="mt-1">直接使用系统设置里的 LLM 供应商对话，无副作用、不创建运行。</p>
                    <p className="mt-2 text-slate-500">开启「知识库」后会先检索 MetaRag 外部知识库再回答。</p>
                  </div>
                </div>
              ) : (
                renderedModelMessages.map(m => (
                  <div key={m.id} className={`flex ${m.role === 'user' ? 'justify-end' : 'justify-start'}`}>
                    <div className={`max-w-[85%] ${m.role === 'user' ? 'order-2' : ''}`}>
                      <div className={`rounded-lg px-3 py-2 text-sm ${
                        m.role === 'user' ? 'bg-indigo-600 text-white' : 'bg-white border border-slate-200 text-slate-800'
                      }`}>
                        {m.role === 'user' ? (
                          <div className="whitespace-pre-wrap break-words">{m.content}</div>
                        ) : m.pending ? (
                          <div className="text-slate-400 italic flex items-center gap-1"><Loader2 className="w-3 h-3 animate-spin" /> 思考中…</div>
                        ) : (
                          <div className="prose prose-sm max-w-none text-slate-800">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>{m.content}</ReactMarkdown>
                          </div>
                        )}
                      </div>
                      {m.role === 'assistant' && !m.pending && m.content && !m.content.startsWith('调用失败') && (
                        <button
                          onClick={() => saveModelMessageAsCard(m)}
                          className="text-[10px] text-slate-500 hover:text-indigo-700 mt-1 px-1 flex items-center gap-0.5"
                          title="把这条回答存为看板卡片（标题取首行）"
                        >
                          <Save className="w-3 h-3" /> 存为卡片
                        </button>
                      )}
                    </div>
                  </div>
                ))
              )
            ) : messages.length === 0 ? (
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
                placeholder={busy ? '助手正在响应…可先输入下一条' : '输入消息，Enter 发送 / Shift+Enter 换行'}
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
