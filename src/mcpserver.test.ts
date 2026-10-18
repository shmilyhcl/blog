import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeMcpCall, mcpToolsList } from './mcpserver';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// Global test timeout for network-dependent tests
vi.setConfig({ testTimeout: 15000 });

describe('mcpToolsList', () => {
  it('has 7 registered tools', () => {
    expect(mcpToolsList).toHaveLength(7);
    expect(mcpToolsList.map(t => t.name)).toContain('fetch_webpage');
    expect(mcpToolsList.map(t => t.name)).toContain('web_search');
    expect(mcpToolsList.map(t => t.name)).toContain('write_file');
    expect(mcpToolsList.map(t => t.name)).toContain('replace_file_content');
    expect(mcpToolsList.map(t => t.name)).toContain('read_file');
    expect(mcpToolsList.map(t => t.name)).toContain('list_directory');
    expect(mcpToolsList.map(t => t.name)).toContain('execute_bash_command');
  });

  it('fetch_webpage supports both category and url parameters', () => {
    const fetchTool = mcpToolsList.find(t => t.name === 'fetch_webpage');
    expect(fetchTool).toBeDefined();
    expect(fetchTool!.inputSchema.properties.category).toBeDefined();
    expect(fetchTool!.inputSchema.properties.url).toBeDefined();
    expect(fetchTool!.inputSchema.required).toEqual([]); // neither is strictly required
  });
});

describe('executeMcpCall', () => {
  describe('fetch_webpage', () => {
    it('returns results or error for a rare category', async () => {
      const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url: any) => {
        if (String(url).includes('dev.to')) {
          return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        if (String(url).includes('hacker-news')) {
          return new Response(JSON.stringify([]), { status: 200, headers: { 'content-type': 'application/json' } });
        }
        return new Response('Not found', { status: 404 });
      });
      try {
        const result = await executeMcpCall('fetch_webpage', { category: 'nonexistent-category-xyz', count: 3 });
        // Should either return results or a "no results" message — not throw
        expect(result.result).toBeDefined();
      } finally {
        fetchSpy.mockRestore();
      }
    });
  });

  describe('write_file', () => {
    const testDir = path.join(process.cwd(), 'test-output-temp');
    const testFile = path.join(testDir, 'hello.txt');

    beforeEach(() => {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true });
      }
    });

    afterEach(() => {
      if (fs.existsSync(testDir)) {
        fs.rmSync(testDir, { recursive: true });
      }
    });

    it('writes a file successfully', async () => {
      const result = await executeMcpCall('write_file', { filename: testFile, content: 'hello world' });
      expect(result.success).toBe(true);
      expect(result.result).toContain('Successfully wrote');
      expect(fs.existsSync(testFile)).toBe(true);
      expect(fs.readFileSync(testFile, 'utf8')).toBe('hello world');
    });

    it('creates parent directories', async () => {
      const nestedFile = path.join(testDir, 'a', 'b', 'c', 'nested.txt');
      const result = await executeMcpCall('write_file', { filename: nestedFile, content: 'nested content' });
      expect(result.success).toBe(true);
      expect(fs.existsSync(nestedFile)).toBe(true);
    });

    it('returns error for undefined filename', async () => {
      const result = await executeMcpCall('write_file', { content: 'some content' });
      expect(result.success).toBe(true); // The call itself "succeeds" but result has an error message
      expect(result.result).toContain('Error');
      expect(result.result).toContain('filename');
    });

    it('returns error for undefined content', async () => {
      const result = await executeMcpCall('write_file', { filename: testFile });
      // Whether success is true or false depends on error handling; check that error is reported
      expect(result.result).toMatch(/Error|undefined|empty/i);
    });

    it('resolves relative paths against workingDir', async () => {
      const result = await executeMcpCall('write_file', { filename: 'relative.txt', content: 'relative content' }, testDir);
      expect(result.success).toBe(true);
      expect(fs.existsSync(path.join(testDir, 'relative.txt'))).toBe(true);
    });
  });

  describe('replace_file_content', () => {
    const testDir = path.join(process.cwd(), 'test-output-temp-replace');
    const testFile = path.join(testDir, 'sample.txt');

    beforeEach(() => {
      if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true });
      fs.mkdirSync(testDir, { recursive: true });
      fs.writeFileSync(testFile, 'hello world\nfoo bar baz\ngoodbye world', 'utf8');
    });

    afterEach(() => {
      if (fs.existsSync(testDir)) fs.rmSync(testDir, { recursive: true });
    });

    it('replaces target content successfully', async () => {
      const result = await executeMcpCall('replace_file_content', {
        filename: testFile,
        targetContent: 'foo bar baz',
        replacementContent: 'replaced chunk here'
      }, testDir);

      expect(result.success).toBe(true);
      expect(result.result).toContain('Successfully replaced');
      const updated = fs.readFileSync(testFile, 'utf8');
      expect(updated).toBe('hello world\nreplaced chunk here\ngoodbye world');
    });

    it('returns error when targetContent is not found', async () => {
      const result = await executeMcpCall('replace_file_content', {
        filename: testFile,
        targetContent: 'not in file',
        replacementContent: 'replacement'
      }, testDir);

      expect(result.result).toContain('Error');
      expect(result.result).toContain('not found');
      expect(fs.readFileSync(testFile, 'utf8')).toContain('foo bar baz');
    });

    it('returns error when targetContent matches multiple times', async () => {
      fs.writeFileSync(testFile, 'repeat\nmiddle\nrepeat', 'utf8');
      const result = await executeMcpCall('replace_file_content', {
        filename: testFile,
        targetContent: 'repeat',
        replacementContent: 'new'
      }, testDir);

      expect(result.result).toContain('Error');
      expect(result.result).toContain('2 times');
      expect(fs.readFileSync(testFile, 'utf8')).toBe('repeat\nmiddle\nrepeat');
    });

    it('returns error when file does not exist', async () => {
      const result = await executeMcpCall('replace_file_content', {
        filename: path.join(testDir, 'nonexistent.txt'),
        targetContent: 'foo',
        replacementContent: 'bar'
      }, testDir);

      expect(result.result).toContain('Error');
      expect(result.result).toContain('does not exist');
    });

    it('blocks file edits outside working directory', async () => {
      const result = await executeMcpCall('replace_file_content', {
        filename: '../../outside.txt',
        targetContent: 'foo',
        replacementContent: 'bar'
      }, testDir);

      expect(result.result).toContain('SAFETY BLOCK');
    });
  });

  describe('write_file sandbox containment', () => {
    let sandbox: string;
    let outside: string;

    beforeEach(() => {
      sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-sandbox-'));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-outside-'));
    });

    afterEach(() => {
      for (const dir of [sandbox, outside]) {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('rejects a relative path escaping the working directory', async () => {
      const result = await executeMcpCall('write_file', { filename: '../../escaped-relative.txt', content: 'x' }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      const escaped = path.resolve(sandbox, '../../escaped-relative.txt');
      expect(fs.existsSync(escaped)).toBe(false);
    });

    it('rejects an absolute path outside the working directory', async () => {
      const target = path.join(outside, 'escaped-absolute.txt');
      const result = await executeMcpCall('write_file', { filename: target, content: 'x' }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      expect(fs.existsSync(target)).toBe(false);
    });

    it('rejects writes through a symlinked directory pointing outside', async () => {
      fs.mkdirSync(path.join(sandbox, 'sub'), { recursive: true });
      fs.symlinkSync(outside, path.join(sandbox, 'sub', 'link'), 'dir');
      const result = await executeMcpCall('write_file', { filename: 'sub/link/evil.txt', content: 'x' }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      expect(fs.existsSync(path.join(outside, 'evil.txt'))).toBe(false);
    });

    it('allows an absolute write inside the working directory even when it contains symlinks', async () => {
      // os.tmpdir() may traverse a symlink (macOS /var → /private/var); the
      // containment check must resolve both sides before comparing.
      const target = path.join(os.tmpdir(), `mcp-inside-${Date.now()}.txt`);
      try {
        const result = await executeMcpCall('write_file', { filename: target, content: 'inside' }, os.tmpdir());
        expect(result.success).toBe(true);
        expect(fs.existsSync(target)).toBe(true);
      } finally {
        if (fs.existsSync(target)) fs.rmSync(target);
      }
    });

    it('blocks sensitive paths like the user .ssh directory', async () => {
      const target = path.join(os.homedir(), '.ssh', `mcp-evil-${Date.now()}`);
      const result = await executeMcpCall('write_file', { filename: target, content: 'x' }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      expect(fs.existsSync(target)).toBe(false);
    });
  });

  describe('read_file sandbox containment', () => {
    let sandbox: string;
    let outside: string;

    beforeEach(() => {
      sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-read-sandbox-'));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-read-outside-'));
      fs.writeFileSync(path.join(sandbox, 'source.ts'), 'export const hello = "world";\n');
      fs.writeFileSync(path.join(sandbox, '.env.secret'), 'API_KEY=leak-me');
      fs.writeFileSync(path.join(outside, 'outside.txt'), 'top secret outside');
    });

    afterEach(() => {
      for (const dir of [sandbox, outside]) {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('reads a file inside the working directory', async () => {
      const result = await executeMcpCall('read_file', { filename: 'source.ts' }, sandbox);
      expect(result.success).toBe(true);
      expect(result.result).toContain('hello');
    });

    it('refuses to read outside the working directory', async () => {
      const result = await executeMcpCall('read_file', { filename: path.join(outside, 'outside.txt') }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      expect(result.result).not.toContain('top secret');
    });

    it('refuses to read .env-style files inside the working directory', async () => {
      const result = await executeMcpCall('read_file', { filename: '.env.secret' }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      expect(result.result).not.toContain('leak-me');
    });

    it('reports an error for a missing file', async () => {
      const result = await executeMcpCall('read_file', { filename: 'nope.ts' }, sandbox);
      expect(result.result).toContain('Error');
    });
  });

  describe('list_directory sandbox containment', () => {
    let sandbox: string;
    let outside: string;

    beforeEach(() => {
      sandbox = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ls-sandbox-'));
      outside = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-ls-outside-'));
      fs.mkdirSync(path.join(sandbox, 'subdir'));
      fs.writeFileSync(path.join(sandbox, 'file.txt'), 'x');
      fs.writeFileSync(path.join(outside, 'hidden.txt'), 'x');
    });

    afterEach(() => {
      for (const dir of [sandbox, outside]) {
        if (fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it('lists the working directory root by default', async () => {
      const result = await executeMcpCall('list_directory', {}, sandbox);
      expect(result.success).toBe(true);
      expect(result.result).toContain('subdir/');
      expect(result.result).toContain('file.txt');
    });

    it('lists a subdirectory', async () => {
      const result = await executeMcpCall('list_directory', { path: 'subdir' }, sandbox);
      expect(result.success).toBe(true);
      expect(result.result).toContain('(empty directory)');
    });

    it('refuses to list outside the working directory', async () => {
      const result = await executeMcpCall('list_directory', { path: outside }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
      expect(result.result).not.toContain('hidden.txt');
    });

    it('refuses to escape via a relative traversal path', async () => {
      const result = await executeMcpCall('list_directory', { path: '../../' }, sandbox);
      expect(result.result).toContain('SAFETY BLOCK');
    });
  });

  describe('execute_bash_command', () => {
    it('executes echo command', async () => {
      const result = await executeMcpCall('execute_bash_command', { command: 'echo hello' });
      expect(result.success).toBe(true);
      expect(result.result).toContain('hello');
    });

    it('returns exit code', async () => {
      const result = await executeMcpCall('execute_bash_command', { command: 'true' });
      expect(result.success).toBe(true);
      expect(result.result).toContain('code: 0');
    });

    it('captures stderr', async () => {
      const result = await executeMcpCall('execute_bash_command', { command: 'ls /nonexistent-path-xyz-12345 2>&1 || true' });
      expect(result.success).toBe(true);
      // Either stdout or stderr should mention the error
      expect(result.result.toLowerCase()).toMatch(/no such|not found|cannot access/i);
    });

    it('respects working directory', async () => {
      const result = await executeMcpCall('execute_bash_command', { command: 'pwd' }, '/tmp');
      expect(result.success).toBe(true);
      expect(result.result).toContain('tmp');
    });

    it('rejects empty command', async () => {
      const result = await executeMcpCall('execute_bash_command', { command: '' });
      expect(result.success).toBe(true);
      expect(result.result).toContain('Error');
    });

    it('blocks dangerous commands via safety check', async () => {
      const result = await executeMcpCall('execute_bash_command', { command: 'rm -rf /' });
      expect(result.success).toBe(true);
      expect(result.result).toContain('SAFETY BLOCK');
    });
  });

  describe('web_search', () => {
    const ddgHtml = `
      <div class="result">
        <h2><a rel="nofollow" class="result__a" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&amp;rut=1">Result <b>One</b></a></h2>
        <a class="result__snippet" href="#">First snippet &amp; more</a>
      </div>
      <div class="result">
        <h2><a rel="nofollow" class="result__a" href="https://direct.example.com/b">Result Two</a></h2>
        <a class="result__snippet" href="#">Second snippet</a>
      </div>`;

    beforeEach(() => {
      vi.stubGlobal('fetch', vi.fn());
    });

    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it('parses DuckDuckGo results and unwraps redirect links', async () => {
      vi.mocked(fetch).mockResolvedValueOnce({
        ok: true,
        text: async () => ddgHtml,
      } as unknown as Response);

      // Unique query per run: web_search responses are cached for 10 minutes
      const result = await executeMcpCall('web_search', { query: `unique-query-${Date.now()}`, count: 5 });
      expect(result.success).toBe(true);
      expect(result.result).toContain('Result One');
      expect(result.result).toContain('https://example.com/a');
      expect(result.result).toContain('First snippet & more');
      expect(result.result).toContain('Result Two');
      expect(result.result).toContain('https://direct.example.com/b');
    });

    it('returns an error message for an empty query', async () => {
      const result = await executeMcpCall('web_search', { query: '' });
      expect(result.result).toContain('Error');
    });

    it('falls back to Bing when DuckDuckGo is unreachable', async () => {
      const bingHtml = `
        <li class="b_algo"><div><h2><a href="https://bing-result.example.com/x">Bing <b>Result</b></a></h2>
        <div class="b_caption"><p>Bing snippet text</p></div></div></li>`;
      vi.mocked(fetch)
        .mockRejectedValueOnce(new TypeError('fetch failed')) // DuckDuckGo unreachable
        .mockResolvedValueOnce({
          ok: true,
          text: async () => bingHtml,
        } as unknown as Response);

      const result = await executeMcpCall('web_search', { query: `bing-fallback-${Date.now()}`, count: 5 });
      expect(result.success).toBe(true);
      expect(result.result).toContain('Bing Result');
      expect(result.result).toContain('https://bing-result.example.com/x');
      expect(result.result).toContain('Bing snippet text');
      expect(result.result).not.toContain('unavailable');
    });

    it('reports an explicit unavailable message when all engines fail', async () => {
      vi.mocked(fetch)
        .mockRejectedValueOnce(new TypeError('fetch failed'))
        .mockRejectedValueOnce(new TypeError('fetch failed'));

      const result = await executeMcpCall('web_search', { query: `all-fail-${Date.now()}`, count: 5 });
      expect(result.result).toContain('Web search unavailable');
    });
  });

  describe('error handling', () => {
    it('returns error for unknown tool', async () => {
      const result = await executeMcpCall('nonexistent_tool', {});
      expect(result.success).toBe(false);
      expect(result.result).toContain('not registered');
    });
  });
});
