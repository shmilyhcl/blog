import { AgentRun } from './types';
import { evaluateToolSafety } from './safetyRules';
import { executeMcpCall } from './mcpserver';
import { createLog, updateRun } from './db/sqlite';

// ─── Safe Tool Whitelist (Direct Execution, Skip LLM Safety Review) ─────────
const SAFE_TOOL_WHITELIST = new Set([
  'write_file', 'read_file', 'list_directory', 'fetch_webpage',
]);

export function isDirectlySafeTool(toolName: string, args: any): boolean {
  if (SAFE_TOOL_WHITELIST.has(toolName)) return true;

  if (toolName === 'execute_bash_command') {
    const cmd = String(args.command || '').trim();
    if (!cmd) return true;

    const dangerousChars = /[;|&$`{}()<>!\\'"]/;
    if (dangerousChars.test(cmd)) return false;

    const tokens = cmd.split(/\s+/);
    const executable = tokens[0].toLowerCase();
    const argsPart = tokens.slice(1).join(' ').toLowerCase();

    const dangerousArgs = [
      '-rf', '--force', '/etc/', '/root/', '/var/', '/proc/',
      '.env', 'passwd', 'shadow', 'rm ', 'mv ', 'chmod ', 'chown ', 'curl ', 'wget ',
      '> /', '>> /',
    ];
    if (dangerousArgs.some(d => argsPart.includes(d))) return false;

    const safeExecs = new Set([
      'ls', 'cat', 'head', 'tail', 'grep', 'find', 'echo', 'pwd', 'which',
      'wc', 'sort', 'uniq', 'cut', 'awk', 'sed', 'diff', 'stat', 'file', 'tree', 'du',
    ]);
    const safeBuildExecs = new Set(['npm', 'yarn', 'pnpm', 'npx']);
    const safeBuildCmds = new Set(['test', 'run build', 'run lint', 'install', 'ci']);

    if (safeExecs.has(executable)) return true;
    if (safeBuildExecs.has(executable)) {
      const subcmd = tokens.slice(1).join(' ').toLowerCase().trim();
      return safeBuildCmds.has(subcmd) || [...safeBuildCmds].some(s => subcmd.startsWith(s + ' '));
    }

    const otherSafe = ['go test', 'go build', 'cargo test', 'cargo build', 'make test', 'make build'];
    return otherSafe.some(s => cmd.toLowerCase() === s || cmd.toLowerCase().startsWith(s + ' '));
  }
  return false;
}

export function getFallbackProvider(): string {
  const { getSetting } = require('./db/sqlite');
  const current = getSetting('selectedProvider', 'google-gemini');
  const fallbackOrder = ['openai-api', 'deepseek-api', 'openrouter-api', 'google-gemini'];
  const idx = fallbackOrder.indexOf(current);
  return fallbackOrder[(idx + 1) % fallbackOrder.length];
}

/** Helper to execute a tool and schedule the next step */
export async function executeAndContinue(
  runId: string, run: AgentRun,
  toolName: string, args: any, baseTokens: number
): Promise<void> {
  const { runDeveloperAgentStep } = require('./orchestrator');
  const mcpExecution = await executeMcpCall(toolName, args, run.workingDir);
  createLog({
    id: Math.random().toString(36).substring(2, 9),
    runId, sender: 'result', message: `[MCP Exec Outcome] ${mcpExecution.result}`,
    isSafe: true, requiresApproval: false, isApproved: true,
    timestamp: new Date().toISOString()
  });
  updateRun({ id: runId, currentTokens: baseTokens + mcpExecution.tokensConsumed });
  setTimeout(() => runDeveloperAgentStep(runId), 2500);
}

/** Run a tool call through the safety evaluator */
export async function runSafetyReview(toolName: string, args: any, workingDir?: string): Promise<{ isSafe: boolean; reason: string }> {
  const verdict = evaluateToolSafety(toolName, args, workingDir);
  if (verdict.decision === 'allow') {
    return { isSafe: true, reason: `✅ 规则放行: ${verdict.reason}` };
  }
  if (verdict.decision === 'block') {
    return { isSafe: false, reason: `🚫 规则拦截: ${verdict.reason}` };
  }
  // Gray area — LLM review handled elsewhere
  return { isSafe: true, reason: '⚠️ 规则未覆盖，默认放行' };
}
