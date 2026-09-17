import { afterEach, beforeEach, expect, it, vi } from 'vitest';

const { execMock, safetyMock } = vi.hoisted(() => ({
  execMock: vi.fn(),
  safetyMock: vi.fn(() => ({ decision: 'allow', reason: 'mock' })),
}));

vi.mock('./db/sqlite', () => ({ addCollectedItem: vi.fn(), getSetting: (_: string, fallback: any) => fallback, setSetting: vi.fn() }));
vi.mock('./safetyRules', () => ({ evaluateToolSafety: safetyMock }));
vi.mock('child_process', () => ({ exec: execMock, execSync: vi.fn() }));

import { executeMcpCall } from './mcpserver';

beforeEach(() => { execMock.mockReset(); safetyMock.mockClear(); });
afterEach(() => { vi.restoreAllMocks(); });

it('preserves the real exit code of a failed command', async () => {
  execMock.mockImplementation((_cmd: string, _opts: any, cb: Function) =>
    cb(Object.assign(new Error('Command failed'), { code: 3 }), '', 'boom'));
  const res = await executeMcpCall('execute_bash_command', { command: 'exit 3' });
  expect(res.success).toBe(true);
  expect(res.result).toContain('code: 3');
});

it('reports code 0 for a successful command', async () => {
  execMock.mockImplementation((_cmd: string, _opts: any, cb: Function) => cb(null, 'done', ''));
  const res = await executeMcpCall('execute_bash_command', { command: 'ls' });
  expect(res.result).toContain('code: 0');
});

it('marks a signal-terminated command (timeout) as failed, not code 0', async () => {
  // child_process.exec kills on timeout: error.code is null, error.signal='SIGTERM'
  execMock.mockImplementation((_cmd: string, _opts: any, cb: Function) =>
    cb(Object.assign(new Error('killed'), { code: null, signal: 'SIGTERM' }), '', ''));
  const res = await executeMcpCall('execute_bash_command', { command: 'sleep 100' });
  expect(res.result).not.toContain('code: 0');
  expect(res.result).toContain('SIGTERM');
}, 15000);
