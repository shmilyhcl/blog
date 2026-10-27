import { describe, it, expect, vi, beforeEach } from 'vitest';

const settingsState = vi.hoisted(() => ({
  values: {} as Record<string, string>,
}));

vi.mock('../db/sqlite', () => ({
  getRun: vi.fn(),
  updateRun: vi.fn(),
  createLog: vi.fn(),
  getSetting: vi.fn((key: string, def: string) =>
    key in settingsState.values ? settingsState.values[key] : def),
}));

vi.mock('../agent/metrics', () => ({ trackRunOutcome: vi.fn() }));
vi.mock('../safetyRules', () => ({ findDangerousMarkers: vi.fn(() => []) }));

import {
  parseCustomExecutors,
  buildGenericAgentCommand,
  resolveDockerIsolation,
  isRegisteredExecutor,
} from './agentExecutors';

describe('parseCustomExecutors', () => {
  it('returns empty for empty/invalid JSON without throwing', () => {
    expect(parseCustomExecutors(undefined)).toEqual([]);
    expect(parseCustomExecutors('')).toEqual([]);
    expect(parseCustomExecutors('not json')).toEqual([]);
    expect(parseCustomExecutors('{"id":"x"}')).toEqual([]); // not an array
  });

  it('registers valid custom executors with command tokens split', () => {
    const specs = parseCustomExecutors(JSON.stringify([
      { id: 'gemini', name: 'Gemini CLI', command: 'gemini --prompt-stdin', args: '-v', description: '自定义' },
    ]));
    expect(specs).toHaveLength(1);
    expect(specs[0]).toMatchObject({
      id: 'gemini',
      name: 'Gemini CLI',
      binary: 'gemini',
      defaultArgs: '--prompt-stdin -v',
      custom: true,
      description: '自定义',
    });
  });

  it('rejects invalid ids, collisions with built-ins and missing commands', () => {
    const specs = parseCustomExecutors(JSON.stringify([
      { id: 'Bad Id!', command: 'x' },      // invalid charset
      { id: 'claude', command: 'my-claude' }, // built-in collision
      { id: 'ok-id', command: '' },          // no command
      { id: 'dupe', command: 'a' },
      { id: 'dupe', command: 'b' },          // duplicate id — second dropped
    ]));
    expect(specs.map(s => s.id)).toEqual(['dupe']);
  });
});

describe('isRegisteredExecutor', () => {
  beforeEach(() => { settingsState.values = {}; });

  it('accepts built-ins and settings-registered customs, rejects unknown ids', () => {
    settingsState.values.custom_agent_executors = JSON.stringify([
      { id: 'gemini', command: 'gemini' },
    ]);
    expect(isRegisteredExecutor('claude')).toBe(true);
    expect(isRegisteredExecutor('codex')).toBe(true);
    expect(isRegisteredExecutor('gemini')).toBe(true);
    expect(isRegisteredExecutor('nope')).toBe(false);
    expect(isRegisteredExecutor('')).toBe(false);
  });
});

describe('buildGenericAgentCommand (docker isolation)', () => {
  const noDocker = { image: '', extraArgs: [] as string[] };

  it('runs the CLI directly when no docker image is configured', () => {
    const cmd = buildGenericAgentCommand('codex', ['exec', '-'], { workingDir: '/tmp/w', docker: noDocker });
    expect(cmd).toEqual({ command: 'codex', argv: ['exec', '-'], isolated: false });
  });

  it('runs on the host when there is no workingDir to mount', () => {
    const cmd = buildGenericAgentCommand('codex', ['exec', '-'], { workingDir: undefined, docker: { image: 'node:22', extraArgs: [] } });
    expect(cmd.isolated).toBe(false);
    expect(cmd.command).toBe('codex');
  });

  it('wraps the CLI in docker run with a /workspace mount, uid mapping and extra args', () => {
    const cmd = buildGenericAgentCommand('codex', ['exec', '-'], {
      workingDir: '/tmp/w',
      docker: { image: 'my-agents:latest', extraArgs: ['-e', 'OPENAI_API_KEY', '--network=none'] },
    });
    expect(cmd.isolated).toBe(true);
    expect(cmd.command).toBe('docker');
    expect(cmd.argv[0]).toBe('run');
    expect(cmd.argv).toContain('--rm');
    expect(cmd.argv).toContain('-i');
    expect(cmd.argv).toContain('-v');
    expect(cmd.argv).toContain('/tmp/w:/workspace');
    expect(cmd.argv).toContain('-w');
    expect(cmd.argv).toContain('/workspace');
    expect(cmd.argv).toContain('-e');
    expect(cmd.argv).toContain('OPENAI_API_KEY');
    // current uid:gid mapped so container writes stay owned by the host user
    const uid = process.getuid?.();
    const gid = process.getgid?.();
    if (uid !== undefined && gid !== undefined) {
      expect(cmd.argv).toContain(`--user`);
      expect(cmd.argv).toContain(`${uid}:${gid}`);
    }
    // image then binary then args come last, in order
    const imgIdx = cmd.argv.indexOf('my-agents:latest');
    expect(cmd.argv.slice(imgIdx)).toEqual(['my-agents:latest', 'codex', 'exec', '-']);
  });
});

describe('resolveDockerIsolation', () => {
  beforeEach(() => {
    settingsState.values = {};
    delete process.env.DISPATCH_DOCKER_IMAGE;
    delete process.env.DISPATCH_DOCKER_EXTRA_ARGS;
  });

  it('prefers settings and falls back to env vars', () => {
    expect(resolveDockerIsolation()).toEqual({ image: '', extraArgs: [] });

    process.env.DISPATCH_DOCKER_IMAGE = 'env-image:1';
    process.env.DISPATCH_DOCKER_EXTRA_ARGS = '--network none';
    expect(resolveDockerIsolation()).toEqual({ image: 'env-image:1', extraArgs: ['--network', 'none'] });

    settingsState.values.dispatch_docker_image = 'settings-image:2';
    settingsState.values.dispatch_docker_extra_args = '-e K=V';
    expect(resolveDockerIsolation()).toEqual({ image: 'settings-image:2', extraArgs: ['-e', 'K=V'] });
  });
});
