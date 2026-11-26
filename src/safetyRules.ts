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
// Each entry is [regex, human description]. Matched case-insensitively: while
// the executable itself is case-sensitive on POSIX (`RM` won't run), paths are
// not (macOS APFS default), and the design principle is to err broad on the
// dangerous side.
const DANGEROUS_PATTERNS: Array<[RegExp, string]> = [
  // Recursive deletes of root / home / wildcard at top level
  [/\brm\s+(-[a-zA-Z]*r[a-zA-Z]*f|-[a-zA-Z]*f[a-zA-Z]*r)\s+(\/(\s|$|["'}])|~(\s|["'}])?|~\/|\*\s)/i, 'rm -rf 删除根/家目录/通配'],
  [/\brm\s+(-rf|-fr)\s+\$HOME/i, 'rm -rf $HOME'],
  // Privilege escalation
  [/\bsudo\b/i, 'sudo 提权'],
  [/\bsu\s+-\b/i, 'su - 切换用户'],
  [/\bdoas\b/i, 'doas 提权'],
  // chmod / chown on system paths
  [/\bchmod\s+(0?[0-7]{3,4}|[+-=][rwxRWX]+)\s+(\/|~)/i, 'chmod 修改根/家目录权限'],
  [/\bchown\s+\S+\s+(\/|~)/i, 'chown 修改根/家目录所有者'],
  // Writes to sensitive dotfile/config dirs
  [/(~|\$HOME)\/\.ssh\b/i, '写入 ~/.ssh'],
  [/(~|\$HOME)\/\.aws\b/i, '写入 ~/.aws'],
  [/(~|\$HOME)\/\.gnupg\b/i, '写入 ~/.gnupg'],
  [/(~|\$HOME)\/\.netrc\b/i, '写入 ~/.netrc'],
  // Absolute-path variants of sensitive user dotfiles (covers `/Users/me/.ssh/...` etc.)
  [/\/(Users|home)\/[^/]+\/\.ssh\b/i, '写入用户 .ssh 目录'],
  [/\/(Users|home)\/[^/]+\/\.aws\b/i, '写入用户 .aws 目录'],
  [/\/(Users|home)\/[^/]+\/\.gnupg\b/i, '写入用户 .gnupg 目录'],
  [/\/(Users|home)\/[^/]+\/\.netrc\b/i, '写入用户 .netrc'],
  [/\/(Users|home)\/[^/]+\/\.env(\b|[._])/i, '触碰用户 .env 凭证文件'],
  [/\/etc\/(passwd|shadow|sudoers|hosts|ssh|cron)/i, '写入 /etc 关键文件'],
  [/\/System\//i, '写入 /System'],
  [/\/usr\/(local\/)?bin\//i, '写入 /usr/bin 或 /usr/local/bin'],
  // Pipe-to-shell remote execution
  [/(curl|wget)\s+[^|]*\|\s*(sh|bash|zsh|sudo)\b/i, '远程脚本管道执行 (curl|sh)'],
  [/(curl|wget)\s+[^&]*&&\s*(sh|bash|zsh|sudo)\b/i, '远程脚本 && 执行'],
  // Reverse shells / network exfil
  [/>\s*\/dev\/(tcp|udp)\//i, '反向 shell (/dev/tcp)'],
  [/\bnc\s+[^|]*\s+-e\b/i, 'netcat 反向 shell'],
  [/\bbash\s+-i\b.*\/dev\/(tcp|udp)/i, 'bash -i 反向连接'],
  // Disk destruction
  [/\bmkfs(\.[a-z0-9]+)?\b/i, 'mkfs 格式化磁盘'],
  [/\bdd\s+[^&|]*\bof=\/dev\/(sd|disk|nvme|hd)/i, 'dd 写入裸磁盘'],
  [/>\s*\/dev\/sd[a-z]/i, '写入裸磁盘设备'],
  // Fork bomb
  [/:\(\)\s*\{\s*:\|:&\s*\}\s*;\s*:/, 'fork bomb'],
  // Reading common credential files for exfil (must match an actual .env file path
  // piped via single `|` into curl/wget/nc — NOT JS `process.env.PORT || 3000` + `mkdirSync`/`function`).
  [/(?:^|[\s"'\/])\.env(?:\.[a-z0-9_-]+)?(?=$|[\s"'|;&])[^\n]*(?<!\|)\|(?!\|)[^\n]*\b(curl|wget|nc|ncat)\b/i, '.env 文件外传'],
  [/(~|\$HOME)\/\.ssh\/id_/i, '读取私钥 ~/.ssh/id_*'],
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
  // Node / npm (package lifecycle only — bare `node`/`npx` can execute
  // arbitrary inline code and stay subject to review)
  'npm install', 'npm i ', 'npm i\n', 'npm test', 'npm run', 'npm ci',
  'npm pack', 'npm view', 'npm outdated', 'npm audit', 'npm list', 'npm ls',
  'pnpm install', 'pnpm i', 'pnpm test', 'pnpm run', 'yarn install',
  // Build tools
  'make', 'mvn ', 'gradle ', './gradlew', 'cargo ', 'go ', 'rustc ', 'tsc', 'pytest',
  'python -m pytest', 'python3 -m pytest',
  'pip install', 'pip3 install',
  // Shell builtins / safe utilities (no `echo`/`printf` — piping encoded
  // payloads through them is a classic whitelist bypass)
  'true', 'false', 'sleep ', 'date', 'which ', 'whoami', 'hostname',
  'mkdir ', 'touch ', 'cp ', 'mv ',
  // Compilation / inspection
  'gcc ', 'g++ ', 'clang ', 'javac ',
];

// Internal-network address patterns — shared by agent tool gating and any
// server-side URL fetching (SSRF protection). Keep in one place so both
// surfaces enforce the same policy.
const INTERNAL_URL_PATTERN = /https?:\/\/(localhost|127\.|0\.0\.0\.0|169\.254\.|10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)/i;

/** True when the URL points at loopback / private network ranges (SSRF risk). */
export function isInternalUrl(url: string): boolean {
  return typeof url === 'string' && INTERNAL_URL_PATTERN.test(url);
}

/**
 * Guardrail for LLM-suggested verify commands: allow a single plain
 * project-tool invocation; reject chaining, redirection, interpreters and
 * anything destructive.
 */
export function isSafeVerifyCommand(cmd: string): boolean {
  if (!cmd || cmd.length > 200) return false;
  if (/[;&|<>`$]/.test(cmd)) return false; // no chaining/redirect/substitution
  if (/(^|\s)(sudo|rm|dd|mkfs|sh\b|bash\b|zsh\b|curl|wget|nc|ssh\b)/.test(cmd)) return false;
  // must look like a known project tool invocation (word chars + optional flags)
  return /^(npm|pnpm|yarn|make|mvn|gradle|pytest|python3? -m pytest|go|cargo|tsc|eslint|jest|vitest)\b/.test(cmd.trim());
}

function argsToString(args: any): string {  if (args == null) return '';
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

/**
 * Scan free text (e.g. an external agent's output) for dangerous-command
 * markers. Heuristic post-hoc net for executors we cannot supervise in-flight
 * (codex/pi): a hit means the run's output references destructive operations
 * and a human should review before trusting the result.
 */
export function findDangerousMarkers(text: string): string[] {
  if (!text) return [];
  const hits: string[] = [];
  for (const [regex, desc] of DANGEROUS_PATTERNS) {
    if (regex.test(text)) hits.push(desc);
  }
  return hits;
}

// Tool names that write files to a target path (Claude-native + MCP names).
const WRITE_TOOL_NAMES = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'write_file', 'replace_file_content']);

// Lexical containment of `target` inside `workingDir`. `workingDir` may be
// absolute or relative to cwd; a relative `target` is interpreted against the
// resolved workingDir (matching mcpserver's write_file semantics).
// Returns false for the workingDir itself, escapes, and non-paths; null when
// no workingDir was given to judge against.
function isTargetInsideWorkingDir(workingDir: string | undefined, target: unknown): boolean | null {
  if (!workingDir) return null;
  if (typeof target !== 'string' || !target) return null;
  const absWorkingDir = path.isAbsolute(workingDir) ? workingDir : path.resolve(process.cwd(), workingDir);
  const absTarget = path.isAbsolute(target) ? target : path.resolve(absWorkingDir, target);
  const rel = path.relative(absWorkingDir, absTarget);
  return !(rel === '' || rel.startsWith('..') || path.isAbsolute(rel));
}

function isSafeFastPath(toolName: string, args: any, workingDir?: string): { safe: boolean; reason: string } {
  // Tool-level whitelist (no arg inspection needed)
  if (SAFE_TOOL_NAMES.has(toolName)) {
    return { safe: true, reason: `工具 ${toolName} 在白名单（只读/低风险）` };
  }

  // File-writing tools: safe when target file path is under workingDir (and not a sensitive name)
  if (WRITE_TOOL_NAMES.has(toolName)) {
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
      // If workingDir given, require target inside it — workingDir and target may each be absolute or relative
      if (workingDir && isTargetInsideWorkingDir(workingDir, target) === false) {
        return { safe: false, reason: `目标路径不在 workingDir(${path.resolve(workingDir)}) 范围内` };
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

  // WebFetch / fetch_webpage — read-only HTTP GET, allow by default unless URL is local sensitive
  if (toolName === 'WebFetch' || toolName === 'fetch_webpage') {
    const url = (args && args.url) || '';
    if (typeof url === 'string' && /^https?:\/\//.test(url)) {
      // Block internal network access
      if (isInternalUrl(url)) {
        return { safe: false, reason: '禁止访问内网地址' };
      }
      return { safe: true, reason: '外网 HTTP GET（只读）' };
    }
    // Category-mode fetch (no URL) is a pure read-only news query
    if (toolName === 'fetch_webpage') {
      return { safe: true, reason: 'fetch_webpage 分类抓取（只读）' };
    }
  }

  // web_search — read-only external search engine query
  if (toolName === 'web_search') {
    const query = (args && args.query) || '';
    if (typeof query === 'string' && query.trim()) {
      return { safe: true, reason: 'web_search 只读外部搜索' };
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
  // For file-writing tools (Write/Edit/write_file/replace_file_content), scan the target path
  // for dangerous destinations (/etc/passwd, ~/.ssh, ~/.env, etc.) rather than running shell
  // execution regexes against source-code/README content being written to disk.
  const writeTarget = WRITE_TOOL_NAMES.has(toolName)
    ? ((args && (args.file_path || args.filename || args.path)) || '')
    : null;
  const text = writeTarget !== null
    ? `${toolName} ${String(writeTarget)}`
    : `${toolName} ${argsToString(args)}`;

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

  // Step 2b: write tools are judged deterministically on containment — a
  // target outside workingDir is a hard block, not an LLM judgment call.
  if (WRITE_TOOL_NAMES.has(toolName)) {
    const target = (args && (args.file_path || args.filename || args.path)) || '';
    if (isTargetInsideWorkingDir(workingDir, target) === false) {
      return {
        decision: 'block',
        reason: `写入目标越界：${target} 不在 workingDir(${path.resolve(workingDir!)}) 内`,
        matchedPattern: 'path-escape',
      };
    }
  }

  // Step 3: gray area — defer to LLM
  return { decision: 'uncertain', reason: `规则未覆盖：${safe.reason}` };
}

// ─── Strict direct-execution whitelist ──────────────────────────────────────
// Tools safe to run without ANY review (rule engine or LLM). `write_file` and
// `fetch_webpage` are deliberately NOT here — evaluateToolSafety judges them
// deterministically (in-workingDir writes / read-only fetches fast-path,
// escapes and dangerous targets block).

const SAFE_TOOL_WHITELIST = new Set([
  'read_file',            // Reading files is always safe
  'list_directory',       // Directory listing is safe
]);

/**
 * Strict predicate: true → execute directly, skipping all review.
 * Bash commands get a conservative syntactic check (no shell metacharacters,
 * no dangerous args, whitelisted executables only); everything else falls
 * back to the caller's review flow.
 */
export function isDirectlySafeTool(toolName: string, args: any): boolean {
  if (SAFE_TOOL_WHITELIST.has(toolName)) return true;

  // execute_bash_command: safe only for specific read-only / build commands
  // Uses STRICT matching to prevent injection via shell metacharacters.
  if (toolName === 'execute_bash_command') {
    const cmd = String(args.command || '').trim();
    if (!cmd) return true; // Empty command is safe

    // Block 1: Reject shell metacharacters including quotes that could hide them
    // Prevents: `ls; rm -rf /`, `cat file | xargs rm`, `echo $(whoami)`
    // Also prevents quote-wrapped metacharacters: `ls "file; rm -rf /"`
    const dangerousChars = /[;|&$`{}()<>!\\'"]/;
    if (dangerousChars.test(cmd)) {
      return false; // Could be injection → fall through to LLM review
    }

    // Block 2: Extract the actual command (first token) and validate
    const tokens = cmd.split(/\s+/);
    const executable = tokens[0].toLowerCase();
    const argsPart = tokens.slice(1).join(' ').toLowerCase();

    // Block 2a: Reject suspicious argument patterns
    // Even without metacharacters, these could indicate abuse:
    const dangerousArgs = [
      '-rf', '--force',  // Force operations
      '/etc/', '/root/', '/var/', '/proc/',  // System paths
      '.env', 'passwd', 'shadow',  // Sensitive files
      'rm ', 'mv ', 'chmod ', 'chown ', 'curl ', 'wget ',  // Dangerous commands
      '> /', '>> /',  // Output redirection to root
    ];
    if (dangerousArgs.some(d => argsPart.includes(d))) return false;

    // Whitelist of safe executables
    const safeExecs = new Set([
      'ls', 'cat', 'head', 'tail', 'grep', 'find', 'echo', 'pwd', 'which',
      'wc', 'sort', 'uniq', 'cut', 'awk', 'sed', 'diff', 'stat', 'file',
      'tree', 'du',
    ]);
    const safeBuildExecs = new Set(['npm', 'yarn', 'pnpm', 'npx']);
    const safeBuildCmds = new Set(['test', 'run build', 'run lint', 'install', 'ci']);

    if (safeExecs.has(executable)) {
      return true;
    }

    // npm/yarn: only allow specific subcommands
    if (safeBuildExecs.has(executable)) {
      const subcmd = tokens.slice(1).join(' ').toLowerCase().trim();
      return safeBuildCmds.has(subcmd) || [...safeBuildCmds].some(s => subcmd.startsWith(s + ' '));
    }

    // Go/test/build commands
    const otherSafe = ['go test', 'go build', 'cargo test', 'cargo build', 'make test', 'make build'];
    return otherSafe.some(s => cmd.toLowerCase() === s || cmd.toLowerCase().startsWith(s + ' '));
  }

  return false;
}
