import React, { useState, useEffect, useMemo } from 'react';
import {
  Flame,
  Search,
  RefreshCw,
  ExternalLink,
  Plus,
  Bot,
  BookOpen,
  Check,
  X,
  Sparkles,
  Terminal,
  Code2,
  Compass,
  TrendingUp,
  Video,
  Layers,
  SlidersHorizontal,
  ChevronRight,
  Bell
} from 'lucide-react';
import type { TrendingPlatform, TrendingItem, TrendingCategory } from '../../services/trendingService';

interface Props {
  boardId: string;
  boardTitle?: string;
  onClose: () => void;
  onCardCreated?: () => void;
}

export default function TrendingHubModal({
  boardId,
  boardTitle,
  onClose,
  onCardCreated
}: Props) {
  const [platforms, setPlatforms] = useState<TrendingPlatform[]>([]);
  const [items, setItems] = useState<TrendingItem[]>([]);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  // Filters
  const [selectedCategory, setSelectedCategory] = useState<TrendingCategory | 'all'>('all');
  const [selectedPlatform, setSelectedPlatform] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState<string>('');

  // Action status maps
  const [pushedIds, setPushedIds] = useState<Record<string, boolean>>({});
  const [dispatchedIds, setDispatchedIds] = useState<Record<string, boolean>>({});
  const [savedDocIds, setSavedDocIds] = useState<Record<string, boolean>>({});
  const [actionLoading, setActionLoading] = useState<Record<string, boolean>>({});

  // ── Morning digest settings (trending_digest_* via /api/settings/kv) ──
  const [digestOpen, setDigestOpen] = useState(false);
  const [digestEnabled, setDigestEnabled] = useState(false);
  const [digestTime, setDigestTime] = useState('09:00');
  const [digestKeywords, setDigestKeywords] = useState('');
  const [digestSaving, setDigestSaving] = useState(false);
  const [digestSending, setDigestSending] = useState(false);

  useEffect(() => {
    fetch('/api/settings/kv')
      .then(r => r.json())
      .then((d: any) => {
        const s = d?.settings || {};
        setDigestEnabled(s.trending_digest_enabled === '1');
        if (s.trending_digest_time) setDigestTime(s.trending_digest_time);
        if (s.trending_digest_keywords) setDigestKeywords(s.trending_digest_keywords);
      })
      .catch(() => { /* settings stay at defaults */ });
  }, []);

  const saveDigestSettings = async (enabled: boolean, time: string, keywords: string) => {
    setDigestSaving(true);
    try {
      await fetch('/api/settings/kv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'trending_digest_enabled', value: enabled ? '1' : '' }),
      });
      await fetch('/api/settings/kv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'trending_digest_time', value: time }),
      });
      await fetch('/api/settings/kv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key: 'trending_digest_keywords', value: keywords }),
      });
      setDigestEnabled(enabled);
      setDigestTime(time);
      setDigestKeywords(keywords);
    } catch (err: any) {
      alert(`保存晨报设置失败: ${err.message}`);
    } finally {
      setDigestSaving(false);
    }
  };

  const sendDigestNow = async () => {
    setDigestSending(true);
    try {
      const res = await fetch('/api/trending/digest/send', { method: 'POST' });
      const data = await res.json();
      if (data.ok) {
        alert(`晨报已发送（${data.itemCount} 条，是否真正推送取决于飞书 webhook 配置）`);
      } else {
        alert(`晨报未发送：${data.reason || '未知原因'}`);
      }
    } catch (err: any) {
      alert(`晨报发送异常: ${err.message}`);
    } finally {
      setDigestSending(false);
    }
  };

  // 1. Fetch Platforms
  useEffect(() => {
    async function loadPlatforms() {
      try {
        const res = await fetch('/api/trending/platforms');
        const data = await res.json();
        if (data.ok && Array.isArray(data.platforms)) {
          setPlatforms(data.platforms);
        }
      } catch (err: any) {
        console.error('Failed to load trending platforms:', err);
      }
    }
    loadPlatforms();
  }, []);

  // 2. Fetch Items
  const loadItems = async (forceRefresh = false) => {
    if (forceRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }
    setError(null);

    try {
      const params = new URLSearchParams();
      if (selectedPlatform !== 'all') {
        params.set('platform', selectedPlatform);
      } else if (selectedCategory !== 'all') {
        params.set('category', selectedCategory);
      }
      if (forceRefresh) {
        params.set('refresh', 'true');
      }

      const res = await fetch(`/api/trending/items?${params.toString()}`);
      const data = await res.json();
      if (data.ok && Array.isArray(data.items)) {
        setItems(data.items);
      } else {
        setError(data.error || '获取热点失败');
      }
    } catch (err: any) {
      setError(err.message || '网络连接失败');
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  useEffect(() => {
    loadItems(false);
  }, [selectedCategory, selectedPlatform]);

  // 3. Actions
  const handlePushToBoard = async (item: TrendingItem) => {
    const key = `push_${item.id}`;
    setActionLoading(prev => ({ ...prev, [key]: true }));
    try {
      const res = await fetch('/api/trending/push-to-board', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          boardId,
          item,
          priority: 2
        })
      });
      const data = await res.json();
      if (data.ok) {
        setPushedIds(prev => ({ ...prev, [item.id]: true }));
        onCardCreated?.();
      } else {
        alert(`导入失败: ${data.error || '未知错误'}`);
      }
    } catch (err: any) {
      alert(`导入异常: ${err.message}`);
    } finally {
      setActionLoading(prev => ({ ...prev, [key]: false }));
    }
  };

  const handleDispatchToAgent = async (item: TrendingItem) => {
    const key = `agent_${item.id}`;
    setActionLoading(prev => ({ ...prev, [key]: true }));
    try {
      const res = await fetch('/api/trending/dispatch-to-agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          item,
          boardId,
          workingDir: 'assets'
        })
      });
      const data = await res.json();
      if (data.ok) {
        setDispatchedIds(prev => ({ ...prev, [item.id]: true }));
        onCardCreated?.();
      } else {
        alert(`派发失败: ${data.error || '未知错误'}`);
      }
    } catch (err: any) {
      alert(`派发异常: ${err.message}`);
    } finally {
      setActionLoading(prev => ({ ...prev, [key]: false }));
    }
  };

  const handleSaveToKnowledge = async (item: TrendingItem) => {
    const key = `doc_${item.id}`;
    setActionLoading(prev => ({ ...prev, [key]: true }));
    try {
      const res = await fetch('/api/trending/save-to-knowledge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ item })
      });
      const data = await res.json();
      if (data.ok) {
        setSavedDocIds(prev => ({ ...prev, [item.id]: true }));
      } else {
        alert(`入库失败: ${data.error || '未知错误'}`);
      }
    } catch (err: any) {
      alert(`入库异常: ${err.message}`);
    } finally {
      setActionLoading(prev => ({ ...prev, [key]: false }));
    }
  };

  // Filter items by search query
  const filteredItems = useMemo(() => {
    if (!searchQuery.trim()) return items;
    const q = searchQuery.toLowerCase();
    return items.filter(
      it =>
        it.title.toLowerCase().includes(q) ||
        (it.desc && it.desc.toLowerCase().includes(q)) ||
        it.platformName.toLowerCase().includes(q) ||
        (it.author && it.author.toLowerCase().includes(q))
    );
  }, [items, searchQuery]);

  // Icon mapper helper
  const getPlatformIcon = (platformId: string) => {
    switch (platformId) {
      case 'github':
        return <Terminal className="w-3.5 h-3.5" />;
      case 'juejin':
        return <Code2 className="w-3.5 h-3.5" />;
      case 'hackernews':
        return <Terminal className="w-3.5 h-3.5 text-amber-500" />;
      case 'v2ex':
        return <Layers className="w-3.5 h-3.5" />;
      case '36kr':
        return <TrendingUp className="w-3.5 h-3.5 text-blue-500" />;
      case 'sspai':
        return <Compass className="w-3.5 h-3.5 text-red-500" />;
      case 'weibo':
        return <Flame className="w-3.5 h-3.5 text-red-500" />;
      case 'baidu':
        return <Search className="w-3.5 h-3.5 text-blue-500" />;
      case 'bilibili':
        return <Video className="w-3.5 h-3.5 text-pink-500" />;
      default:
        return <Sparkles className="w-3.5 h-3.5" />;
    }
  };

  // Badge styling helper
  const getPlatformColor = (platformId: string) => {
    switch (platformId) {
      case 'github':
        return 'bg-slate-900 text-white';
      case 'juejin':
        return 'bg-blue-600 text-white';
      case 'hackernews':
        return 'bg-amber-600 text-white';
      case 'v2ex':
        return 'bg-zinc-800 text-zinc-100';
      case '36kr':
        return 'bg-cyan-700 text-white';
      case 'sspai':
        return 'bg-rose-600 text-white';
      case 'weibo':
        return 'bg-red-600 text-white';
      case 'baidu':
        return 'bg-indigo-600 text-white';
      case 'bilibili':
        return 'bg-pink-600 text-white';
      default:
        return 'bg-indigo-600 text-white';
    }
  };

  const getRankBadge = (rank: number) => {
    if (rank === 1) {
      return (
        <span className="w-6 h-6 rounded-md bg-gradient-to-tr from-amber-500 to-yellow-300 text-slate-950 font-black text-xs flex items-center justify-center shadow-xs">
          1
        </span>
      );
    }
    if (rank === 2) {
      return (
        <span className="w-6 h-6 rounded-md bg-gradient-to-tr from-slate-400 to-slate-200 text-slate-900 font-bold text-xs flex items-center justify-center shadow-xs">
          2
        </span>
      );
    }
    if (rank === 3) {
      return (
        <span className="w-6 h-6 rounded-md bg-gradient-to-tr from-amber-700 to-amber-500 text-white font-bold text-xs flex items-center justify-center shadow-xs">
          3
        </span>
      );
    }
    return (
      <span className="w-6 h-6 rounded-md bg-slate-100 text-slate-600 font-semibold text-xs flex items-center justify-center">
        {rank}
      </span>
    );
  };

  return (
    <div
      className="fixed inset-0 z-[80] bg-black/50 backdrop-blur-xs flex items-center justify-center p-3 sm:p-6 animate-fade-in"
      onClick={onClose}
    >
      <div
        className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl h-[88vh] flex flex-col border border-slate-200 overflow-hidden"
        onClick={e => e.stopPropagation()}
      >
        {/* ── Header ────────────────────────────────────────────── */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between bg-slate-50/70">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-gradient-to-tr from-amber-500 to-orange-500 text-white flex items-center justify-center shadow-md">
              <Flame className="w-5 h-5 animate-pulse" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h2 className="text-lg font-bold text-slate-900">全网热点与灵感发现</h2>
                <span className="px-2 py-0.5 text-[11px] font-semibold bg-amber-100 text-amber-800 rounded-full border border-amber-200">
                  TOP 聚合
                </span>
                {boardTitle && (
                  <span className="hidden sm:inline-block text-xs text-slate-500">
                    · 当前看板: <strong className="text-slate-700">{boardTitle}</strong>
                  </span>
                )}
              </div>
              <p className="text-xs text-slate-500 mt-0.5">
                实时采集主流技术社区、创投先锋与社会热搜，支持一键导入看板、派发 Agent 深度调研与沉淀知识库。
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            <button
              onClick={() => setDigestOpen(v => !v)}
              className={`p-2 rounded-lg transition-colors cursor-pointer ${
                digestEnabled ? 'text-amber-600 bg-amber-50 hover:bg-amber-100' : 'text-slate-500 hover:text-slate-800 hover:bg-slate-200'
              }`}
              title="信息源晨报设置（每日定时推送去重热点至飞书）"
            >
              <Bell className="w-4 h-4" />
            </button>
            <button
              onClick={() => loadItems(true)}
              disabled={refreshing || loading}
              className="p-2 text-slate-500 hover:text-slate-800 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer disabled:opacity-50"
              title="强制刷新热点 (绕过缓存)"
            >
              <RefreshCw className={`w-4 h-4 ${refreshing ? 'animate-spin text-amber-600' : ''}`} />
            </button>
            <button
              onClick={onClose}
              className="p-2 text-slate-400 hover:text-slate-700 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
              title="关闭 (Esc)"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>

        {/* ── Morning digest settings panel ─────────────────────── */}
        {digestOpen && (
          <div className="px-6 py-3 border-b border-amber-100 bg-amber-50/60 flex flex-wrap items-center gap-x-4 gap-y-2 text-xs">
            <label className="flex items-center gap-1.5 font-medium text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={digestEnabled}
                onChange={e => setDigestEnabled(e.target.checked)}
                className="accent-amber-600"
              />
              每日晨报
            </label>
            <label className="flex items-center gap-1.5 text-slate-600">
              推送时间
              <input
                type="time"
                value={digestTime}
                onChange={e => setDigestTime(e.target.value)}
                className="px-1.5 py-0.5 border border-slate-300 rounded bg-white font-mono"
              />
            </label>
            <label className="flex items-center gap-1.5 text-slate-600 flex-1 min-w-[220px]">
              关键词过滤
              <input
                type="text"
                value={digestKeywords}
                onChange={e => setDigestKeywords(e.target.value)}
                placeholder="逗号分隔，如：AI,Agent,前端；留空推全部"
                className="flex-1 px-2 py-0.5 border border-slate-300 rounded bg-white"
              />
            </label>
            <button
              onClick={() => void saveDigestSettings(digestEnabled, digestTime, digestKeywords)}
              disabled={digestSaving}
              className="px-3 py-1 rounded-lg bg-amber-600 text-white font-medium hover:bg-amber-700 disabled:opacity-50 cursor-pointer transition-colors"
            >
              {digestSaving ? '保存中…' : '保存'}
            </button>
            <button
              onClick={() => void sendDigestNow()}
              disabled={digestSending}
              className="px-3 py-1 rounded-lg border border-amber-300 bg-white text-amber-700 font-medium hover:bg-amber-100 disabled:opacity-50 cursor-pointer transition-colors"
              title="立即抓取并发送一次（也用于测试 webhook 配置）"
            >
              {digestSending ? '发送中…' : '立即发送'}
            </button>
          </div>
        )}

        {/* ── Subheader: Category & Search Bar ───────────────────── */}
        <div className="px-6 py-3 border-b border-slate-200 bg-white flex flex-wrap items-center justify-between gap-3">
          {/* Category Tabs */}
          <div className="flex items-center bg-slate-100 p-1 rounded-xl gap-1">
            <button
              onClick={() => {
                setSelectedCategory('all');
                setSelectedPlatform('all');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer ${
                selectedCategory === 'all'
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              全部领域
            </button>
            <button
              onClick={() => {
                setSelectedCategory('tech');
                setSelectedPlatform('all');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                selectedCategory === 'tech'
                  ? 'bg-white text-indigo-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Code2 className="w-3.5 h-3.5" />
              技术开发
            </button>
            <button
              onClick={() => {
                setSelectedCategory('innovation');
                setSelectedPlatform('all');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                selectedCategory === 'innovation'
                  ? 'bg-white text-emerald-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <TrendingUp className="w-3.5 h-3.5" />
              商业创新
            </button>
            <button
              onClick={() => {
                setSelectedCategory('social');
                setSelectedPlatform('all');
              }}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-all cursor-pointer flex items-center gap-1.5 ${
                selectedCategory === 'social'
                  ? 'bg-white text-rose-700 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              <Flame className="w-3.5 h-3.5" />
              综合热搜
            </button>
          </div>

          {/* Search Box */}
          <div className="relative flex-1 max-w-xs">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={searchQuery}
              onChange={e => setSearchQuery(e.target.value)}
              placeholder="搜索标题、关键词或发布者..."
              className="w-full pl-9 pr-8 py-1.5 bg-slate-50 border border-slate-200 rounded-xl text-xs text-slate-800 placeholder-slate-400 focus:outline-hidden focus:ring-2 focus:ring-amber-500/20 focus:border-amber-500 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 text-xs"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* ── Platform Pills Bar ─────────────────────────────────── */}
        <div className="px-6 py-2.5 bg-slate-50/50 border-b border-slate-200 flex items-center gap-2 overflow-x-auto scrollbar-thin">
          <span className="text-[11px] font-bold text-slate-400 uppercase tracking-wider flex-shrink-0">
            平台:
          </span>
          <button
            onClick={() => setSelectedPlatform('all')}
            className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors cursor-pointer ${
              selectedPlatform === 'all'
                ? 'bg-slate-900 text-white'
                : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
            }`}
          >
            全部平台
          </button>
          {platforms
            .filter(p => selectedCategory === 'all' || p.category === selectedCategory)
            .map(p => (
              <button
                key={p.id}
                onClick={() => setSelectedPlatform(p.id)}
                className={`px-2.5 py-1 rounded-lg text-xs font-medium whitespace-nowrap transition-colors flex items-center gap-1.5 cursor-pointer ${
                  selectedPlatform === p.id
                    ? `${getPlatformColor(p.id)} shadow-xs`
                    : 'bg-white border border-slate-200 text-slate-700 hover:bg-slate-100'
                }`}
              >
                {getPlatformIcon(p.id)}
                <span>{p.name}</span>
              </button>
            ))}
        </div>

        {/* ── Content Area ───────────────────────────────────────── */}
        <div className="flex-1 overflow-y-auto p-6 bg-slate-100/40">
          {loading ? (
            <div className="h-full flex flex-col items-center justify-center text-slate-400 space-y-3">
              <RefreshCw className="w-8 h-8 animate-spin text-amber-500" />
              <p className="text-sm">正在实时聚合各平台 TOP 热点榜单…</p>
            </div>
          ) : error ? (
            <div className="h-full flex flex-col items-center justify-center text-center p-6">
              <div className="w-12 h-12 rounded-full bg-red-100 text-red-600 flex items-center justify-center mb-3">
                <X className="w-6 h-6" />
              </div>
              <h3 className="text-base font-semibold text-slate-900">获取热点失败</h3>
              <p className="text-xs text-slate-500 max-w-md mt-1 mb-4">{error}</p>
              <button
                onClick={() => loadItems(true)}
                className="px-4 py-2 bg-indigo-600 text-white text-xs font-medium rounded-xl hover:bg-indigo-700 transition-colors cursor-pointer"
              >
                重新尝试
              </button>
            </div>
          ) : filteredItems.length === 0 ? (
            <div className="h-full flex flex-col items-center justify-center text-center text-slate-400 py-12">
              <Sparkles className="w-10 h-10 text-slate-300 mb-2" />
              <p className="text-sm font-medium text-slate-600">未找到相关热点条目</p>
              <p className="text-xs text-slate-400 mt-1">可以尝试切换领域、平台或清空搜索关键词</p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3.5">
              {filteredItems.map(item => {
                const isPushed = !!pushedIds[item.id];
                const isDispatched = !!dispatchedIds[item.id];
                const isSaved = !!savedDocIds[item.id];
                const isPushLoading = !!actionLoading[`push_${item.id}`];
                const isDispatchLoading = !!actionLoading[`agent_${item.id}`];
                const isSaveLoading = !!actionLoading[`doc_${item.id}`];

                return (
                  <div
                    key={item.id}
                    className="bg-white rounded-xl p-4 border border-slate-200/80 shadow-xs hover:shadow-md transition-all flex flex-col justify-between group"
                  >
                    <div>
                      {/* Top Bar: Rank, Platform Badge, Hot Score */}
                      <div className="flex items-center justify-between gap-2 mb-2">
                        <div className="flex items-center gap-2">
                          {getRankBadge(item.rank)}
                          <span
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold flex items-center gap-1 ${getPlatformColor(
                              item.platform
                            )}`}
                          >
                            {getPlatformIcon(item.platform)}
                            <span>{item.platformName}</span>
                          </span>
                        </div>
                        {item.hotScore && (
                          <span className="text-[11px] font-medium text-amber-700 bg-amber-50 px-2 py-0.5 rounded-full border border-amber-200/60">
                            {item.hotScore}
                          </span>
                        )}
                      </div>

                      {/* Title */}
                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-sm font-bold text-slate-900 group-hover:text-indigo-600 transition-colors line-clamp-2 leading-snug flex items-start gap-1"
                      >
                        <span className="flex-1">{item.title}</span>
                        <ExternalLink className="w-3.5 h-3.5 text-slate-400 group-hover:text-indigo-500 opacity-0 group-hover:opacity-100 transition-opacity flex-shrink-0 mt-0.5" />
                      </a>

                      {/* Description / Summary */}
                      {item.desc && (
                        <p className="text-xs text-slate-500 mt-1.5 line-clamp-2 leading-relaxed">
                          {item.desc}
                        </p>
                      )}

                      {/* Extra Author / Domain */}
                      {item.author && (
                        <div className="text-[11px] text-slate-400 mt-2 flex items-center gap-1">
                          <span>作者 / 发布:</span>
                          <span className="text-slate-600 font-medium">{item.author}</span>
                        </div>
                      )}
                    </div>

                    {/* Bottom Actions */}
                    <div className="mt-3 pt-3 border-t border-slate-100 flex items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        {/* 1. Push to board */}
                        <button
                          onClick={() => handlePushToBoard(item)}
                          disabled={isPushed || isPushLoading}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-all cursor-pointer ${
                            isPushed
                              ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                              : 'bg-indigo-50 text-indigo-700 hover:bg-indigo-100 border border-indigo-100'
                          }`}
                          title="将该热点作为待办需求导入当前敏捷看板"
                        >
                          {isPushed ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-emerald-600" />
                              <span>已入看板</span>
                            </>
                          ) : (
                            <>
                              <Plus className="w-3.5 h-3.5" />
                              <span>{isPushLoading ? '导入中…' : '导入看板'}</span>
                            </>
                          )}
                        </button>

                        {/* 2. Dispatch to Agent2 */}
                        <button
                          onClick={() => handleDispatchToAgent(item)}
                          disabled={isDispatched || isDispatchLoading}
                          className={`px-2.5 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-all cursor-pointer ${
                            isDispatched
                              ? 'bg-purple-50 text-purple-700 border border-purple-200'
                              : 'bg-purple-50 text-purple-700 hover:bg-purple-100 border border-purple-100'
                          }`}
                          title="指派自动化 Agent 深度爬取并撰写调研总结报告"
                        >
                          {isDispatched ? (
                            <>
                              <Check className="w-3.5 h-3.5 text-purple-600" />
                              <span>已派调研</span>
                            </>
                          ) : (
                            <>
                              <Bot className="w-3.5 h-3.5" />
                              <span>{isDispatchLoading ? '派发中…' : '派发调研'}</span>
                            </>
                          )}
                        </button>

                        {/* 3. Save to knowledge */}
                        <button
                          onClick={() => handleSaveToKnowledge(item)}
                          disabled={isSaved || isSaveLoading}
                          className={`px-2 py-1 rounded-lg text-xs font-medium flex items-center gap-1 transition-all cursor-pointer ${
                            isSaved
                              ? 'bg-slate-100 text-slate-600'
                              : 'text-slate-500 hover:bg-slate-100 hover:text-slate-800'
                          }`}
                          title="将原文内容与链接收录进知识库 RAG 向量池"
                        >
                          {isSaved ? (
                            <>
                              <Check className="w-3 h-3 text-emerald-600" />
                              <span>已入库</span>
                            </>
                          ) : (
                            <>
                              <BookOpen className="w-3 h-3" />
                              <span>{isSaveLoading ? '收录中' : '入库'}</span>
                            </>
                          )}
                        </button>
                      </div>

                      <a
                        href={item.url}
                        target="_blank"
                        rel="noreferrer"
                        className="text-xs text-slate-400 hover:text-slate-700 flex items-center gap-0.5"
                        title="查看原网页"
                      >
                        <span>原文</span>
                        <ChevronRight className="w-3 h-3" />
                      </a>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* ── Footer ────────────────────────────────────────────── */}
        <div className="px-6 py-2.5 border-t border-slate-200 bg-slate-50 flex items-center justify-between text-xs text-slate-500">
          <div className="flex items-center gap-3">
            <span>
              已聚合 <strong>{filteredItems.length}</strong> 条热点资讯
            </span>
            <span className="hidden sm:inline-block text-slate-300">|</span>
            <span className="hidden sm:inline-block">
              内置 15 分钟智能缓存以保障高响应性与防频控保护
            </span>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-[11px] text-slate-400">快捷键:</span>
            <kbd className="px-1.5 py-0.5 bg-white border border-slate-300 rounded font-mono text-[10px] text-slate-600">
              H
            </kbd>
            <span className="text-[11px] text-slate-400">呼出/收起</span>
          </div>
        </div>
      </div>
    </div>
  );
}
