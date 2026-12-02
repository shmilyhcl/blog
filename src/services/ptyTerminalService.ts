/**
 * Lightweight Web PTY Terminal Service (Orca-inspired):
 * Exposes `/ws/terminal` WebSocket endpoint backed by `node-pty`, scoped to
 * a board card's worktree/workingDir and protected by single-user AUTH_TOKEN.
 */
import fs from 'fs';
import path from 'path';
import type { Server as HttpServer, IncomingMessage } from 'http';
import { WebSocketServer, WebSocket } from 'ws';
import * as pty from 'node-pty';
import { isRequestAuthenticated } from './authService';
import { getBoard, getCard } from '../db/sqlite';

const activePtys = new Set<pty.IPty>();

function ensureNodePtySpawnHelperExecutable(): void {
  if (process.platform !== 'darwin') return;
  try {
    const prebuildsDir = path.join(process.cwd(), 'node_modules', 'node-pty', 'prebuilds');
    for (const archDir of ['darwin-arm64', 'darwin-x64']) {
      const helper = path.join(prebuildsDir, archDir, 'spawn-helper');
      if (fs.existsSync(helper)) {
        const st = fs.statSync(helper);
        if ((st.mode & 0o111) === 0) {
          fs.chmodSync(helper, st.mode | 0o755);
        }
      }
    }
  } catch { /* best effort */ }
}

function resolveTerminalCwd(boardId?: string | null, cardId?: string | null, requestedCwd?: string | null): string {
  const candidates: Array<string | undefined | null> = [];
  if (requestedCwd) candidates.push(requestedCwd);
  if (cardId) {
    const card = getCard(cardId);
    if (card) {
      candidates.push((card as any).worktree_path);
      if (!boardId && card.board_id) boardId = card.board_id;
    }
  }
  if (boardId) {
    const board = getBoard(boardId);
    if (board) candidates.push(board.workingDir);
  }
  candidates.push(process.cwd());

  for (const dir of candidates) {
    if (!dir) continue;
    try {
      const resolved = path.resolve(dir);
      if (fs.existsSync(resolved) && fs.statSync(resolved).isDirectory()) {
        return resolved;
      }
    } catch { /* try next */ }
  }
  return process.cwd();
}

export function attachTerminalWebSocket(httpServer: HttpServer): void {
  const wss = new WebSocketServer({ noServer: true });

  httpServer.on('upgrade', (req: IncomingMessage, socket, head) => {
    const rawUrl = req.url || '/';
    let parsed: URL;
    try {
      parsed = new URL(rawUrl, 'http://127.0.0.1');
    } catch {
      return;
    }

    if (parsed.pathname !== '/ws/terminal') {
      // Leave Vite HMR or other upgrade handlers alone
      return;
    }

    const authShim: any = {
      headers: req.headers,
      query: Object.fromEntries(parsed.searchParams.entries()),
    };
    if (!isRequestAuthenticated(authShim)) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      const boardId = parsed.searchParams.get('boardId');
      const cardId = parsed.searchParams.get('cardId');
      const requestedCwd = parsed.searchParams.get('cwd');
      const cols = Math.max(20, Math.min(300, Number(parsed.searchParams.get('cols')) || 100));
      const rows = Math.max(10, Math.min(120, Number(parsed.searchParams.get('rows')) || 28));

      const cwd = resolveTerminalCwd(boardId, cardId, requestedCwd);
      const shell = process.env.SHELL || (process.platform === 'win32' ? 'powershell.exe' : '/bin/zsh');
      ensureNodePtySpawnHelperExecutable();

      let ptyProc: pty.IPty;
      try {
        ptyProc = pty.spawn(shell, [], {
          name: 'xterm-256color',
          cols,
          rows,
          cwd,
          env: {
            ...process.env,
            TERM: 'xterm-256color',
            COLORTERM: 'truecolor',
          } as Record<string, string>,
        });
      } catch (err: any) {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'error', message: err?.message || '无法启动 PTY 终端' }));
          ws.close();
        }
        return;
      }

      activePtys.add(ptyProc);

      if (ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ type: 'ready', cwd, shell }));
      }

      const dataDisposable = ptyProc.onData((data) => {
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'output', data }));
        }
      });

      const exitDisposable = ptyProc.onExit(({ exitCode, signal }) => {
        activePtys.delete(ptyProc);
        if (ws.readyState === WebSocket.OPEN) {
          ws.send(JSON.stringify({ type: 'exit', exitCode, signal }));
          ws.close();
        }
      });

      ws.on('message', (raw) => {
        try {
          const msg = JSON.parse(String(raw));
          if (msg?.type === 'input' && typeof msg.data === 'string') {
            ptyProc.write(msg.data);
          } else if (msg?.type === 'resize') {
            const nextCols = Math.max(20, Math.min(300, Number(msg.cols) || cols));
            const nextRows = Math.max(10, Math.min(120, Number(msg.rows) || rows));
            ptyProc.resize(nextCols, nextRows);
          }
        } catch { /* ignore malformed frame */ }
      });

      ws.on('close', () => {
        dataDisposable.dispose();
        exitDisposable.dispose();
        activePtys.delete(ptyProc);
        try {
          ptyProc.kill();
        } catch { /* already exited */ }
      });
    });
  });
}

export function closeAllPtySessions(): void {
  for (const p of Array.from(activePtys)) {
    try { p.kill(); } catch { /* ignore */ }
    activePtys.delete(p);
  }
}
