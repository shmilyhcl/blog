const express = require('express');
const path = require('path');
const crypto = require('crypto');
const { getDb, seedDefaultAdmin } = require('./db/init');
const { generateToken, verifyToken, requireJwtAuth, requirePageAuth, checkAuth, parseCookies } = require('./middleware/auth');
const { rateLimitAction } = require('./middleware/rateLimit');
const createAdminRoutes = require('./routes/admin');
const createPublicRoutes = require('./routes/public');

const db = getDb();
seedDefaultAdmin(db);

const app = express();
const PORT = process.env.PORT || 4001;

app.use(express.json());
app.use(express.urlencoded({ extended: true }));
app.use(express.static(path.join(__dirname, 'public')));

// ─── API Routes (modular) ────────────────────────────────────────────────────
// Admin API routes: /api/auth/*, /api/posts, /api/categories, /api/comments, /api/stats
app.use('/api', createAdminRoutes(db));

// Public API routes: /api/posts, /api/categories, /api/posts/:id/like, /api/posts/:id/comments
// These must be mounted AFTER admin routes so admin routes take priority for overlapping paths
app.use('/api', createPublicRoutes(db));

// ─── Markdown to HTML helper ──────────────────────────────────────────────────
function formatMarkdown(md) {
  let html = md
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/^### (.*$)/gim, '<h3 class="text-lg font-bold text-slate-800 dark:text-slate-100 mt-5 mb-2 tracking-tight">$1</h3>')
    .replace(/^## (.*$)/gim, '<h2 class="text-xl font-bold text-slate-900 dark:text-white mt-8 mb-4 border-b border-slate-200 dark:border-white/10 pb-2 tracking-tight">$1</h2>')
    .replace(/^# (.*$)/gim, '<h1 class="text-2xl sm:text-3xl font-extrabold text-transparent bg-clip-text bg-gradient-to-r from-indigo-600 to-purple-600 dark:from-white dark:via-indigo-200 dark:to-indigo-400 mt-6 mb-6 tracking-tight">$1</h1>')
    .replace(/^\> (.*$)/gim, '<blockquote class="border-l-4 border-indigo-500 pl-4 py-2 my-4 bg-indigo-50 dark:bg-indigo-500/10 backdrop-blur-md rounded-r-lg text-indigo-900 dark:text-indigo-200 italic font-medium">$1</blockquote>')
    .replace(/\*\*(.*?)\*\*/gim, '<strong class="font-semibold text-slate-900 dark:text-white">$1</strong>')
    .replace(/\*(.*?)\*/gim, '<em class="text-indigo-600 dark:text-indigo-300">$1</em>')
    .replace(/```([a-z]*)\n([\s\S]*?)```/gim, '<pre class="bg-slate-900 text-emerald-300 border border-slate-700/50 p-4 rounded-xl my-4 overflow-x-auto font-mono text-xs shadow-inner"><code>$2</code></pre>')
    .replace(/`([^`]+)`/gim, '<code class="bg-indigo-50 dark:bg-indigo-950/60 border border-indigo-200 dark:border-indigo-500/30 text-indigo-700 dark:text-indigo-300 px-1.5 py-0.5 rounded font-mono text-xs">$1</code>')
    .replace(/\n\n/gim, '</p><p class="mb-4 text-slate-700 dark:text-slate-300 leading-relaxed">');
  return '<p class="mb-4 text-slate-700 dark:text-slate-300 leading-relaxed">' + html + '</p>';
}

// ─── Liquid Glass Layout ─────────────────────────────────────────────────────
function layout(title, content, isAuthed = false, isAdminPage = false) {
  return `<!DOCTYPE html>
<html lang="zh-CN" class="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${title} - Liquid Glass 现代博客</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = { darkMode: 'class' };
  </script>
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
  <script>
    (function() {
      try {
        const theme = localStorage.getItem('blog_theme') || 'dark';
        if (theme === 'light') {
          document.documentElement.classList.remove('dark');
          document.documentElement.classList.add('light');
        } else {
          document.documentElement.classList.remove('light');
          document.documentElement.classList.add('dark');
        }
      } catch (e) {}
    })();
  </script>
  <style>
    body {
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
      transition: background-color 0.3s ease, color 0.3s ease;
    }
    html.dark { color-scheme: dark; }
    html.dark body { background-color: #070913; color: #e2e8f0; }
    html.dark .glass-card {
      background: rgba(255, 255, 255, 0.035);
      backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px);
      border: 1px solid rgba(255, 255, 255, 0.08);
      box-shadow: 0 8px 32px 0 rgba(0, 0, 0, 0.45);
    }
    html.dark .glass-card:hover {
      background: rgba(255, 255, 255, 0.06);
      border-color: rgba(99, 102, 241, 0.35);
      box-shadow: 0 12px 40px 0 rgba(99, 102, 241, 0.15);
    }
    html.dark .glass-nav {
      background: rgba(10, 14, 28, 0.75);
      backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
      border-bottom: 1px solid rgba(255, 255, 255, 0.08);
    }
    html.dark .glass-pill {
      background: rgba(255, 255, 255, 0.05);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.1);
      color: #cbd5e1;
    }
    html.dark .glass-pill:hover {
      background: rgba(99, 102, 241, 0.2);
      border-color: rgba(99, 102, 241, 0.4);
      color: #ffffff;
    }
    html.dark .glass-title, html.dark .article-title { color: #ffffff; }
    html.dark .glass-desc, html.dark .article-summary { color: #cbd5e1; }
    html.dark .glass-meta, html.dark .article-meta { color: #94a3b8; }
    html.dark .glass-input {
      background: rgba(255, 255, 255, 0.04);
      border-color: rgba(255, 255, 255, 0.1);
      color: #ffffff;
    }
    html.light { color-scheme: light; }
    html.light body { background-color: #f1f5f9; color: #0f172a; }
    html.light .glass-card {
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(24px); -webkit-backdrop-filter: blur(24px);
      border: 1px solid rgba(226, 232, 240, 0.9);
      box-shadow: 0 10px 30px -5px rgba(15, 23, 42, 0.06), 0 0 0 1px rgba(226, 232, 240, 0.8);
    }
    html.light .glass-card:hover {
      background: rgba(255, 255, 255, 0.98);
      border-color: rgba(99, 102, 241, 0.4);
      box-shadow: 0 16px 36px -6px rgba(99, 102, 241, 0.16);
    }
    html.light .glass-nav {
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(20px); -webkit-backdrop-filter: blur(20px);
      border-bottom: 1px solid rgba(226, 232, 240, 0.9);
    }
    html.light .glass-pill {
      background: rgba(241, 245, 249, 0.9);
      backdrop-filter: blur(12px);
      border: 1px solid rgba(203, 213, 225, 0.8);
      color: #334155;
    }
    html.light .glass-pill:hover {
      background: rgba(99, 102, 241, 0.1);
      border-color: rgba(99, 102, 241, 0.4);
      color: #4338ca;
    }
    html.light h1:not(.keep-white), html.light h2:not(.keep-white), html.light h3:not(.keep-white),
    html.light .glass-title, html.light .article-title { color: #0f172a !important; }
    html.light p:not(.keep-white), html.light .glass-desc, html.light .article-summary { color: #334155 !important; }
    html.light .glass-meta, html.light .article-meta { color: #64748b !important; }
    html.light input:not([type="checkbox"]):not([type="radio"]),
    html.light select, html.light textarea {
      background: rgba(255, 255, 255, 0.95) !important;
      border-color: #cbd5e1 !important;
      color: #0f172a !important;
    }
    html.light input::placeholder, html.light textarea::placeholder { color: #94a3b8 !important; }
    html.light table th { color: #475569 !important; border-color: #e2e8f0 !important; background: rgba(241, 245, 249, 0.7) !important; }
    html.light table td { color: #1e293b !important; border-color: #e2e8f0 !important; }
    html.light table tr:hover { background: rgba(241, 245, 249, 0.6) !important; }
    html.light .tag-pill { background: rgba(241, 245, 249, 0.9) !important; border-color: #e2e8f0 !important; color: #475569 !important; }
    .glass-btn {
      background: linear-gradient(135deg, rgba(99, 102, 241, 0.85), rgba(168, 85, 247, 0.85));
      backdrop-filter: blur(12px);
      border: 1px solid rgba(255, 255, 255, 0.25);
      box-shadow: 0 4px 20px rgba(99, 102, 241, 0.35);
      color: #ffffff;
    }
    .glass-btn:hover {
      background: linear-gradient(135deg, rgba(99, 102, 241, 1), rgba(168, 85, 247, 1));
      box-shadow: 0 6px 28px rgba(99, 102, 241, 0.55);
    }
    .glow-orb-1 {
      position: fixed; top: -15%; left: 10%; width: 600px; height: 600px; border-radius: 50%;
      background: radial-gradient(circle, rgba(99, 102, 241, 0.18) 0%, transparent 70%);
      pointer-events: none; z-index: 0; filter: blur(60px);
    }
    .glow-orb-2 {
      position: fixed; bottom: -10%; right: 5%; width: 550px; height: 550px; border-radius: 50%;
      background: radial-gradient(circle, rgba(168, 85, 247, 0.15) 0%, transparent 70%);
      pointer-events: none; z-index: 0; filter: blur(70px);
    }
    .glow-orb-3 {
      position: fixed; top: 40%; right: 25%; width: 400px; height: 400px; border-radius: 50%;
      background: radial-gradient(circle, rgba(20, 184, 166, 0.12) 0%, transparent 70%);
      pointer-events: none; z-index: 0; filter: blur(50px);
    }
    html.light .glow-orb-1 { background: radial-gradient(circle, rgba(99, 102, 241, 0.12) 0%, transparent 70%); }
    html.light .glow-orb-2 { background: radial-gradient(circle, rgba(236, 72, 153, 0.08) 0%, transparent 70%); }
    html.light .glow-orb-3 { background: radial-gradient(circle, rgba(14, 165, 233, 0.1) 0%, transparent 70%); }
  </style>
</head>
<body class="min-h-screen flex flex-col relative overflow-x-hidden">
  <div class="glow-orb-1"></div>
  <div class="glow-orb-2"></div>
  <div class="glow-orb-3"></div>

  <header class="glass-nav sticky top-0 z-40">
    <div class="max-w-5xl mx-auto px-4 h-16 flex items-center justify-between">
      <a href="/" class="flex items-center gap-2.5 hover:opacity-90 transition-opacity">
        <span class="w-9 h-9 rounded-xl bg-gradient-to-tr from-indigo-500 to-purple-500 text-white flex items-center justify-center font-bold text-sm shadow-[0_0_15px_rgba(99,102,241,0.5)] border border-white/20">
          <i class="fa-solid fa-droplet text-xs"></i>
        </span>
        <div>
          <span class="font-extrabold text-base tracking-tight text-transparent bg-clip-text bg-gradient-to-r from-indigo-500 via-purple-500 to-pink-500">Liquid Blog</span>
          <span class="block text-[10px] text-indigo-400 tracking-widest font-mono uppercase">Glassmorphism</span>
        </div>
      </a>
      <div class="flex items-center gap-3 sm:gap-4 text-xs font-medium">
        <a href="/" class="glass-desc hover:text-indigo-500 transition-colors">文章库</a>
        ${isAdminPage && isAuthed ? `
          <a href="/admin" class="text-indigo-400 hover:text-indigo-300 transition-colors flex items-center gap-1.5 px-3 py-1.5 rounded-lg glass-pill">
            <i class="fa-solid fa-shield-halved text-xs"></i> 创作后台
          </a>
          <a href="/logout" class="glass-desc hover:text-rose-400 transition-colors" title="退出登录">
            <i class="fa-solid fa-arrow-right-from-bracket"></i>
          </a>
        ` : ''}
        <button type="button" onclick="toggleTheme()" id="theme-toggle-btn"
          class="w-8 h-8 rounded-lg glass-pill flex items-center justify-center text-xs transition-transform active:scale-95 cursor-pointer shadow-xs"
          title="切换日间 / 夜间风格">
          <i id="theme-toggle-icon" class="fa-solid fa-sun text-amber-400"></i>
        </button>
      </div>
    </div>
  </header>

  <main class="max-w-5xl mx-auto px-4 py-8 flex-1 w-full relative z-10">
    ${content}
  </main>

  <footer class="border-t border-white/[0.08] bg-black/10 backdrop-blur-md py-6 text-center text-xs glass-desc relative z-10">
    <div class="max-w-5xl mx-auto px-4 flex flex-col sm:flex-row items-center justify-between gap-2">
      <p>© ${new Date().getFullYear()} Liquid Blog · 沉浸光感液态玻璃现代博客</p>
      <div class="flex items-center gap-3 text-[11px]">
        <span><i class="fa-solid fa-circle-half-stroke text-indigo-400 mr-1"></i>日夜双模</span>
        <span>·</span>
        <span><i class="fa-solid fa-layer-group text-indigo-400 mr-1"></i>分类归档</span>
        <span>·</span>
        <span><i class="fa-solid fa-heart text-rose-400 mr-1"></i>实时互动点赞</span>
      </div>
    </div>
  </footer>

  <div id="blog-toast" class="fixed bottom-6 right-6 z-50 hidden px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl backdrop-blur-md border transition-all"></div>

  <script>
    function getBrowserFingerprint() {
      try {
        var cid = localStorage.getItem('blog_fp_id');
        if (!cid) {
          cid = Math.random().toString(36).slice(2) + Date.now().toString(36);
          localStorage.setItem('blog_fp_id', cid);
        }
        var raw = [
          cid,
          navigator.userAgent || '',
          navigator.language || '',
          (screen && screen.width) + 'x' + (screen && screen.height),
          Intl.DateTimeFormat().resolvedOptions().timeZone || ''
        ].join('|');
        var hash = 0;
        for (var i = 0; i < raw.length; i++) {
          hash = ((hash << 5) - hash) + raw.charCodeAt(i);
          hash |= 0;
        }
        return 'fp_' + Math.abs(hash).toString(36) + '_' + cid.slice(0, 8);
      } catch (e) {
        return 'fp_fallback';
      }
    }
    var _toastTimer = null;
    function showBlogToast(msg, type) {
      var el = document.getElementById('blog-toast');
      if (!el) return;
      el.textContent = msg;
      el.className = 'fixed bottom-6 right-6 z-50 px-4 py-2.5 rounded-xl text-xs font-medium shadow-xl backdrop-blur-md border transition-all ' + (
        type === 'error'
          ? 'bg-rose-500/90 text-white border-rose-300/50'
          : 'bg-indigo-600/90 text-white border-indigo-300/50'
      );
      if (_toastTimer) clearTimeout(_toastTimer);
      _toastTimer = setTimeout(function() { el.classList.add('hidden'); }, 3000);
    }
    function updateThemeUI() {
      const isDark = document.documentElement.classList.contains('dark');
      const icon = document.getElementById('theme-toggle-icon');
      if (icon) icon.className = isDark ? 'fa-solid fa-sun text-amber-400' : 'fa-solid fa-moon text-indigo-600';
    }
    function toggleTheme() {
      const isDark = document.documentElement.classList.contains('dark');
      if (isDark) {
        document.documentElement.classList.remove('dark');
        document.documentElement.classList.add('light');
        try { localStorage.setItem('blog_theme', 'light'); } catch (e) {}
      } else {
        document.documentElement.classList.remove('light');
        document.documentElement.classList.add('dark');
        try { localStorage.setItem('blog_theme', 'dark'); } catch (e) {}
      }
      updateThemeUI();
    }
    document.addEventListener('DOMContentLoaded', updateThemeUI);
  </script>
</body>
</html>`;
}

// ─── Page: Home ──────────────────────────────────────────────────────────────

function buildQueryParams(obj) {
  const parts = [];
  for (const [k, v] of Object.entries(obj)) {
    if (v) parts.push(encodeURIComponent(k) + '=' + encodeURIComponent(v));
  }
  return parts.join('&');
}

function renderCategoryBar(categories, q, catSlug, tag) {
  const baseParams = {};
  if (q) baseParams.q = q;
  if (tag) baseParams.tag = tag;
  const allUrl = '/' + (Object.keys(baseParams).length ? '?' + buildQueryParams(baseParams) : '');
  const allActive = !catSlug;

  let html = '';
  html += '<div class="flex items-center gap-2 flex-wrap mb-3">';
  html += '<span class="text-xs font-semibold text-indigo-600 dark:text-indigo-400 mr-1 flex items-center gap-1"><i class="fa-solid fa-layer-group text-xs"></i> 栏目分类:</span>';
  html += '<a href="' + allUrl + '" class="text-xs px-3 py-1 rounded-lg font-medium transition-all ' + (allActive ? 'bg-indigo-600 text-white shadow-[0_0_12px_rgba(99,102,241,0.5)] border border-indigo-400/50' : 'glass-pill text-slate-700 dark:text-slate-300') + '">全部栏目</a>';

  for (const c of categories) {
    const isSelected = catSlug === c.slug;
    let targetUrl;
    if (isSelected) {
      targetUrl = '/' + (Object.keys(baseParams).length ? '?' + buildQueryParams(baseParams) : '');
    } else {
      const p = Object.assign({}, baseParams, { cat: c.slug });
      targetUrl = '/?' + buildQueryParams(p);
    }
    const cls = isSelected ? 'bg-indigo-600 text-white shadow-[0_0_12px_rgba(99,102,241,0.5)] border border-indigo-400/50' : 'glass-pill text-slate-700 dark:text-slate-300';
    html += '<a href="' + targetUrl + '" class="text-xs px-3 py-1 rounded-lg font-medium transition-all flex items-center gap-1.5 ' + cls + '" title="' + (isSelected ? '点击取消选中' : '点击筛选分类') + '">';
    html += '<span>' + c.name + '</span>';
    if (isSelected) html += '<i class="fa-solid fa-xmark text-[10px] opacity-80"></i>';
    html += '</a>';
  }
  html += '</div>';
  return html;
}

function renderTagBar(allTags, q, catSlug, tag) {
  const baseParams = {};
  if (q) baseParams.q = q;
  if (catSlug) baseParams.cat = catSlug;

  let html = '';
  html += '<div class="flex items-center gap-1.5 flex-wrap">';
  html += '<span class="text-xs text-slate-500 dark:text-slate-400 mr-1"><i class="fa-solid fa-tags text-xs mr-1"></i>标签:</span>';

  for (const t of allTags) {
    const isSelected = tag === t;
    let targetUrl;
    if (isSelected) {
      targetUrl = '/' + (Object.keys(baseParams).length ? '?' + buildQueryParams(baseParams) : '');
    } else {
      const p = Object.assign({}, baseParams, { tag: t });
      targetUrl = '/?' + buildQueryParams(p);
    }
    const cls = isSelected ? 'bg-purple-600 text-white border border-purple-400 shadow-[0_0_10px_rgba(168,85,247,0.5)]' : 'glass-pill text-slate-600 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-white';
    html += '<a href="' + targetUrl + '" class="text-xs px-2.5 py-0.5 rounded-full font-mono transition-all flex items-center gap-1 ' + cls + '" title="' + (isSelected ? '点击取消选中此标签' : '点击按标签筛选') + '">';
    html += '<span>#' + t + '</span>';
    if (isSelected) html += '<i class="fa-solid fa-xmark text-[10px] opacity-80"></i>';
    html += '</a>';
  }
  html += '</div>';
  return html;
}

function renderPostCard(p) {
  let tagsList = [];
  try { tagsList = JSON.parse(p.tags); } catch (e) { /* ignore */ }
  const dateStr = new Date(p.created_at).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const summary = p.summary || p.content.slice(0, 160);

  let html = '';
  html += '<article class="glass-card rounded-2xl p-6 transition-all duration-300 relative group">';
  html += '<div class="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 mb-2.5">';
  html += '<div class="flex items-center gap-2">';
  if (p.category_name) {
    html += '<span class="px-2 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/20 text-indigo-600 dark:text-indigo-300 font-medium text-[11px]">' + p.category_name + '</span>';
  }
  html += '<span class="article-meta"><i class="fa-regular fa-calendar mr-1"></i>' + dateStr + '</span>';
  html += '<span>·</span>';
  html += '<span class="article-meta"><i class="fa-regular fa-clock mr-1"></i>' + (p.read_time || 3) + ' 分钟</span>';
  html += '</div>';
  html += '<button onclick="handleLike(event, ' + p.id + ')" id="like-btn-' + p.id + '" class="flex items-center gap-1.5 px-2.5 py-1 rounded-full glass-pill text-rose-500 dark:text-rose-400 hover:bg-rose-500/20 hover:border-rose-400/40 text-xs transition-transform active:scale-95 cursor-pointer shadow-xs" title="点赞此文章">';
  html += '<i class="fa-solid fa-heart text-xs text-rose-500"></i>';
  html += '<span id="like-count-' + p.id + '" class="font-bold font-mono">' + (p.likes || 0) + '</span>';
  html += '</button></div>';
  html += '<h2 class="text-xl sm:text-2xl font-bold article-title text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-300 transition-colors mb-2.5">';
  html += '<a href="/posts/' + p.slug + '">' + p.title + '</a></h2>';
  html += '<p class="text-sm article-summary text-slate-600 dark:text-slate-300 leading-relaxed mb-4 line-clamp-2">' + summary + '</p>';
  html += '<div class="flex items-center justify-between pt-3 border-t border-slate-200/80 dark:border-white/[0.06]">';
  html += '<div class="flex items-center gap-1.5 flex-wrap">';
  for (const t of tagsList) {
    html += '<span class="tag-pill text-[11px] px-2 py-0.5 rounded-full bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-slate-600 dark:text-slate-400 font-mono">#' + t + '</span>';
  }
  html += '</div><div class="flex items-center gap-3">';
  html += '<span class="text-xs text-slate-500 dark:text-slate-400 article-meta"><i class="fa-regular fa-eye mr-1"></i>' + (p.views || 0) + '</span>';
  html += '<a href="/posts/' + p.slug + '" class="text-xs font-semibold text-indigo-600 dark:text-indigo-400 hover:text-indigo-500 dark:hover:text-indigo-300 flex items-center gap-1">阅读全文 <i class="fa-solid fa-arrow-right text-[10px]"></i></a>';
  html += '</div></div></article>';
  return html;
}

app.get('/', (req, res) => {
  const isAuthed = checkAuth(req);
  const q = (req.query.q || '').trim();
  const catSlug = (req.query.cat || '').trim();
  const tag = (req.query.tag || '').trim();

  const categories = db.prepare('SELECT * FROM categories ORDER BY id ASC').all();

  let sql = "SELECT p.*, c.name as category_name, c.slug as category_slug FROM posts p LEFT JOIN categories c ON p.category_id = c.id WHERE p.status = 'published'";
  const params = [];

  if (q) {
    sql += ' AND (p.title LIKE ? OR p.summary LIKE ? OR p.content LIKE ?)';
    params.push('%' + q + '%', '%' + q + '%', '%' + q + '%');
  }
  if (catSlug) {
    sql += ' AND c.slug = ?';
    params.push(catSlug);
  }
  if (tag) {
    sql += ' AND p.tags LIKE ?';
    params.push('%' + tag + '%');
  }
  sql += ' ORDER BY p.published_at DESC, p.created_at DESC';
  const posts = db.prepare(sql).all(...params);

  const allTags = new Set();
  db.prepare("SELECT tags FROM posts WHERE status = 'published'").all().forEach(function(row) {
    try {
      const parsed = JSON.parse(row.tags);
      if (Array.isArray(parsed)) parsed.forEach(function(t) { allTags.add(t); });
    } catch (e) { /* ignore */ }
  });

  let body = '';
  body += '<div class="mb-8">';
  body += '<div class="flex items-center justify-between flex-wrap gap-4 mb-4"><div>';
  body += '<span class="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-mono font-semibold bg-indigo-500/10 text-indigo-500 dark:text-indigo-300 border border-indigo-500/30 mb-2 shadow-[0_0_12px_rgba(99,102,241,0.2)]">';
  body += '<span class="w-1.5 h-1.5 rounded-full bg-indigo-500 dark:bg-indigo-400 animate-ping"></span>Liquid Glass UI · 沉浸光感</span>';
  body += '<h1 class="text-3xl sm:text-4xl font-extrabold tracking-tight article-title text-slate-900 dark:text-white">思想流光 · 沉浸交互写作</h1>';
  body += '<p class="article-summary text-slate-600 dark:text-slate-400 text-sm mt-1">液态玻璃现代博客 · 分类归档 · 日夜双模 · 实时点赞与留言</p>';
  body += '</div></div>';

  body += '<form action="/" method="GET" class="relative my-6 max-w-2xl">';
  body += '<input type="text" name="q" value="' + q + '" placeholder="搜索文章、架构设计、技术灵感…" class="w-full glass-card rounded-xl pl-10 pr-4 py-3 text-sm text-slate-900 dark:text-white placeholder-slate-400 focus:outline-none focus:border-indigo-400 focus:ring-1 focus:ring-indigo-400 transition-all" />';
  body += '<i class="fa-solid fa-magnifying-glass absolute left-3.5 top-3.5 text-slate-400 text-sm"></i>';
  if (catSlug) body += '<input type="hidden" name="cat" value="' + catSlug + '">';
  body += '</form>';

  body += renderCategoryBar(categories, q, catSlug, tag);
  body += renderTagBar(Array.from(allTags), q, catSlug, tag);
  body += '</div>';

  body += '<div class="space-y-5">';
  if (posts.length === 0) {
    body += '<div class="glass-card rounded-2xl p-16 text-center text-slate-500 dark:text-slate-400">';
    body += '<i class="fa-solid fa-compass-drafting text-4xl mb-3 text-indigo-400/60"></i>';
    body += '<p class="text-base text-slate-800 dark:text-slate-300 font-medium">暂无匹配文章</p>';
    body += '<p class="text-xs text-slate-500 mt-1">若您是管理员，可在后台草稿箱中管理未发布的灵感文章</p>';
    body += '</div>';
  } else {
    for (const p of posts) {
      body += renderPostCard(p);
    }
  }
  body += '</div>';

  body += '<script>async function handleLike(e,id){e.preventDefault();e.stopPropagation();try{var r=await fetch("/api/posts/"+id+"/like",{method:"POST",headers:{"X-Fingerprint":getBrowserFingerprint()}});var d=await r.json();if(r.status===429){showBlogToast((d.error||"点赞过于频繁")+(d.retryAfter?"（"+d.retryAfter+" 秒后再试）":""),"error");return;}if(d.ok){var c=document.getElementById("like-count-"+id);if(c)c.innerText=d.likes;var b=document.getElementById("like-btn-"+id);if(b){b.classList.add("scale-110");setTimeout(function(){b.classList.remove("scale-110")},200)}showBlogToast("点赞成功 ❤️","info");}else{showBlogToast(d.error||"点赞失败","error");}}catch(e){showBlogToast("网络异常，请重试","error");}}</script>';

  res.send(layout('首页', body, isAuthed));
});

// ─── Page: Post Detail (only published) ─────────────────────────────────────
app.get('/posts/:slug', (req, res) => {
  const isAuthed = checkAuth(req);
  const post = db.prepare(`
    SELECT p.*, c.name as category_name, c.slug as category_slug
    FROM posts p
    LEFT JOIN categories c ON p.category_id = c.id
    WHERE p.slug = ? AND p.status = 'published'
  `).get(req.params.slug);

  if (!post) {
    return res.status(404).send(layout('404 未找到', '<div class="glass-card rounded-2xl p-16 text-center text-slate-400"><h2>文章不存在或已下架</h2><a href="/" class="text-indigo-400 underline mt-4 inline-block">返回首页</a></div>', isAuthed));
  }

  db.prepare('UPDATE posts SET views = views + 1 WHERE id = ?').run(post.id);

  let tagsList = [];
  try { tagsList = JSON.parse(post.tags); } catch {}
  const dateStr = new Date(post.created_at).toLocaleDateString('zh-CN', { year: 'numeric', month: '2-digit', day: '2-digit' });
  const htmlContent = formatMarkdown(post.content);

  const comments = db.prepare(`
    SELECT id, author_name, content, created_at FROM comments
    WHERE post_id = ? AND status = 'approved'
    ORDER BY created_at ASC
  `).all(post.id);

  const content = `
    <article class="glass-card rounded-3xl p-6 sm:p-10 shadow-2xl relative">
      <a href="/" class="inline-flex items-center gap-1.5 text-xs text-slate-500 dark:text-slate-400 hover:text-indigo-600 dark:hover:text-indigo-300 mb-6 transition-colors">
        <i class="fa-solid fa-arrow-left"></i> 返回文章列表
      </a>

      <header class="border-b border-slate-200 dark:border-white/10 pb-6 mb-8">
        <div class="flex items-center justify-between flex-wrap gap-2 text-xs text-slate-500 dark:text-slate-400 mb-3">
          <div class="flex items-center gap-2">
            ${post.category_name ? `
              <span class="px-2.5 py-0.5 rounded bg-indigo-500/10 border border-indigo-500/30 text-indigo-600 dark:text-indigo-300 font-medium">
                ${post.category_name}
              </span>
            ` : ''}
            <span>${dateStr}</span>
            <span>·</span>
            <span>${post.read_time || 3} 分钟阅读</span>
            <span>·</span>
            <span>${post.views + 1} 次浏览</span>
          </div>
          <button onclick="handleDetailLike(${post.id})" id="detail-like-btn"
            class="flex items-center gap-2 px-3 py-1.5 rounded-full glass-btn text-white text-xs font-semibold cursor-pointer active:scale-95 transition-all">
            <i class="fa-solid fa-heart text-rose-300 animate-pulse"></i>
            <span>点赞</span>
            <span id="detail-like-count" class="font-mono bg-white/20 px-1.5 py-0.2 rounded-full">${post.likes || 0}</span>
          </button>
        </div>
        <h1 class="text-3xl sm:text-4xl font-extrabold article-title text-slate-900 dark:text-white leading-tight tracking-tight">
          ${post.title}
        </h1>
        <div class="flex items-center gap-2 mt-4 flex-wrap">
          ${tagsList.map(t => `<span class="tag-pill text-xs px-2.5 py-0.5 rounded-full bg-slate-100 dark:bg-white/5 border border-slate-200 dark:border-white/10 text-indigo-600 dark:text-indigo-300 font-mono">#${t}</span>`).join('')}
        </div>
      </header>

      <div class="prose dark:prose-invert max-w-none text-slate-700 dark:text-slate-300 leading-relaxed text-sm sm:text-base">
        ${htmlContent}
      </div>

      <!-- 评论区 -->
      <div class="mt-10 pt-6 border-t border-slate-200 dark:border-white/10">
        <h3 class="text-base font-bold article-title text-slate-900 dark:text-white mb-4 flex items-center gap-2">
          <i class="fa-solid fa-comments text-indigo-500 dark:text-indigo-400"></i> 读者留言
        </h3>

        <form onsubmit="handleComment(event, ${post.id})" class="glass-card rounded-xl p-4 mb-6 space-y-3">
          <div>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">昵称</label>
            <input id="comment-author" type="text" placeholder="匿名" class="w-full glass-input rounded-lg px-3 py-2 text-sm border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div>
            <label class="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">留言内容 *</label>
            <textarea id="comment-content" required rows="3" placeholder="写下你的想法…" class="w-full glass-input rounded-lg px-3 py-2 text-sm border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none"></textarea>
          </div>
          <div id="comment-error" class="hidden text-rose-400 text-xs"></div>
          <button type="submit" class="px-4 py-1.5 rounded-lg glass-btn text-white text-xs font-semibold">
            <i class="fa-solid fa-paper-plane mr-1"></i> 提交留言
          </button>
        </form>

        <div id="comments-list" class="space-y-3">
          ${comments.length === 0 ? '<p class="text-xs text-slate-500 dark:text-slate-400 text-center py-4">暂无留言，来做第一个发言的人吧！</p>' : comments.map(c => `
            <div class="glass-card rounded-xl p-3">
              <div class="flex items-center gap-2 mb-1">
                <span class="font-semibold text-xs text-slate-900 dark:text-white">${c.author_name}</span>
                <span class="text-[10px] text-slate-500 dark:text-slate-400">${new Date(c.created_at).toLocaleString('zh-CN')}</span>
              </div>
              <p class="text-sm text-slate-700 dark:text-slate-300">${c.content}</p>
            </div>
          `).join('')}
        </div>
      </div>

      <div class="mt-8 pt-6 border-t border-slate-200 dark:border-white/10 flex items-center justify-between flex-wrap gap-4">
        <div class="text-xs text-slate-500 dark:text-slate-400">
          <span>本文归档于「${post.category_name || '综合'}」分类</span>
        </div>
        <button onclick="handleDetailLike(${post.id})"
          class="px-4 py-2 rounded-xl glass-btn text-white text-xs font-semibold flex items-center gap-2">
          <i class="fa-solid fa-heart text-rose-300"></i>
          <span>喜欢这篇文章？点赞支持</span>
        </button>
      </div>
    </article>

    <script>
      async function handleDetailLike(id) {
        try {
          const r = await fetch('/api/posts/' + id + '/like', {
            method: 'POST',
            headers: { 'X-Fingerprint': getBrowserFingerprint() }
          });
          const d = await r.json();
          if (r.status === 429) {
            showBlogToast((d.error || '点赞过于频繁') + (d.retryAfter ? '（' + d.retryAfter + ' 秒后再试）' : ''), 'error');
            return;
          }
          if (d.ok) {
            const el = document.getElementById('detail-like-count');
            if (el) el.innerText = d.likes;
            showBlogToast('点赞成功 ❤️', 'info');
          } else {
            showBlogToast(d.error || '点赞失败', 'error');
          }
        } catch {
          showBlogToast('网络异常，请重试', 'error');
        }
      }
      async function handleComment(e, postId) {
        e.preventDefault();
        const errEl = document.getElementById('comment-error');
        errEl.classList.add('hidden');
        const author = document.getElementById('comment-author').value.trim() || '匿名';
        const content = document.getElementById('comment-content').value.trim();
        if (!content) { errEl.textContent = '留言内容不能为空'; errEl.classList.remove('hidden'); return; }
        try {
          const r = await fetch('/api/posts/' + postId + '/comments', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'X-Fingerprint': getBrowserFingerprint() },
            body: JSON.stringify({ author_name: author, content })
          });
          const d = await r.json();
          if (r.status === 429) {
            const msg = (d.error || '留言过于频繁') + (d.retryAfter ? '（' + d.retryAfter + ' 秒后再试）' : '');
            errEl.textContent = msg;
            errEl.classList.remove('hidden');
            showBlogToast(msg, 'error');
            return;
          }
          if (d.ok) {
            document.getElementById('comment-content').value = '';
            alert('留言已提交，审核通过后将显示');
          } else {
            errEl.textContent = d.error || '提交失败';
            errEl.classList.remove('hidden');
          }
        } catch {
          errEl.textContent = '网络异常';
          errEl.classList.remove('hidden');
        }
      }
    </script>
  `;

  res.send(layout(post.title, content, isAuthed));
});

// ─── Page: Login ─────────────────────────────────────────────────────────────
app.get('/login', (req, res) => {
  if (checkAuth(req)) return res.redirect('/admin');

  const content = `
    <div class="max-w-md mx-auto my-12">
      <div class="glass-card rounded-3xl p-8 border border-white/15 shadow-2xl relative overflow-hidden">
        <div class="absolute -top-10 -right-10 w-32 h-32 bg-indigo-500/20 rounded-full blur-2xl pointer-events-none"></div>
        <div class="text-center mb-6">
          <span class="w-12 h-12 mx-auto rounded-2xl bg-gradient-to-tr from-indigo-500 to-purple-600 flex items-center justify-center text-white text-xl mb-3 shadow-[0_0_20px_rgba(99,102,241,0.5)] border border-white/20">
            <i class="fa-solid fa-shield-halved"></i>
          </span>
          <h2 class="text-2xl font-bold article-title text-slate-900 dark:text-white tracking-tight">后台管理登录</h2>
          <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">单作者沉浸式写作平台认证中心</p>
        </div>
        <form id="login-form" onsubmit="handleLogin(event)" class="space-y-4 text-xs">
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">管理账号</label>
            <input type="text" name="username" value="admin" required class="w-full glass-card rounded-xl px-3.5 py-2.5 text-slate-900 dark:text-white placeholder-slate-400 border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">登录密码</label>
            <input type="password" name="password" value="admin123" required class="w-full glass-card rounded-xl px-3.5 py-2.5 text-slate-900 dark:text-white placeholder-slate-400 border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div id="login-error" class="hidden text-rose-400 bg-rose-500/10 border border-rose-500/30 rounded-lg p-2 text-center"></div>
          <button type="submit" class="w-full py-2.5 rounded-xl glass-btn text-white font-semibold text-xs transition-all tracking-wide cursor-pointer shadow-lg">
            安全登录
          </button>
          <div class="pt-2 text-center text-[11px] text-slate-500">
            <span>默认演示凭证：admin / admin123</span>
          </div>
        </form>
      </div>
    </div>
    <script>
      async function handleLogin(e) {
        e.preventDefault();
        const form = e.target;
        const errEl = document.getElementById('login-error');
        errEl.classList.add('hidden');
        try {
          const r = await fetch('/api/auth/login', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ username: form.username.value, password: form.password.value })
          });
          const d = await r.json();
          if (d.ok) {
            window.location.href = '/admin';
          } else {
            errEl.innerText = d.error || '登录失败';
            errEl.classList.remove('hidden');
          }
        } catch {
          errEl.innerText = '网络连接异常';
          errEl.classList.remove('hidden');
        }
      }
    </script>
  `;

  res.send(layout('管理员登录', content, false, true));
});

app.get('/logout', (req, res) => {
  const cookies = parseCookies(req);
  if (cookies.blog_session) {
    try { db.prepare('DELETE FROM admin_sessions WHERE token = ?').run(cookies.blog_session); } catch {}
  }
  res.setHeader('Set-Cookie', 'blog_session=; Path=/; HttpOnly; Max-Age=0');
  res.redirect('/login');
});

// ─── Page: Admin Dashboard ───────────────────────────────────────────────────
app.get('/admin', requirePageAuth, (req, res) => {
  const tab = req.query.tab || 'published';

  const categories = db.prepare('SELECT c.*, COUNT(p.id) as post_count FROM categories c LEFT JOIN posts p ON c.id = p.category_id GROUP BY c.id ORDER BY c.id ASC').all();
  const publishedCount = db.prepare("SELECT COUNT(*) as c FROM posts WHERE status = 'published'").get().c;
  const draftCount = db.prepare("SELECT COUNT(*) as c FROM posts WHERE status = 'draft'").get().c;
  const unpublishedCount = db.prepare("SELECT COUNT(*) as c FROM posts WHERE status = 'unpublished'").get().c;

  let posts = [];
  if (tab === 'published') {
    posts = db.prepare(`
      SELECT p.*, c.name as category_name
      FROM posts p LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = 'published' ORDER BY p.created_at DESC
    `).all();
  } else if (tab === 'draft') {
    posts = db.prepare(`
      SELECT p.*, c.name as category_name
      FROM posts p LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = 'draft' ORDER BY p.created_at DESC
    `).all();
  } else if (tab === 'unpublished') {
    posts = db.prepare(`
      SELECT p.*, c.name as category_name
      FROM posts p LEFT JOIN categories c ON p.category_id = c.id
      WHERE p.status = 'unpublished' ORDER BY p.created_at DESC
    `).all();
  }

  const content = `
    <div class="space-y-6">
      <div class="flex items-center justify-between flex-wrap gap-4 border-b border-slate-200 dark:border-white/10 pb-4">
        <div>
          <h1 class="text-2xl sm:text-3xl font-extrabold article-title text-slate-900 dark:text-white flex items-center gap-2">
            <i class="fa-solid fa-sliders text-indigo-500 dark:text-indigo-400 text-xl"></i> 创作与控制中心
          </h1>
          <p class="text-xs text-slate-500 dark:text-slate-400 mt-1">草稿箱管理 · 分类目录维护 · 文章发布流转</p>
        </div>
        <div class="flex items-center gap-2">
          <button onclick="openNewPostModal()" class="px-4 py-2 glass-btn text-white text-xs font-semibold rounded-xl flex items-center gap-1.5 shadow-lg cursor-pointer">
            <i class="fa-solid fa-feather-pointed"></i> 撰写新文章
          </button>
        </div>
      </div>

      <div class="flex items-center gap-2 border-b border-slate-200 dark:border-white/10 pb-3">
        <a href="/admin?tab=published" class="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all ${tab === 'published' ? 'bg-indigo-600 text-white shadow-[0_0_12px_rgba(99,102,241,0.4)]' : 'glass-pill text-slate-600 dark:text-slate-400'}">
          <i class="fa-solid fa-circle-check text-xs"></i>
          <span>已发布</span>
          <span class="ml-1 px-1.5 py-0.2 rounded-full bg-white/20 text-[10px]">${publishedCount}</span>
        </a>
        <a href="/admin?tab=draft" class="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all ${tab === 'draft' ? 'bg-amber-600 text-white shadow-[0_0_12px_rgba(217,119,6,0.4)]' : 'glass-pill text-slate-600 dark:text-slate-400'}">
          <i class="fa-solid fa-box-archive text-xs"></i>
          <span>草稿箱</span>
          <span class="ml-1 px-1.5 py-0.2 rounded-full ${draftCount > 0 ? 'bg-amber-400 text-slate-900 font-bold' : 'bg-white/20 text-[10px]'}">${draftCount}</span>
        </a>
        <a href="/admin?tab=unpublished" class="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all ${tab === 'unpublished' ? 'bg-slate-600 text-white shadow-[0_0_12px_rgba(71,85,105,0.4)]' : 'glass-pill text-slate-600 dark:text-slate-400'}">
          <i class="fa-solid fa-eye-slash text-xs"></i>
          <span>已下架</span>
          <span class="ml-1 px-1.5 py-0.2 rounded-full bg-white/20 text-[10px]">${unpublishedCount}</span>
        </a>
        <a href="/admin?tab=categories" class="flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-medium transition-all ${tab === 'categories' ? 'bg-purple-600 text-white shadow-[0_0_12px_rgba(168,85,247,0.4)]' : 'glass-pill text-slate-600 dark:text-slate-400'}">
          <i class="fa-solid fa-layer-group text-xs"></i>
          <span>分类管理</span>
          <span class="ml-1 px-1.5 py-0.2 rounded-full bg-white/20 text-[10px]">${categories.length}</span>
        </a>
      </div>

      ${tab === 'categories' ? `
        <div class="space-y-4">
          <div class="flex items-center justify-between">
            <span class="text-xs text-slate-500 dark:text-slate-400">管理博客的层级分类</span>
            <button onclick="document.getElementById('new-category-modal').classList.remove('hidden')" class="px-3 py-1.5 rounded-lg glass-pill text-indigo-600 dark:text-indigo-300 text-xs flex items-center gap-1 font-medium">
              <i class="fa-solid fa-plus"></i> 新增分类
            </button>
          </div>
          <div class="glass-card rounded-2xl overflow-hidden border border-slate-200 dark:border-white/10">
            <table class="w-full text-left text-xs">
              <thead class="bg-slate-50 dark:bg-white/5 text-slate-600 dark:text-slate-400 uppercase border-b border-slate-200 dark:border-white/10">
                <tr><th class="p-3.5">分类名称</th><th class="p-3.5">Slug</th><th class="p-3.5">描述</th><th class="p-3.5 text-center">文章数</th><th class="p-3.5 text-right">操作</th></tr>
              </thead>
              <tbody class="divide-y divide-slate-200 dark:divide-white/[0.06]">
                ${categories.map(c => `
                  <tr class="hover:bg-slate-50/60 dark:hover:bg-white/[0.04]">
                    <td class="p-3.5 font-bold text-slate-900 dark:text-white">${c.name}</td>
                    <td class="p-3.5 font-mono text-indigo-600 dark:text-indigo-300">${c.slug}</td>
                    <td class="p-3.5 text-slate-600 dark:text-slate-400">${c.description || '-'}</td>
                    <td class="p-3.5 text-center font-mono font-semibold">${c.post_count || 0}</td>
                    <td class="p-3.5 text-right">
                      <button onclick="deleteCategory(${c.id})" class="text-rose-500 hover:underline">删除</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : `
        <div class="glass-card rounded-2xl overflow-hidden border border-slate-200 dark:border-white/10">
          <table class="w-full text-left text-xs">
            <thead class="bg-slate-50 dark:bg-white/5 text-slate-600 dark:text-slate-400 uppercase border-b border-slate-200 dark:border-white/10">
              <tr><th class="p-3.5">标题</th><th class="p-3.5">分类</th><th class="p-3.5">状态</th><th class="p-3.5 text-center">点赞</th><th class="p-3.5">更新时间</th><th class="p-3.5 text-right">操作</th></tr>
            </thead>
            <tbody class="divide-y divide-slate-200 dark:divide-white/[0.06]">
              ${posts.length === 0 ? '<tr><td colspan="6" class="p-10 text-center text-slate-500">暂无文章</td></tr>' : posts.map(p => {
                const statusBadge = p.status === 'published'
                  ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-500/10 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"><span class="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>已发布</span>'
                  : p.status === 'unpublished'
                  ? '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-slate-500/10 text-slate-600 dark:text-slate-400 border border-slate-500/30"><span class="w-1.5 h-1.5 rounded-full bg-slate-500"></span>已下架</span>'
                  : '<span class="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-500/10 text-amber-600 dark:text-amber-400 border border-amber-500/30"><span class="w-1.5 h-1.5 rounded-full bg-amber-500"></span>草稿</span>';

                const actions = [];
                if (p.status === 'draft') {
                  actions.push(`<button onclick="changeStatus(${p.id},'published')" class="text-emerald-600 dark:text-emerald-400 hover:underline font-semibold"><i class="fa-solid fa-cloud-arrow-up mr-0.5"></i>发布</button>`);
                  actions.push(`<button onclick="changeStatus(${p.id},'unpublished')" class="text-slate-500 hover:underline">下架</button>`);
                } else if (p.status === 'published') {
                  actions.push(`<button onclick="changeStatus(${p.id},'unpublished')" class="text-amber-600 dark:text-amber-400 hover:underline"><i class="fa-solid fa-eye-slash mr-0.5"></i>下架</button>`);
                  actions.push(`<button onclick="changeStatus(${p.id},'draft')" class="text-slate-500 hover:underline">转草稿</button>`);
                } else {
                  actions.push(`<button onclick="changeStatus(${p.id},'published')" class="text-emerald-600 dark:text-emerald-400 hover:underline font-semibold"><i class="fa-solid fa-cloud-arrow-up mr-0.5"></i>重新发布</button>`);
                  actions.push(`<button onclick="changeStatus(${p.id},'draft')" class="text-slate-500 hover:underline">转草稿</button>`);
                }
                actions.push(`<a href="/posts/${p.slug}" target="_blank" class="text-indigo-600 dark:text-indigo-400 hover:underline">查看</a>`);
                actions.push(`<button onclick="deletePost(${p.id})" class="text-rose-500 hover:underline">删除</button>`);

                return `
                  <tr class="hover:bg-slate-50/60 dark:hover:bg-white/[0.04]">
                    <td class="p-3.5 font-medium text-slate-900 dark:text-white max-w-xs truncate">${p.title}</td>
                    <td class="p-3.5 text-slate-600 dark:text-slate-400">${p.category_name || '未分类'}</td>
                    <td class="p-3.5">${statusBadge}</td>
                    <td class="p-3.5 text-center font-mono text-rose-500 dark:text-rose-400 font-semibold">${p.likes || 0}</td>
                    <td class="p-3.5 text-slate-600 dark:text-slate-400">${new Date(p.updated_at).toLocaleDateString()}</td>
                    <td class="p-3.5 text-right space-x-2">${actions.join(' ')}</td>
                  </tr>
                `;
              }).join('')}
            </tbody>
          </table>
        </div>
      `}
    </div>

    <!-- New Post Modal -->
    <div id="new-post-modal" class="hidden fixed inset-0 bg-black/70 backdrop-blur-md flex items-center justify-center p-4 z-50">
      <div class="glass-card rounded-3xl w-full max-w-2xl p-6 sm:p-8 space-y-4 border border-slate-200 dark:border-white/20 shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-white/10 pb-3">
          <h3 class="font-bold text-slate-900 dark:text-white text-base flex items-center gap-2">
            <i class="fa-solid fa-pen-nib text-indigo-500 dark:text-indigo-400"></i> 撰写博客
          </h3>
          <button onclick="document.getElementById('new-post-modal').classList.add('hidden')" class="text-slate-400 hover:text-slate-600 dark:hover:text-white">✕</button>
        </div>
        <form id="new-post-form" onsubmit="return false" class="space-y-3.5 text-xs">
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">文章标题 *</label>
              <input name="title" required placeholder="如：探索液态玻璃沉浸光感设计" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
            </div>
            <div>
              <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">URL Slug *</label>
              <input name="slug" required placeholder="如：liquid-glass-ui-design" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white font-mono border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
            </div>
          </div>
          <div class="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">所属分类</label>
              <select name="category_id" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white bg-white dark:bg-slate-900 border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none">
                <option value="">未分类</option>
                ${categories.map(c => `<option value="${c.id}">${c.name}</option>`).join('')}
              </select>
            </div>
            <div>
              <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">标签（逗号分隔）</label>
              <input name="tags" placeholder="如：液态玻璃, 前端, UI设计" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
            </div>
          </div>
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">摘要</label>
            <input name="summary" placeholder="一句话概括核心思想" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">正文 (Markdown) *</label>
            <textarea name="content" required rows="7" placeholder="# 正文标题&#10;&#10;开始写作..." class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white font-mono border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none"></textarea>
          </div>
          <div class="flex items-center justify-between pt-3 border-t border-slate-200 dark:border-white/10">
            <span class="text-[11px] text-slate-500 dark:text-slate-400">保存到草稿箱或直接发布</span>
            <div class="flex items-center gap-2">
              <button type="button" onclick="document.getElementById('new-post-modal').classList.add('hidden')" class="px-3 py-1.5 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-white rounded-lg">取消</button>
              <button type="button" onclick="submitPostAs('draft')" class="px-3.5 py-1.5 rounded-xl bg-amber-600/90 hover:bg-amber-600 text-white font-medium shadow-md">
                <i class="fa-solid fa-box-archive mr-1"></i> 保存草稿
              </button>
              <button type="button" onclick="submitPostAs('published')" class="px-4 py-1.5 rounded-xl glass-btn text-white font-semibold shadow-md">
                <i class="fa-solid fa-paper-plane mr-1"></i> 直接发布
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>

    <!-- New Category Modal -->
    <div id="new-category-modal" class="hidden fixed inset-0 bg-black/70 backdrop-blur-md flex items-center justify-center p-4 z-50">
      <div class="glass-card rounded-3xl w-full max-w-md p-6 space-y-4 border border-slate-200 dark:border-white/20 shadow-2xl">
        <div class="flex items-center justify-between border-b border-slate-200 dark:border-white/10 pb-3">
          <h3 class="font-bold text-slate-900 dark:text-white text-sm flex items-center gap-2">
            <i class="fa-solid fa-layer-group text-purple-500 dark:text-purple-400"></i> 新增分类
          </h3>
          <button onclick="document.getElementById('new-category-modal').classList.add('hidden')" class="text-slate-400 hover:text-slate-600 dark:hover:text-white">✕</button>
        </div>
        <form onsubmit="handleCreateCategory(event)" class="space-y-3 text-xs">
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">分类名称 *</label>
            <input name="name" required placeholder="如：人工智能" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">Slug *</label>
            <input name="slug" required placeholder="如：ai" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white font-mono border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div>
            <label class="block font-medium text-slate-700 dark:text-slate-300 mb-1">描述</label>
            <input name="description" placeholder="该分类的定位" class="w-full glass-card rounded-xl px-3 py-2 text-slate-900 dark:text-white border border-slate-200 dark:border-white/10 focus:border-indigo-400 focus:outline-none" />
          </div>
          <div class="flex justify-end gap-2 pt-2">
            <button type="button" onclick="document.getElementById('new-category-modal').classList.add('hidden')" class="px-3 py-1.5 text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-white">取消</button>
            <button type="submit" class="px-3.5 py-1.5 rounded-xl glass-btn text-white font-semibold">保存</button>
          </div>
        </form>
      </div>
    </div>

    <script>
      function openNewPostModal() { document.getElementById('new-post-modal').classList.remove('hidden'); }

      async function submitPostAs(status) {
        const form = document.getElementById('new-post-form');
        if (!form.checkValidity()) { form.reportValidity(); return; }
        const data = {
          title: form.title.value,
          slug: form.slug.value,
          category_id: form.category_id.value ? Number(form.category_id.value) : null,
          summary: form.summary.value,
          tags: form.tags.value.split(',').map(s => s.trim()).filter(Boolean),
          content: form.content.value,
          status
        };
        const r = await fetch('/api/posts', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(data)
        });
        const res = await r.json();
        if (res.ok) {
          window.location.href = '/admin?tab=' + (status === 'draft' ? 'draft' : 'published');
        } else {
          alert(res.error || '创建失败');
        }
      }

      async function changeStatus(id, status) {
        const r = await fetch('/api/posts/' + id + '/status', {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status })
        });
        if (r.ok) window.location.reload();
        else { const d = await r.json(); alert(d.error || '操作失败'); }
      }

      async function deletePost(id) {
        if (!confirm('确认彻底删除此文章？')) return;
        const r = await fetch('/api/posts/' + id, { method: 'DELETE' });
        if (r.ok) window.location.reload();
      }

      async function handleCreateCategory(e) {
        e.preventDefault();
        const f = e.target;
        const r = await fetch('/api/categories', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name: f.name.value, slug: f.slug.value, description: f.description.value })
        });
        const res = await r.json();
        if (res.ok) window.location.reload();
        else alert(res.error || '创建分类失败');
      }

      async function deleteCategory(id) {
        if (!confirm('确认删除该分类？')) return;
        const r = await fetch('/api/categories/' + id, { method: 'DELETE' });
        if (r.ok) window.location.reload();
      }
    </script>
  `;

  res.send(layout('创作中心', content, true, true));
});

// ─── RSS Feed ────────────────────────────────────────────────────────────────
app.get('/rss.xml', (req, res) => {
  const posts = db.prepare("SELECT * FROM posts WHERE status = 'published' ORDER BY created_at DESC LIMIT 20").all();
  res.setHeader('Content-Type', 'application/xml');
  const itemsXml = posts.map(p => `
    <item>
      <title><![CDATA[${p.title}]]></title>
      <link>http://localhost:${PORT}/posts/${p.slug}</link>
      <guid>http://localhost:${PORT}/posts/${p.slug}</guid>
      <pubDate>${new Date(p.created_at).toUTCString()}</pubDate>
      <description><![CDATA[${p.summary || p.content.slice(0, 200)}]]></description>
    </item>
  `).join('');

  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0">
  <channel>
    <title>Liquid Blog</title>
    <link>http://localhost:${PORT}</link>
    <description>沉浸光感液态玻璃现代博客</description>
    ${itemsXml}
  </channel>
</rss>`);
});

// ─── Error handler ───────────────────────────────────────────────────────────
app.use((err, req, res, _next) => {
  console.error('[Error]', err.message);
  res.status(500).json({ ok: false, error: '服务器内部错误' });
});

// ─── Start Server ────────────────────────────────────────────────────────────
if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`[Modern Blog] Server listening on http://localhost:${PORT}`);
  });
}

module.exports = { app, db };
