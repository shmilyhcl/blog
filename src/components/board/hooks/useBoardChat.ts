import { useState, useEffect, useRef, useCallback } from 'react';

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant' | 'divider';
  content: string;
  runId?: string;
  status: 'sending' | 'running' | 'completed' | 'failed';
  logs: Array<{ sender: string; message: string; timestamp?: string }>;
  createdAt: string;
  sessionId?: string;
}

interface PersistedState {
  messages: ChatMessage[];
  sessionId: string | null;
}

const STORAGE_PREFIX = 'board-chat:';

function loadState(boardId: string): PersistedState {
  try {
    const raw = localStorage.getItem(STORAGE_PREFIX + boardId);
    if (raw) return JSON.parse(raw);
  } catch {}
  return { messages: [], sessionId: null };
}

function saveState(boardId: string, state: PersistedState) {
  try {
    localStorage.setItem(STORAGE_PREFIX + boardId, JSON.stringify(state));
  } catch {}
}

export function useBoardChat(boardId: string | null) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [sessionId, setSessionId] = useState<string | null>(null);
  const [isRunning, setIsRunning] = useState(false);
  const pollRef = useRef<ReturnType<typeof setInterval> | null>(null);
  const currentRunIdRef = useRef<string | null>(null);

  // Load from localStorage
  useEffect(() => {
    if (!boardId) {
      setMessages([]);
      setSessionId(null);
      return;
    }
    const state = loadState(boardId);
    setMessages(state.messages);
    setSessionId(state.sessionId);
    // If any in-flight message, resume polling
    const inflight = state.messages.find(m => m.status === 'running' && m.runId);
    if (inflight) {
      currentRunIdRef.current = inflight.runId!;
      setIsRunning(true);
    }
  }, [boardId]);

  // Persist on change
  useEffect(() => {
    if (!boardId) return;
    saveState(boardId, { messages, sessionId });
  }, [boardId, messages, sessionId]);

  const stopPolling = useCallback(() => {
    if (pollRef.current) {
      clearInterval(pollRef.current);
      pollRef.current = null;
    }
    currentRunIdRef.current = null;
    setIsRunning(false);
  }, []);

  // While running, poll the active run
  useEffect(() => {
    if (!isRunning || !currentRunIdRef.current) return;
    const runId = currentRunIdRef.current;
    const poll = async () => {
      try {
        const r = await fetch(`/api/agent/runs/${runId}`);
        if (!r.ok) return;
        const data = await r.json();
        const run = data.run;
        const logs: Array<{ sender: string; message: string; timestamp?: string }> = data.logs || [];

        setMessages(prev => prev.map(m => {
          if (m.runId !== runId) return m;
          const next = { ...m, logs };
          if (run?.status === 'completed') {
            next.status = 'completed';
            next.sessionId = run.claudeSessionId || undefined;
            next.content = extractAssistantContent(logs);
          } else if (run?.status === 'failed') {
            next.status = 'failed';
            next.content = extractAssistantContent(logs) || 'Run failed';
          } else if (run?.status === 'interrupted') {
            next.status = 'completed';
            next.content = extractAssistantContent(logs) || 'Run interrupted';
          }
          return next;
        }));

        if (run?.claudeSessionId) {
          setSessionId(run.claudeSessionId);
        }

        if (run?.status === 'completed' || run?.status === 'failed' || run?.status === 'interrupted') {
          stopPolling();
        }
      } catch {}
    };
    poll();
    pollRef.current = setInterval(poll, 2000);
    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [isRunning, stopPolling]);

  const send = useCallback(async (text: string) => {
    if (!boardId || !text.trim() || isRunning) return;

    const userMsg: ChatMessage = {
      id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'user',
      content: text.trim(),
      status: 'completed',
      logs: [],
      createdAt: new Date().toISOString(),
    };
    const assistantMsg: ChatMessage = {
      id: `m_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'assistant',
      content: '',
      status: 'sending',
      logs: [],
      createdAt: new Date().toISOString(),
    };

    setMessages(prev => [...prev, userMsg, assistantMsg]);

    try {
      const res = await fetch('/api/agent/runs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          agentType: 'claude-developer',
          targetGoal: text.trim(),
          agentMode: 'claude-real',
          resumeFromSessionId: sessionId ?? undefined,
        }),
      });
      if (!res.ok) {
        const errText = await res.text();
        setMessages(prev => prev.map(m =>
          m.id === assistantMsg.id
            ? { ...m, status: 'failed', content: `启动失败：${errText}` }
            : m
        ));
        return;
      }
      const data = await res.json();
      const runId = data.run?.id || data.id;
      currentRunIdRef.current = runId;
      setIsRunning(true);
      setMessages(prev => prev.map(m =>
        m.id === assistantMsg.id
          ? { ...m, status: 'running', runId }
          : m
      ));
    } catch (e: any) {
      setMessages(prev => prev.map(m =>
        m.id === assistantMsg.id
          ? { ...m, status: 'failed', content: `网络错误：${e?.message || e}` }
          : m
      ));
    }
  }, [boardId, isRunning, sessionId]);

  const clear = useCallback(() => {
    setMessages([]);
    setSessionId(null);
    stopPolling();
    if (boardId) {
      try { localStorage.removeItem(STORAGE_PREFIX + boardId); } catch {}
    }
  }, [boardId, stopPolling]);

  const newSession = useCallback(() => {
    if (isRunning) return;
    const divider: ChatMessage = {
      id: `d_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      role: 'divider',
      content: '新会话开始 — Claude 将不携带之前的上下文',
      status: 'completed',
      logs: [],
      createdAt: new Date().toISOString(),
    };
    setMessages(prev => [...prev, divider]);
    setSessionId(null);
  }, [isRunning]);

  return { messages, sessionId, isRunning, send, clear, newSession };
}

function extractAssistantContent(logs: Array<{ sender: string; message: string }>): string {
  // Prefer 'result' sender (final answer); fall back to last 'claude' sender
  const results = logs.filter(l => l.sender === 'result' && l.message);
  if (results.length > 0) return results[results.length - 1].message;
  const claude = logs.filter(l => l.sender === 'claude' && l.message);
  if (claude.length > 0) return claude[claude.length - 1].message;
  return '';
}
