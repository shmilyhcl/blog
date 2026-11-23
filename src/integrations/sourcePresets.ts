/**
 * Source presets — guided setup for known external task CLIs (Feishu first).
 *
 * A preset describes how to install a CLI, how its login works (a command
 * that prints an auth URL / QR while waiting for the scan), and the default
 * fetch/update commands the resulting data source uses. Everything is
 * overridable via the `sourcePreset_<id>` system setting so users can adapt
 * the wizard to their exact CLI flavor without code changes.
 */
import { spawn } from 'child_process';
import QRCode from 'qrcode';
import { execSync } from 'child_process';
import { getSetting, createTaskSource } from '../db/sqlite';

export interface SourcePreset {
  id: string;
  name: string;
  binary: string;
  installCommand: string;
  /** Login command — expected to print an auth URL (or ASCII QR) and exit when the scan completes. */
  authLoginCommand: string;
  /** Exit 0 ⇒ already authorized. */
  authStatusCommand: string;
  fetchCommandTemplate: string;
  updateCommandTemplate: string;
  docsUrl?: string;
  hint?: string;
}

const DEFAULT_PRESETS: SourcePreset[] = [
  {
    id: 'feishu',
    name: '飞书任务（Feishu / Lark）',
    binary: 'feishu-cli',
    installCommand: 'npm install -g feishu-cli',
    authLoginCommand: 'feishu-cli auth login',
    authStatusCommand: 'feishu-cli auth status',
    fetchCommandTemplate: 'feishu-cli task list --json',
    updateCommandTemplate: 'feishu-cli task update {ref} --status {status} --note "{summary}"',
    hint: '命令按社区 feishu-cli 约定给出；若你使用的 CLI 不同，可在系统设置 sourcePreset_feishu 覆盖任意字段。',
  },
  {
    id: 'github',
    name: 'GitHub Issues',
    binary: 'gh',
    installCommand: 'brew install gh',
    authLoginCommand: 'gh auth login --web',
    authStatusCommand: 'gh auth status',
    fetchCommandTemplate: `gh issue list --limit 30 --json number,title,body,url,state --jq '[.[] | {ref: ("#" + (.number|tostring)), title: .title, description: .body, url: .url, status: (if .state == "CLOSED" then "done" else "todo" end)}]'`,
    updateCommandTemplate: `gh issue comment {ref} --body "【Agent 状态更新】{status}: {summary}"`,
    hint: '使用官方 GitHub CLI (gh) 导入当前仓库的 Issues，完成时自动回写 Issue 评论。可在系统设置 sourcePreset_github 覆盖。',
    docsUrl: 'https://cli.github.com',
  },
];

/** Merge user overrides (setting `sourcePreset_<id>` JSON) over the defaults. */
export function getPreset(presetId: string): SourcePreset | null {
  const base = DEFAULT_PRESETS.find(p => p.id === presetId);
  if (!base) return null;
  try {
    const override = getSetting(`sourcePreset_${presetId}`, '');
    if (override) {
      const o = JSON.parse(override);
      return { ...base, ...Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined && v !== null && v !== '')) };
    }
  } catch { /* corrupt override — use defaults */ }
  return { ...base };
}

export function listPresets(): SourcePreset[] {
  return DEFAULT_PRESETS.map(p => getPreset(p.id)!).filter(Boolean);
}

// ─── Status detection (installed / authed) with a small cache ──────────────

export interface PresetStatus {
  installed: boolean;
  authed: boolean;
  error?: string;
}

const statusCache = new Map<string, { at: number; status: PresetStatus }>();
const STATUS_CACHE_MS = 5000;

function commandExists(binary: string): boolean {
  try {
    execSync(`which ${JSON.stringify(binary)}`, { encoding: 'utf8', timeout: 5000, stdio: 'pipe' });
    return true;
  } catch {
    return false;
  }
}

export function getPresetStatus(presetId: string, force = false): PresetStatus {
  const cached = statusCache.get(presetId);
  if (!force && cached && Date.now() - cached.at < STATUS_CACHE_MS) return cached.status;

  let status: PresetStatus = { installed: false, authed: false };
  try {
    const preset = getPreset(presetId);
    if (!preset) {
      status = { installed: false, authed: false, error: '未知预设' };
    } else if (!commandExists(preset.binary)) {
      status = { installed: false, authed: false };
    } else {
      status = { installed: true, authed: false };
      try {
        const out = execSync(preset.authStatusCommand, { encoding: 'utf8', timeout: 15_000, stdio: 'pipe' });
        try {
          const parsed = JSON.parse(out);
          if (parsed && typeof parsed === 'object' && parsed.identities) {
            if (parsed.identities.user) {
              const userAvailable = Boolean(parsed.identities.user.available);
              status.authed = userAvailable;
              if (!userAvailable) {
                status.error = parsed.identities.user.message || '飞书用户凭证已过期，请重新登录授权';
              }
            } else {
              status.authed = true;
            }
          } else {
            status.authed = true;
          }
        } catch {
          status.authed = true;
        }
      } catch (e: any) {
        // Non-zero exit = not authorized (normal); other failures surface the message.
        const msg = String(e?.message || '');
        if (!msg.includes('Command failed')) status.error = msg.slice(0, 200);
      }
    }
  } catch (e: any) {
    status = { installed: false, authed: false, error: String(e?.message || e).slice(0, 200) };
  }
  statusCache.set(presetId, { at: Date.now(), status });
  return status;
}

export function clearPresetStatusCache(presetId?: string): void {
  if (presetId) statusCache.delete(presetId);
  else statusCache.clear();
}

// ─── Auth login session (async: QR must render while the CLI waits) ────────

export interface AuthSession {
  id: string;
  presetId: string;
  status: 'pending' | 'done' | 'failed' | 'timeout' | 'cancelled';
  output: string;
  exitCode: number | null;
  startedAt: number;
  finishedAt: number | null;
  child?: ReturnType<typeof spawn>;
  /** PNG data-URL rendered from the auth URL — browser-safe QR. */
  qrDataUrl?: string;
  authUrl?: string;
}

const authSessions = new Map<string, AuthSession>();
const AUTH_TIMEOUT_MS = 300_000; // CLIs typically time the login themselves; hard cap 5 min

/** Extract the first http(s) URL printed by the login command. */
export function extractAuthUrl(output: string): string | null {
  const m = output.match(/https?:\/\/[^\s"'<>）)]+/);
  return m ? m[0] : null;
}

function findPresetSession(presetId: string): AuthSession | undefined {
  for (const s of authSessions.values()) {
    if (s.presetId === presetId && s.status === 'pending') return s;
  }
  return undefined;
}

export function startAuthSession(presetId: string): AuthSession | { error: string } {
  const preset = getPreset(presetId);
  if (!preset) return { error: '未知预设' };
  const existing = findPresetSession(presetId);
  if (existing) return existing; // one login at a time per preset

  const session: AuthSession = {
    id: `auth-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    presetId,
    status: 'pending',
    output: '',
    exitCode: null,
    startedAt: Date.now(),
    finishedAt: null,
  };
  try {
    const child = spawn(preset.authLoginCommand, { shell: true, stdio: ['ignore', 'pipe', 'pipe'] });
    session.child = child;
    child.stdout?.on('data', (c: Buffer) => { session.output += c.toString(); });
    child.stderr?.on('data', (c: Buffer) => { session.output += c.toString(); });
    child.on('error', (err: Error) => {
      session.output += `\n[spawn error] ${err.message}`;
      session.status = 'failed';
      session.finishedAt = Date.now();
    });
    child.on('exit', (code) => {
      session.exitCode = code;
      session.status = code === 0 ? 'done' : 'failed';
      session.finishedAt = Date.now();
      clearPresetStatusCache(presetId); // auth state may have changed
    });
    const timer = setTimeout(() => {
      if (session.status === 'pending') {
        session.status = 'timeout';
        session.finishedAt = Date.now();
        try { child.kill('SIGTERM'); } catch { /* already gone */ }
      }
    }, AUTH_TIMEOUT_MS);
    timer.unref?.();
  } catch (e: any) {
    session.status = 'failed';
    session.output = String(e?.message || e);
    session.finishedAt = Date.now();
  }
  authSessions.set(session.id, session);
  return session;
}

/** Build the QR payload for a session: prefer the extracted auth URL. */
async function sessionQr(session: AuthSession): Promise<{ authUrl: string | null; qrDataUrl: string | null }> {
  const url = extractAuthUrl(session.output);
  if (!url) return { authUrl: null, qrDataUrl: null };
  if (session.authUrl === url && session.qrDataUrl) return { authUrl: url, qrDataUrl: session.qrDataUrl };
  try {
    // PNG data-URL rather than terminal ASCII (ANSI codes don't render in a browser).
    const dataUrl = await QRCode.toDataURL(url, { margin: 1, width: 180, errorCorrectionLevel: 'L' });
    session.authUrl = url;
    session.qrDataUrl = dataUrl;
    return { authUrl: url, qrDataUrl: dataUrl };
  } catch {
    session.authUrl = url;
    return { authUrl: url, qrDataUrl: null };
  }
}

export async function getAuthSession(sessionId: string): Promise<AuthSession | null> {
  const session = authSessions.get(sessionId);
  if (!session) return null;
  if (session.output && !session.qrDataUrl) {
    const { authUrl, qrDataUrl } = await sessionQr(session);
    session.authUrl = authUrl || session.authUrl;
    session.qrDataUrl = qrDataUrl || session.qrDataUrl;
  }
  return session;
}

export function cancelAuthSession(sessionId: string): boolean {
  const session = authSessions.get(sessionId);
  if (!session || session.status !== 'pending') return false;
  session.status = 'cancelled';
  session.finishedAt = Date.now();
  try { session.child?.kill('SIGTERM'); } catch { /* already gone */ }
  clearPresetStatusCache(session.presetId);
  return true;
}

/** Run the preset install command synchronously (caller shows a spinner). */
export function runPresetInstall(presetId: string): { ok: boolean; output: string } {
  const preset = getPreset(presetId);
  if (!preset) return { ok: false, output: '未知预设' };
  try {
    const out = execSync(preset.installCommand, {
      encoding: 'utf8', timeout: 600_000, stdio: 'pipe', env: { ...process.env, FORCE_COLOR: '0' },
    });
    clearPresetStatusCache(presetId);
    return { ok: true, output: String(out || '').slice(-3000) };
  } catch (e: any) {
    const out = String(e?.stdout || '') + String(e?.stderr || '') + String(e?.message || '');
    clearPresetStatusCache(presetId);
    return { ok: false, output: out.slice(-3000) };
  }
}

/** Create a CLI data source from the preset's command templates. */
export function createSourceFromPreset(presetId: string, boardId: string, opts?: {
  autoImport?: boolean; pollIntervalSec?: number;
}): string | { error: string } {
  const preset = getPreset(presetId);
  if (!preset) return { error: '未知预设' };
  return createTaskSource({
    board_id: boardId,
    name: preset.name,
    type: 'cli',
    config: {
      fetchCommand: preset.fetchCommandTemplate,
      updateCommandTemplate: preset.updateCommandTemplate,
      preset: presetId,
    },
    auto_import: opts?.autoImport,
    poll_interval_sec: opts?.pollIntervalSec,
  });
}
