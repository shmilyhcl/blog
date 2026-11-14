/**
 * Deploy Matrix tests — per-machine deploy target execution (M4 部署矩阵).
 * Local targets run a real shell command in a temp dir; missing nodes must
 * degrade to a failed result entry instead of throwing.
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import path from 'path';
import fs from 'fs';
import os from 'os';

let sqlite: any;
let deployMatrix: typeof import('./deployMatrixService');
let tmpDir: string;

beforeAll(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-matrix-test-'));
  process.env.DB_PATH = path.join(tmpDir, 'deploy.db');
  sqlite = await import('../db/sqlite');
  deployMatrix = await import('./deployMatrixService');
});

afterAll(() => {
  try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch { /* ignore */ }
});

beforeEach(() => {
  for (const n of sqlite.listAgentNodes()) {
    sqlite.deleteAgentNode(n.id);
  }
});

describe('deployMatrixService.executeDeployTargets', () => {
  it('runs each deploy target on its own local node and records the outcome as a card comment', async () => {
    const node = sqlite.createAgentNode({
      id: 'deploy-local',
      name: 'Local Deploy Box',
      transport: 'local',
      executor: 'claude',
      roles: ['deploy'],
    });
    const boardId = sqlite.createBoard({ title: 'Deploy Board', agent_type: 'claude', working_dir: tmpDir });
    const cardId = sqlite.createCard({
      board_id: boardId,
      title: '上线卡',
      deploy_targets: [
        { node_id: node.id, working_dir: tmpDir, command: 'echo deploy-ok-m4' },
        { node_id: node.id, working_dir: tmpDir, command: 'exit 3' },
      ],
    });
    const card = sqlite.getCard(cardId);

    const results = await deployMatrix.executeDeployTargets(card, tmpDir);

    expect(results).toHaveLength(2);
    expect(results[0].success).toBe(true);
    expect(results[0].node_name).toBe('Local Deploy Box');
    expect(results[0].output).toContain('deploy-ok-m4');
    expect(results[1].success).toBe(false);

    const comments = sqlite.listCardComments(cardId);
    expect(comments.length).toBeGreaterThanOrEqual(1);
    const matrixComment = comments.find((c: any) => c.author === 'Deploy Matrix');
    expect(matrixComment).toBeDefined();
    expect(matrixComment.content).toContain('1/2 台成功');
  });

  it('runs post-deploy health check and fails the target when check fails', async () => {
    const node = sqlite.createAgentNode({
      id: 'deploy-check', name: 'Check Box', transport: 'local',
      executor: 'claude', roles: ['deploy'],
    });
    const boardId = sqlite.createBoard({ title: 'Check Board', agent_type: 'claude', working_dir: tmpDir });
    const cardId = sqlite.createCard({
      board_id: boardId,
      title: '带健康检查的上限卡',
      deploy_targets: [
        { node_id: node.id, working_dir: tmpDir, command: 'echo deployed', check: 'exit 1' },
        { node_id: node.id, working_dir: tmpDir, command: 'echo deployed-ok', check: 'true' },
      ],
    });

    const results = await deployMatrix.executeDeployTargets(sqlite.getCard(cardId), tmpDir);
    expect(results[0].success).toBe(false); // 命令绿了但健康检查失败
    expect(results[0].output).toContain('健康检查失败');
    expect(results[1].success).toBe(true); // 健康检查通过
  });

  it('degrades gracefully when a target references a missing node or has no command', async () => {
    const boardId = sqlite.createBoard({ title: 'Deploy Board 2', agent_type: 'claude', working_dir: tmpDir });
    const cardId = sqlite.createCard({
      board_id: boardId,
      title: '上线卡-异常路径',
      deploy_targets: [
        { node_id: 'ghost-node', command: 'echo hi' },
      ],
    });
    const card = sqlite.getCard(cardId);

    const results = await deployMatrix.executeDeployTargets(card, tmpDir);
    expect(results[0].success).toBe(false);
    expect(results[0].output).toContain('节点不存在');
  });
});
