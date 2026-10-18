import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

// Guided setup for source presets, exercised with harmless real commands:
// `sh` proves install detection, `true` proves the auth check, and an `echo`
// proves the login session captures a URL and renders a QR — no network, no
// real Feishu CLI required.

let presets: typeof import('./sourcePresets');
let sqlite: any;
let tmpDir: string;

const FAKE_PRESET = {
  binary: 'sh',
  installCommand: 'echo installed',
  authLoginCommand: 'echo "请扫码: https://auth.example.com/login?code=abc123"',
  authStatusCommand: 'true',
  fetchCommandTemplate: 'fake-cli tasks --json',
  updateCommandTemplate: 'fake-cli update {ref} --status {status}',
};

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'source-presets-'));
  process.env.DB_PATH = path.join(tmpDir, 'test.db');
  vi.resetModules();
  sqlite = await import('../db/sqlite');
  sqlite.initDb();
  presets = await import('./sourcePresets');
});

afterAll(() => {
  try { sqlite?.db?.close?.(); } catch {}
  fs.rmSync(tmpDir, { recursive: true, force: true });
  delete process.env.DB_PATH;
  vi.resetModules();
});

beforeEach(() => {
  presets.clearPresetStatusCache();
  sqlite.setSetting('sourcePreset_feishu', JSON.stringify(FAKE_PRESET));
});

describe('preset overrides & status detection', () => {
  it('merges user overrides over the built-in feishu preset', () => {
    const p = presets.getPreset('feishu');
    expect(p).not.toBeNull();
    expect(p!.binary).toBe('sh');
    expect(p!.name).toContain('飞书');
    expect(p!.installCommand).toBe('echo installed');
  });

  it('reports installed+authed when binary exists and status command exits 0', () => {
    const status = presets.getPresetStatus('feishu', true);
    expect(status.installed).toBe(true);
    expect(status.authed).toBe(true);
  });

  it('falls back to defaults when the override setting is corrupt', () => {
    sqlite.setSetting('sourcePreset_feishu', '{not json');
    const p = presets.getPreset('feishu');
    expect(p!.binary).toBe('feishu-cli'); // built-in default restored
    // restore for later tests
    sqlite.setSetting('sourcePreset_feishu', JSON.stringify(FAKE_PRESET));
  });

  it('provides built-in GitHub Issues preset with valid defaults', () => {
    const p = presets.getPreset('github');
    expect(p).not.toBeNull();
    expect(p!.id).toBe('github');
    expect(p!.name).toContain('GitHub');
    expect(p!.binary).toBe('gh');
    expect(p!.fetchCommandTemplate).toContain('gh issue list');
    expect(p!.updateCommandTemplate).toContain('gh issue comment');
  });
});

describe('extractAuthUrl', () => {
  it('extracts the first URL and trims trailing CJK punctuation', () => {
    const url = presets.extractAuthUrl('请扫码: https://auth.example.com/login?code=1）。谢谢');
    expect(url).toBe('https://auth.example.com/login?code=1');
  });
  it('returns null when no URL is printed', () => {
    expect(presets.extractAuthUrl('no url here')).toBeNull();
  });
});

describe('auth login session (echo login command)', () => {
  it('captures the auth URL, renders a QR, and finishes done', async () => {
    const started = presets.startAuthSession('feishu');
    expect('error' in started).toBe(false);
    const session = started as any;

    // echo exits immediately — wait for the exit to settle.
    for (let i = 0; i < 50 && session.status === 'pending'; i++) {
      await new Promise(r => setTimeout(r, 100));
    }
    expect(session.status).toBe('done');
    expect(session.exitCode).toBe(0);

    const fetched = await presets.getAuthSession(session.id);
    expect(fetched).not.toBeNull();
    expect(fetched!.authUrl).toBe('https://auth.example.com/login?code=abc123');
    // QR rendered server-side from the URL as a browser-safe PNG data URL.
    expect(fetched!.qrDataUrl).toBeTruthy();
    expect(fetched!.qrDataUrl).toMatch(/^data:image\/png;base64,/);
  });

  it('reuses the pending session instead of spawning twice', async () => {
    sqlite.setSetting('sourcePreset_feishu', JSON.stringify({
      ...FAKE_PRESET,
      authLoginCommand: 'sleep 5; echo https://auth.example.com/slow',
    }));
    const first = presets.startAuthSession('feishu');
    const second = presets.startAuthSession('feishu');
    expect('error' in first).toBe(false);
    expect('error' in second).toBe(false);
    expect((second as any).id).toBe((first as any).id);
    presets.cancelAuthSession((first as any).id);
  });
});

describe('create source from preset', () => {
  it('creates a CLI source carrying the preset templates', () => {
    sqlite.db.exec('DELETE FROM boards');
    const boardId = sqlite.createBoard({ title: 'B', agent_type: 'claude-developer' });
    const sourceId = presets.createSourceFromPreset('feishu', boardId, { autoImport: true });
    expect(typeof sourceId).toBe('string');
    const source = sqlite.getTaskSource(sourceId as string);
    expect(source.type).toBe('cli');
    expect(source.config.fetchCommand).toBe('fake-cli tasks --json');
    expect(source.config.preset).toBe('feishu');
    expect(source.auto_import).toBe(1);
  });
});
