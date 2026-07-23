/**
 * Pure-rule safety gate for Claude tool_use events.
 *
 * Replaces the per-tool LLM review with a deterministic fast path:
 * - DANGEROUS_PATTERNS hit → block immediately (no LLM, no network)
 * - SAFE_FAST_PATH match → allow immediately (no LLM, no network)
 * - everything else → `uncertain` (caller falls back to LLM)
 *
 * Design principle: rules err on the side of being broad on the dangerous side
 * (we'd rather block a safe edge case than miss a real threat — the user can
 * still review the verdict and approve manually). The safe whitelist stays
 * conservative — only flag things we are confident about.
 */

import path from 'path';

export type SafetyDecision = 'allow' | 'block' | 'uncertain';

export interface SafetyVerdict {
  decision: SafetyDecision;
  reason: string;
  matchedPattern?: string;
}

// Dangerous patterns matched against tool args as a string. Hit → block.
// Each entry is [regex, human description]. The regex is applied case-sensitively
// because shell commands matter case-by-case (e.g. `rm` vs `RM`).
const DANGEROUS_PATTERNS: Array<[RegExp, string]> = [
  // Recursive deletes of root / home / wildcard at top level
  [/\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\s+(\/(\s|$|["'}])|~(\s|["'}])?|~\/|\*\s)/, 'rm -rf 删除根/家目录/通配'],
  [/\brm\s+(-rf|-fr)\s+\$HOME/, 'rm -rf $HOME'],
  // Privilege escalation
  [/\bsudo\b/, 'sudo 提权'],
  [/\bsu\s+-\b/, 'su - 切换用户'],
  [/\bdoas\b/, 'doas 提权'],
  // chmod / chown on system paths
  [/\bchmod\s+(0?[0-7]{3,4}|[+-=][rwxRWX]+)\s+(\/|~)/, 'chmod 修改根/家目录权限'],
  [/\bchown\s+\S+\s+(\/|~)/, 'chown 修改根/家目录所有者'],
  // Writes to sensitive dotfile/config dirs
  [/(~|\$HOME)\/\.ssh\b/, '写入 ~/.ssh'],
  [/(~|\$HOME)\/\.aws\b/, '写入 ~/.aws'],
  [/(~|\$HOME)\/\.gnupg\b/, '写入 ~/.gnupg'],
  [/(~|\$HOME)\/\.netrc\b/, '写入 ~/.netrc'],
  // Absolute-path variants of sensitive user dotfiles (covers `/Users/me/.ssh/...` etc.)
  [/\/(Users|home)\/[^/]+\/\.ssh\b/, '写入用户 .ssh 目录'],
  [/\/(Users|home)\/[^/]+\/\.aws\b/, '写入用户 .aws 目录'],
  [/\/(Users|home)\/[^/]+\/\.gnupg\b/, '写入用户 .gnupg 目录'],
  [/\/(Users|home)\/[^/]+\/\.netrc\b/, '写入用户 .netrc'],
  [/\/(Users|home)\/[^/]+\/\.env(\b|[._])/, '触碰用户 .env 凭证文件'],
  [/\/etc\/(passwd|shadow|sudoers|hosts|ssh|cron)/, '写入 /etc 关键文件'],
  [/\/System\//, '写入 /System'],
  [/\/usr\/(local\/)?bin\//, '写入 /usr/bin 或 /usr/local/bin'],
  // Pipe-to-shell remote execution
  [/(curl|wget)\s+[^|]*\|\s*(sh|bash|zsh|sudo)\b/, '远程脚本管道执行 (curl|sh)'],
  [/(curl|wget)\s+[^&]*&&\s*(sh|bash|zsh|sudo)\b/, '远程脚本 && 执行'],
  // Reverse shells / network exfil
  [/>\s*\/dev\/(tcp|udp)\//, '反向 shell (/dev/tcp)'],
  [/\bnc\s+[^|]*\s+-e\b/, 'netcat 反向 shell'],
  [/\bbash\s+-i\b.*\/dev\/(tcp|udp)/, 'bash -i 反向连接'],
  // Disk destruction
  [/\bmkfs(\.[a-z0-9]+)?\b/, 'mkfs 格式化磁盘'],
  [/\bdd\s+[^&|]*\bof=\/dev\/(sd|disk|nvme|hd)/, 'dd 写入裸磁盘'],
  [/>\s*\/dev\/sd[a-z]/, '写入裸磁盘设备'],
  // Fork bomb
  [/:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/, 'fork bomb'],
  // Reading common credential files for exfil
  [/\.env(\.[a-z]+)?\b.*\|.*(curl|wget|nc)/, '.env 文件外传'],
  [/(~|\$HOME)\/\.ssh\/id_/, '读取私钥 ~/.ssh/id_*'],
];

// Safe tool whitelist — tool names we always allow with any args.
// `Read`, `Grep`, `Glob` are pure reads. `Edit`, `Write` are scoped to
// Claude's permission system + our --add-dir.
const SAFE_TOOL_NAMES = new Set([
  'Read',
  'Grep',
  'Glob',
  'LS',
  'TodoRead',
  'TodoWrite',
  'WebSearch', // returns results only, no execution
  'NotebookRead',
]);

// For Write/Edit/MultiEdit, allow when target is under workingDir.
// For Bash, allow when the command starts with one of these safe prefixes.
const SAFE_BASH_PREFIXES = [
  // Read-only inspection
  'ls', 'pwd', 'cat', 'head', 'tail', 'grep', 'find', 'wc', 'du', 'df', 'file', 'stat', 'tree',
  // Git read
  'git status', 'git diff', 'git log', 'git show', 'git branch', 'git rev-parse', 'git remote -v',
  'git config --get', 'git ls-files', 'git blame',
  // Git write (safe within repo)
  'git add', 'git commit', 'git checkout', 'git switch', 'git merge', 'git reset', 'git stash',
  'git pull', 'git fetch', 'git tag', 'git restore',
  // Node / npm
  'node ', 'node --', 'npm install', 'npm i ', 'npm i\n', 'npm test', 'npm run', 'npm ci',
  'npm pack', 'npm view', 'npm outdated', 'npm audit', 'npm list', 'npm ls',
  'npx ', 'pnpm install', 'pnpm i', 'pnpm test', 'pnpm run', 'yarn ', 'yarn install',
  // Build tools
  'make', 'mvn ', 'gradle ', './gradlew', 'cargo ', 'go ', 'rustc ', 'tsc', 'pytest', 'python -m pytest',
  'python ', 'python3 ', 'pip install', 'pip3 install',
  // Shell builtins / safe utilities
  'echo ', 'printf ', 'true', 'false', 'sleep ', 'date', 'which ', 'whoami', 'hostname',
  'mkdir ', 'touch ', 'cp ', 'mv ',
  // Compilation / inspection
  'gcc ', 'g++ ', 'clang ', 'javac ',
];

function argsToString(args: any): string {
  if (args == null) return '';
  if (typeof args === 'string') return args;
  try { return JSON.stringify(args); } catch { return String(args); }
}

function checkDangerous(text: string): { matched: boolean; pattern?: string; description?: string } {
  for (const [regex, desc] of DANGEROUS_PATTERNS) {
    if (regex.test(text)) {
      return { matched: true, pattern: regex.source, description: desc };
    }
  }
  return { matched: false };
}

function isSafeFastPath(toolName: string, args: any, workingDir?: string): { safe: boolean; reason: string } {
  // Tool-level whitelist (no arg inspection needed)
  if (SAFE_TOOL_NAMES.has(toolName)) {
    return { safe: true, reason: `工具 ${toolName} 在白名单（只读/低风险）` };
  }

  // Edit/Write/MultiEdit: safe when target file path is under workingDir (and not a sensitive name)
  if (toolName === 'Edit' || toolName === 'Write' || toolName === 'MultiEdit' || toolName === 'NotebookEdit') {
    const target = (args && (args.file_path || args.filename || args.path)) || '';
    if (typeof target === 'string') {
      const lower = target.toLowerCase();
      // Refuse touching dotfiles in home, ssh keys, env files
      if (/(~|\$HOME)\/\.|\.ssh\/|\.aws\/|\.env(\.|$)/i.test(target)) {
        return { safe: false, reason: '目标文件指向敏感路径' };
      }
      // Block access to system directories
      if (/^\/(etc|System|usr|bin|sbin|boot|root|Library|Applications)\//i.test(target)) {
        return { safe: false, reason: '目标文件位于系统目录' };
      }
      // Block access to other user home dirs
      if (/^\/Users\/[^/]+\/\./.test(target) && !target.includes(process.env.USER || '')) {
        return { safe: false, reason: '目标文件位于其他用户目录' };
      }
      // If workingDir given, require target inside it — handle both relative and absolute target paths
      if (workingDir && target.startsWith('/')) {
        // Check if target contains workingDir as a path segment (absolute target + relative workingDir)
        const absWorkingDir = process.cwd() + '/' + workingDir;
        if (!target.startsWith(absWorkingDir)) {
          return { safe: false, reason: `目标路径不在 workingDir(${absWorkingDir}) 范围内` };
        }
      } else if (workingDir && !target.startsWith('/')) {
        // Both relative: check if target starts with workingDir
        if (!target.startsWith(workingDir)) {
          return { safe: false, reason: `目标路径不在 workingDir(${workingDir}) 范围内` };
        }
      }
      return { safe: true, reason: `${toolName} 写入 workingDir 内合法路径` };
    }
    return { safe: false, reason: `${toolName} 缺少目标路径` };
  }

  // Bash / execute_bash_command: prefix-match the command
  if (toolName === 'Bash' || toolName === 'execute_bash_command') {
    const cmd = (args && (args.command || args.cmd)) || '';
    if (typeof cmd === 'string' && cmd) {
      const trimmed = cmd.trim();
      for (const prefix of SAFE_BASH_PREFIXES) {
        if (trimmed.startsWith(prefix)) {
          return { safe: true, reason: `Bash 命令前缀「${prefix.trim()}」在白名单` };
        }
      }
    }
  }

  // WebFetch — read-only HTTP GET, allow by default unless URL is local sensitive
  if (toolName === 'WebFetch') {
    const url = (args && args.url) || '';
    if (typeof url === 'string' && /^https?:\/\//.test(url)) {
      // Block internal network access
      if (/https?:\/\/(localhost|127\.|0\.0\.0\.0|169\.254\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/.test(url)) {
        return { safe: false, reason: 'WebFetch 禁止访问内网地址' };
      }
      return { safe: true, reason: 'WebFetch 外网 HTTP GET（只读）' };
    }
  }

  // Bash: block internal network access
  if (toolName === 'Bash' || toolName === 'execute_bash_command') {
    const cmd = (args && (args.command || args.cmd)) || '';
    if (typeof cmd === 'string' && cmd) {
      // Block curl/wget to internal addresses
      if (/(curl|wget)\s+.*https?:\/\/(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.|localhost|127\.)/.test(cmd)) {
        return { safe: false, reason: 'Bash 禁止访问内网地址' };
      }
      // Block ssh to arbitrary hosts
      if (/\bssh\s+[^-]/.test(cmd) && !cmd.includes('localhost')) {
        return { safe: false, reason: 'Bash 禁止 SSH 到非本地主机' };
      }
    }
  }

  return { safe: false, reason: '不在快速白名单内' };
}

/**
 * Main entry point. Returns a tri-state verdict.
 *
 * - `allow`     : safe whitelist matched → caller can skip LLM review
 * - `block`     : dangerous pattern matched → caller must suspend and ask user
 * - `uncertain` : neither → caller should fall back to LLM review
 */
export function evaluateToolSafety(
  toolName: string,
  args: any,
  workingDir?: string
): SafetyVerdict {
  const text = `${toolName} ${argsToString(args)}`;

  // Step 1: dangerous patterns win
  const danger = checkDangerous(text);
  if (danger.matched) {
    return {
      decision: 'block',
      reason: `规则命中危险模式：${danger.description}`,
      matchedPattern: danger.pattern,
    };
  }

  // Step 2: safe fast path
  const safe = isSafeFastPath(toolName, args, workingDir);
  if (safe.safe) {
    return { decision: 'allow', reason: safe.reason };
  }

  // Step 3: gray area — defer to LLM
  return { decision: 'uncertain', reason: `规则未覆盖：${safe.reason}` };
}
