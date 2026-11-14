/**
 * Deploy Matrix (部署矩阵) — after a card passes acceptance, run each of its
 * `deploy_targets` on its own machine (local spawn or SSH remote), record
 * per-target results as a card comment and notify Feishu.
 *
 * Plain command execution only — no LLM involved ("能用代码判断的不交给模型").
 * The acceptance gate / manual trigger acts as the approval step; auto-run
 * after settlement only happens when `deploy_requires_approval` = '0'.
 */
import { spawn } from 'child_process';
import { getAgentNode, addCardComment, addFleetEvent } from '../db/sqlite';
import { notifyFeishu } from '../integrations/notify';
import type { Card } from '../types';

export interface DeployTargetResult {
  node_id: string;
  node_name: string;
  command: string;
  success: boolean;
  output: string;
  durationMs: number;
}

export interface DeployTargetInput {
  node_id: string;
  working_dir?: string | null;
  command?: string | null;
  /** 部署后健康检查：命令成功后执行，失败则整个目标判失败（防"命令绿了服务挂了"）。 */
  check?: string | null;
}

interface CommandOutcome {
  exitCode: number | null;
  output: string;
}

function runCommand(
  command: string,
  argv: string[],
  cwd: string,
  timeoutSec: number
): Promise<CommandOutcome> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn(command, argv, { cwd, env: { ...process.env, FORCE_COLOR: '0', CI: '1' }, stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (e: any) {
      resolve({ exitCode: -1, output: `启动失败: ${e?.message || e}` });
      return;
    }
    let settled = false;
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGTERM'); } catch { /* already dead */ }
      setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already dead */ } }, 5000).unref?.();
    }, Math.max(timeoutSec, 10) * 1000);
    timer.unref?.();
    const settle = (exitCode: number | null, customOutput?: string) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({
        exitCode,
        output: (customOutput !== undefined ? customOutput : stdout + (stderr ? `\n[stderr]\n${stderr}` : '')).trim().slice(-4000),
      });
    };
    child.stdout.on('data', (c: Buffer) => { stdout += c.toString(); });
    child.stderr.on('data', (c: Buffer) => { stderr += c.toString(); });
    child.on('error', (err: Error) => settle(-1, (!stdout && !stderr) ? `无法执行 ${command}: ${err.message}` : stdout + stderr));
    child.on('exit', (code) => settle(code));
  });
}

/**
 * Execute every deploy target of a card sequentially. Never throws — each
 * failed target is captured as a result entry.
 */
export async function executeDeployTargets(
  card: Card,
  fallbackLocalDir?: string | null,
  opts?: { author?: string }
): Promise<DeployTargetResult[]> {
  const targets: DeployTargetInput[] = Array.isArray(card.deploy_targets) ? card.deploy_targets : [];
  const results: DeployTargetResult[] = [];

  for (const target of targets) {
    const node = target.node_id ? getAgentNode(target.node_id) : undefined;
    const command = (target.command || card.deploy_command || '').trim();
    const started = Date.now();

    if (!node) {
      results.push({
        node_id: target.node_id, node_name: target.node_id || '(未指定节点)',
        command: command || '(空)', success: false,
        output: '部署目标引用的节点不存在或已注销', durationMs: 0,
      });
      continue;
    }
    if (!command) {
      results.push({
        node_id: node.id, node_name: node.name, command: '(空)', success: false,
        output: '未配置部署命令（target.command 与卡片 deploy_command 均为空）', durationMs: 0,
      });
      continue;
    }

    let outcome: CommandOutcome;
    if (node.transport === 'ssh') {
      if (!node.host) {
        results.push({ node_id: node.id, node_name: node.name, command, success: false, output: 'SSH 节点未配置 host', durationMs: 0 });
        continue;
      }
      const dir = (target.working_dir || node.remote_working_dir || '.').trim();
      const argv: string[] = [
        '-o', 'BatchMode=yes',
        '-o', 'ConnectTimeout=10',
        '-o', 'StrictHostKeyChecking=accept-new',
        '-p', String(node.ssh_port || 22),
      ];
      if (node.ssh_options?.trim()) argv.push(...node.ssh_options.trim().split(/\s+/));
      argv.push(node.host, `cd ${JSON.stringify(dir)} 2>/dev/null || true; (${command})`);
      outcome = await runCommand('ssh', argv, process.cwd(), 600);
    } else {
      const dir = (target.working_dir || fallbackLocalDir || process.cwd()).trim();
      outcome = await runCommand('sh', ['-c', command], dir, 600);
    }

    let success = outcome.exitCode === 0;
    let finalOutput = outcome.output;

    // 部署后健康检查：命令成功但服务没起来是经典事故——check 失败即目标失败。
    const check = (target.check || '').trim();
    if (success && check) {
      let checkOutcome: CommandOutcome;
      if (node.transport === 'ssh') {
        const dir = (target.working_dir || node.remote_working_dir || '.').trim();
        const argv: string[] = [
          '-o', 'BatchMode=yes',
          '-o', 'ConnectTimeout=10',
          '-o', 'StrictHostKeyChecking=accept-new',
          '-p', String(node.ssh_port || 22),
        ];
        if (node.ssh_options?.trim()) argv.push(...node.ssh_options.trim().split(/\s+/));
        argv.push(node.host, `cd ${JSON.stringify(dir)} 2>/dev/null || true; (${check})`);
        checkOutcome = await runCommand('ssh', argv, process.cwd(), 60);
      } else {
        const dir = (target.working_dir || fallbackLocalDir || process.cwd()).trim();
        checkOutcome = await runCommand('sh', ['-c', check], dir, 60);
      }
      if (checkOutcome.exitCode !== 0) {
        success = false;
        finalOutput = `${finalOutput}\n[健康检查失败（exit ${checkOutcome.exitCode}）] ${checkOutcome.output.slice(-300)}`;
      }
    }

    const durationMs = Date.now() - started;
    results.push({ node_id: node.id, node_name: node.name, command, success, output: finalOutput, durationMs });
  }

  // Record results on the card (comment — visible without extra schema) + Feishu.
  const okCount = results.filter(r => r.success).length;
  const summaryLines = results.map(r =>
    `${r.success ? '✅' : '❌'} **${r.node_name}** — \`${r.command}\` (${(r.durationMs / 1000).toFixed(1)}s)${r.success ? '' : `\n  └ ${r.output.slice(-200).replace(/\n/g, '\n  ')}`}`
  );
  try {
    addCardComment(
      card.id,
      opts?.author || 'Deploy Matrix',
      `🚀 部署矩阵执行：${okCount}/${results.length} 台成功\n${summaryLines.join('\n')}`,
      'system'
    );
  } catch { /* best effort */ }
  addFleetEvent('deploy', `部署矩阵：${card.title}（${okCount}/${results.length} 成功）`, summaryLines.join('\n').slice(0, 400), card.id, card.board_id);
  void notifyFeishu(
    `部署矩阵：${card.title}`,
    [`**卡片:** ${card.title}`, `**结果:** ${okCount}/${results.length} 台成功`, ...summaryLines.map(l => l.replace(/\*\*/g, ''))],
    { success: okCount === results.length }
  );

  return results;
}
