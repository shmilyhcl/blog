/**
 * RAG Chat Panel — AI chat powered by local knowledge base.
 */
import React, { useState, useRef, useEffect } from 'react';
import { motion } from 'motion/react';
import { Send, BookOpen, Search, Loader2, Sparkles, FileText } from 'lucide-react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
  sources?: Array<{ docTitle: string; docPath: string; score: number; chunkContent: string }>;
}

export default function RagChatPanel() {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [loading, setLoading] = useState(false);
  const [searchMode, setSearchMode] = useState<'rag' | 'doc' | 'similar'>('rag');
  const [searchResults, setSearchResults] = useState<any[]>([]);
  const [searchQuery, setSearchQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const messagesEndRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    messagesEndRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages]);

  const handleSend = async () => {
    if (!input.trim() || loading) return;
    const userMessage: ChatMessage = { role: 'user', content: input };
    setMessages(prev => [...prev, userMessage]);
    setInput('');
    setLoading(true);

    try {
      const res = await fetch('/api/rag/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: input, topK: 5 }),
      });
      const data = await res.json();
      const assistantMsg: ChatMessage = {
        role: 'assistant',
        content: data.answer || '抱歉，我找不到相关信息。',
        sources: data.sources,
      };
      setMessages(prev => [...prev, assistantMsg]);
    } catch (e: any) {
      setMessages(prev => [...prev, { role: 'assistant', content: `请求失败: ${e.message}` }]);
    }
    setLoading(false);
  };

  const handleSearch = async () => {
    if (!searchQuery.trim()) return;
    setSearching(true);
    setSearchResults([]);
    try {
      const res = await fetch('/api/rag/search', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ query: searchQuery, topK: 10, strategy: 'hybrid' }),
      });
      const data = await res.json();
      setSearchResults(data.chunks || []);
    } catch (e) { /* ignore */ }
    setSearching(false);
  };

  const handleSimilarDocs = async (docId: string) => {
    try {
      const res = await fetch(`/api/rag/recommend/${docId}`);
      const data = await res.json();
      setSearchResults(data.docs || []);
    } catch (e) { /* ignore */ }
  };

  return (
    <div className="space-y-4">
      {/* Search Bar */}
      <div className="bg-white rounded-xl border border-slate-200 p-4">
        <div className="flex items-center gap-2 mb-3">
          {(['rag', 'doc', 'similar'] as const).map(mode => (
            <button
              key={mode}
              onClick={() => setSearchMode(mode)}
              className={`px-2.5 py-1 text-xs font-medium rounded-md cursor-pointer transition-all ${
                searchMode === mode
                  ? 'bg-teal-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {mode === 'rag' ? '💬 RAG 对话' : mode === 'doc' ? '🔍 文档检索' : '📄 相似文档'}
            </button>
          ))}
        </div>

        {searchMode === 'doc' && (
          <div className="flex gap-2">
            <input
              type="text"
              placeholder="输入搜索关键词..."
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && handleSearch()}
              className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
            />
            <button
              onClick={handleSearch}
              disabled={searching}
              className="px-4 py-2 text-sm bg-teal-600 text-white rounded-lg hover:bg-teal-700 cursor-pointer disabled:opacity-50 flex items-center gap-1"
            >
              {searching ? <Loader2 className="w-4 h-4 animate-spin" /> : <Search className="w-4 h-4" />}
              搜索
            </button>
          </div>
        )}

        {/* Search Results */}
        {searchResults.length > 0 && (
          <div className="mt-3 space-y-2 max-h-64 overflow-y-auto">
            {searchResults.map((r, i) => (
              <div key={i} className="p-3 rounded-lg border border-slate-100 hover:border-teal-200 transition-all">
                <div className="flex items-center justify-between">
                  <h4 className="text-sm font-medium text-slate-800 flex items-center gap-1">
                    <FileText className="w-3 h-3" /> {r.docTitle || r.chunk?.metadata?.docTitle || 'Unknown'}
                  </h4>
                  <span className="text-xs text-teal-600 font-mono">{Math.round((r.score || 0) * 100)}%</span>
                </div>
                <p className="text-xs text-slate-500 mt-1 line-clamp-2">{r.chunk?.content?.substring(0, 200)}...</p>
                {r.docPath && (
                  <p className="text-[10px] text-slate-400 mt-1">{r.docPath}</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Chat Area */}
      {searchMode === 'rag' && (
        <div className="bg-white rounded-xl border border-slate-200 flex flex-col" style={{ minHeight: '500px' }}>
          {/* Messages */}
          <div className="flex-1 overflow-y-auto p-4 space-y-4">
            {messages.length === 0 ? (
              <div className="text-center py-16">
                <Sparkles className="w-10 h-10 text-teal-300 mx-auto mb-3" />
                <h3 className="text-sm font-semibold text-slate-700">AI 知识库对话</h3>
                <p className="text-xs text-slate-500 mt-1">基于本地文档，智能问答</p>
              </div>
            ) : (
              messages.map((msg, i) => (
                <motion.div
                  key={i}
                  initial={{ opacity: 0, y: 8 }}
                  animate={{ opacity: 1, y: 0 }}
                  className={`flex ${msg.role === 'user' ? 'justify-end' : 'justify-start'}`}
                >
                  <div className={`max-w-[80%] rounded-xl px-4 py-3 ${
                    msg.role === 'user'
                      ? 'bg-teal-600 text-white'
                      : 'bg-slate-100 text-slate-800'
                  }`}>
                    {msg.role === 'user' ? (
                      <p className="text-sm whitespace-pre-wrap">{msg.content}</p>
                    ) : (
                      <div className="prose prose-sm max-w-none prose-p:text-sm prose-pre:text-xs">
                        <ReactMarkdown remarkPlugins={[remarkGfm]}>{msg.content}</ReactMarkdown>
                      </div>
                    )}

                    {/* Sources */}
                    {msg.sources && msg.sources.length > 0 && (
                      <div className="mt-3 pt-3 border-t border-slate-200">
                        <p className="text-xs font-semibold text-slate-600 mb-2 flex items-center gap-1">
                          <BookOpen className="w-3 h-3" /> 参考来源
                        </p>
                        <div className="space-y-1.5">
                          {msg.sources.slice(0, 3).map((s, j) => (
                            <div key={j} className="text-xs bg-white/50 rounded p-2">
                              <p className="font-medium text-slate-700">{s.docTitle}</p>
                              <p className="text-slate-500 truncate">{s.chunkContent?.substring(0, 100)}...</p>
                              <p className="text-[10px] text-slate-400 mt-0.5">相关度: {Math.round(s.score * 100)}%</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                  </div>
                </motion.div>
              ))
            )}
            {loading && (
              <div className="flex justify-start">
                <div className="bg-slate-100 rounded-xl px-4 py-3 flex items-center gap-2">
                  <Loader2 className="w-4 h-4 animate-spin text-teal-600" />
                  <span className="text-xs text-slate-500">思考中...</span>
                </div>
              </div>
            )}
            <div ref={messagesEndRef} />
          </div>

          {/* Input */}
          <div className="border-t border-slate-200 p-3">
            <div className="flex gap-2">
              <input
                type="text"
                placeholder="基于本地知识库提问..."
                value={input}
                onChange={e => setInput(e.target.value)}
                onKeyDown={e => e.key === 'Enter' && !e.shiftKey && handleSend()}
                className="flex-1 px-3 py-2 text-sm border border-slate-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-teal-500"
              />
              <button
                onClick={handleSend}
                disabled={loading || !input.trim()}
                className="px-4 py-2 bg-teal-600 text-white rounded-lg hover:bg-teal-700 cursor-pointer disabled:opacity-50 flex items-center gap-1"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin" /> : <Send className="w-4 h-4" />}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
