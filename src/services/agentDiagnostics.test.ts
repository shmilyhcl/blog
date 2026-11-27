import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { classifyAgentError, diagnoseNodeLastError, isSoftFailureOutput } from './agentDiagnostics';
import { preflightCheckNodeForWorkDir } from './agentFleetService';

describe('agentDiagnostics', () => {
  it('classifies CodeArts folder trust errors without taking the node offline', () => {
    const d = classifyAgentError('文件夹未被信任: /tmp/demo', 'codearts', { workingDir: '/tmp/demo' });
    expect(d.category).toBe('trust_permission');
    expect(d.recommendedStatus).toBe('online');
    expect(d.hint).toContain('/tmp/demo');
    expect(isSoftFailureOutput('codearts', '文件夹未被信任: /tmp/demo')).toBe(true);
  });

  it('classifies CodeArts AK/SK auth failure as offline auth error and soft failure', () => {
    const out = '认证失败，没有设置环境变量CODEARTS_CLI_AK/CODEARTS_CLI_SK';
    expect(isSoftFailureOutput('codearts', out)).toBe(true);
    const d = classifyAgentError(out, 'codearts');
    expect(d.category).toBe('auth');
    expect(d.recommendedStatus).toBe('offline');
    expect(d.hint).toContain('CODEARTS_CLI_AK');
  });

  it('classifies quota / 429 errors as quota_exhausted', () => {
    const d = classifyAgentError('HTTP 429: insufficient_user_quota remaining $0.0001', 'claude');
    expect(d.category).toBe('quota');
    expect(d.recommendedStatus).toBe('quota_exhausted');
  });

  it('classifies Codex 401 token expiry with codex login fix', () => {
    const d = classifyAgentError('401 Unauthorized: Failed to refresh token', 'codex');
    expect(d.category).toBe('auth');
    expect(d.recommendedStatus).toBe('offline');
    expect(d.hint).toContain('codex logout && codex login');
  });

  it('classifies SSH connection timeout as network_ssh', () => {
    const d = classifyAgentError('SSH 连接失败: timed out', 'claude', { host: 'shmily@172.30.0.137' });
    expect(d.category).toBe('network_ssh');
    expect(d.recommendedStatus).toBe('offline');
  });

  it('classifies runtime cap without degrading node status', () => {
    const d = classifyAgentError('Failed: Reached MAX chat execution limit (30 iterations)', 'claude');
    expect(d.category).toBe('runtime_limit');
    expect(d.recommendedStatus).toBe('online');
  });

  it('returns null diagnoseNodeLastError when last_error is empty', () => {
    expect(diagnoseNodeLastError(null, 'claude')).toBeNull();
    expect(diagnoseNodeLastError('', 'claude')).toBeNull();
  });

  it('preflightCheckNodeForWorkDir blocks CodeArts on untrusted folder and allows trusted subfolder', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'codearts-preflight-'));
    const settingsFile = path.join(tmpDir, 'settings.json');
    fs.writeFileSync(settingsFile, JSON.stringify({ security: { trustedFolders: ['/trusted/workspace'] } }));
    const prevAk = process.env.CODEARTS_CLI_AK;
    const prevSk = process.env.CODEARTS_CLI_SK;
    process.env.CODEARTS_CLI_AK = 'ak_test';
    process.env.CODEARTS_CLI_SK = 'sk_test';
    const fakeNode: any = {
      id: 'node_codearts_local',
      name: 'CodeArts CLI (本机)',
      transport: 'local',
      executor: 'codearts',
      command_override: null,
      status: 'online',
    };
    try {
      const blocked = preflightCheckNodeForWorkDir(fakeNode, '/untrusted/project', { codeartsSettingsPath: settingsFile });
      expect(blocked.ok).toBe(false);
      expect(blocked.reason).toContain('尚未信任目录');

      const allowed = preflightCheckNodeForWorkDir(fakeNode, '/trusted/workspace/sub-app', { codeartsSettingsPath: settingsFile });
      expect(allowed.ok).toBe(true);
    } finally {
      if (prevAk === undefined) delete process.env.CODEARTS_CLI_AK; else process.env.CODEARTS_CLI_AK = prevAk;
      if (prevSk === undefined) delete process.env.CODEARTS_CLI_SK; else process.env.CODEARTS_CLI_SK = prevSk;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
