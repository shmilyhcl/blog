/**
 * Internal Orchestrator CLI (inspired by Orca CLI).
 * Allows coordinator agents, scripts, or humans to inspect boards, create/dispatch cards,
 * post comments, and check fleet quota/models from the terminal.
 *
 * Usage:
 *   npm run cli -- boards
 *   npm run cli -- cards <boardId> [--status todo]
 *   npm run cli -- card:create <boardId> "<title>" [--desc "..."] [--priority 2]
 *   npm run cli -- card:dispatch <boardId> <cardId> [--node <nodeId>]
 *   npm run cli -- card:comment <boardId> <cardId> "<message>"
 *   npm run cli -- fleet
 *   npm run cli -- fleet:sync
 */
import 'dotenv/config';
import fs from 'fs';
import path from 'path';

function loadTokenFallback(): string {
  if (process.env.ORCH_AUTH_TOKEN) return process.env.ORCH_AUTH_TOKEN;
  if (process.env.AUTH_TOKEN) return process.env.AUTH_TOKEN;
  try {
    const envLocal = path.resolve(process.cwd(), '.env.local');
    if (fs.existsSync(envLocal)) {
      const lines = fs.readFileSync(envLocal, 'utf8').split('\n');
      for (const l of lines) {
        const m = l.match(/^\s*AUTH_TOKEN\s*=\s*(.+?)\s*$/);
        if (m) return m[1].replace(/^['"]|['"]$/g, '');
      }
    }
  } catch { /* ignore */ }
  return '';
}

const BASE_URL = (process.env.ORCH_URL || 'http://127.0.0.1:3000').replace(/\/+$/, '');
const TOKEN = loadTokenFallback();

async function api<T = any>(pathname: string, init: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init.headers as Record<string, string> || {}),
  };
  if (TOKEN) headers['Authorization'] = `Bearer ${TOKEN}`;

  const res = await fetch(`${BASE_URL}${pathname}`, { ...init, headers });
  const text = await res.text();
  let json: any;
  try {
    json = text ? JSON.parse(text) : {};
  } catch {
    throw new Error(`HTTP ${res.status}: ${text.slice(0, 200)}`);
  }
  if (!res.ok) {
    throw new Error(json?.error || `HTTP ${res.status}`);
  }
  return json as T;
}

function parseFlags(args: string[]): { positional: string[]; flags: Record<string, string> } {
  const positional: string[] = [];
  const flags: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = args[i + 1];
      if (next !== undefined && !next.startsWith('--')) {
        flags[key] = next;
        i++;
      } else {
        flags[key] = 'true';
      }
    } else {
      positional.push(a);
    }
  }
  return { positional, flags };
}

function printHelp() {
  console.log(`
Dual-Agent Orchestrator CLI (${BASE_URL})

Commands:
  boards                                    列出所有看板
  cards <boardId> [--status S]              列出看板卡片
  card:create <boardId> <title> [--desc D]  创建卡片
  card:dispatch <boardId> <cardId> [--node] 派发卡片到节点 (默认自动选优)
  card:comment <boardId> <cardId> <msg>     给卡片写入评论
  fleet                                     查看舰队节点、模型与额度状态
  fleet:sync                                立即同步全舰队实时额度
`.trim());
}

async function main() {
  const [cmd, ...rest] = process.argv.slice(2);
  if (!cmd || cmd === 'help' || cmd === '--help' || cmd === '-h') {
    printHelp();
    return;
  }
  const { positional, flags } = parseFlags(rest);

  switch (cmd) {
    case 'boards': {
      const data = await api<any>('/api/boards');
      const boards = Array.isArray(data) ? data : (data.boards || []);
      console.table(boards.map((b: any) => ({
        id: b.id,
        name: b.name,
        workingDir: b.workingDir || '-',
      })));
      break;
    }
    case 'cards': {
      const boardId = positional[0];
      if (!boardId) throw new Error('用法: cards <boardId> [--status todo]');
      const data = await api<any>(`/api/boards/${encodeURIComponent(boardId)}/cards`);
      let cards: any[] = Array.isArray(data) ? data : (data.cards || []);
      if (flags.status) cards = cards.filter(c => c.status === flags.status);
      console.table(cards.map(c => ({
        id: c.id,
        status: c.status,
        agent: c.agent_status || '-',
        node: c.assigned_node_id || '-',
        title: String(c.title || '').slice(0, 48),
      })));
      break;
    }
    case 'card:create': {
      const [boardId, title] = positional;
      if (!boardId || !title) throw new Error('用法: card:create <boardId> <title> [--desc "..."]');
      const created = await api<any>(`/api/boards/${encodeURIComponent(boardId)}/cards`, {
        method: 'POST',
        body: JSON.stringify({
          title,
          description: flags.desc || '',
          priority: flags.priority ? Number(flags.priority) : 2,
          status: flags.status || 'todo',
        }),
      });
      console.log(JSON.stringify(created, null, 2));
      break;
    }
    case 'card:dispatch': {
      const [boardId, cardId] = positional;
      if (!boardId || !cardId) throw new Error('用法: card:dispatch <boardId> <cardId> [--node <nodeId>]');
      const out = await api<any>(`/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/dispatch`, {
        method: 'POST',
        body: JSON.stringify({
          nodeId: flags.node || undefined,
          executor: flags.executor || undefined,
        }),
      });
      console.log(JSON.stringify(out, null, 2));
      break;
    }
    case 'card:comment': {
      const [boardId, cardId, content] = positional;
      if (!boardId || !cardId || !content) throw new Error('用法: card:comment <boardId> <cardId> <message>');
      const out = await api<any>(`/api/boards/${encodeURIComponent(boardId)}/cards/${encodeURIComponent(cardId)}/comments`, {
        method: 'POST',
        body: JSON.stringify({ author: flags.author || 'CLI', content }),
      });
      console.log(JSON.stringify(out, null, 2));
      break;
    }
    case 'fleet': {
      const data = await api<any>('/api/agent-nodes');
      const nodes: any[] = Array.isArray(data) ? data : (data.nodes || []);
      console.table(nodes.map(n => ({
        id: n.id,
        name: n.name,
        status: n.status,
        model: n.live_quota?.model || n.model || '-',
        rateLimit: n.live_quota?.rateLimitPercent != null ? `${n.live_quota.rateLimitPercent}%` : '-',
        resetAt: n.live_quota?.rateLimitResetAt || '-',
      })));
      break;
    }
    case 'fleet:sync': {
      const out = await api<any>('/api/agent-nodes/sync-all-usage', { method: 'POST' });
      console.log(JSON.stringify(out, null, 2));
      break;
    }
    default:
      throw new Error(`未知命令: ${cmd} (运行 help 查看用法)`);
  }
}

main().catch((err) => {
  console.error('❌', err?.message || err);
  process.exit(1);
});
