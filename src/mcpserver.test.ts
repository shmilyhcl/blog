import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { executeMcpCall, mcpToolsList } from './mcpserver';
import * as fs from 'fs';
import * as path from 'path';

// Global test timeout for network-dependent tests
vi.setConfig({ testTimeout: 15000 });

describe('mcpToolsList', () => {
  it('has 3 registered tools', () => {
    expect(mcpToolsList).toHaveLength(3);
    expect(mcpToolsList.map(t => t.name)).toContain('fetch_webpage');
    expect(mcpToolsList.map(t => t.name)).toContain('write_file');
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
      const result = await executeMcpCall('fetch_webpage', { category: 'nonexistent-category-xyz', count: 3 });
      // Should either return results or a "no results" message — not throw
      expect(result.result).toBeDefined();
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

  describe('error handling', () => {
    it('returns error for unknown tool', async () => {
      const result = await executeMcpCall('nonexistent_tool', {});
      expect(result.success).toBe(false);
      expect(result.result).toContain('not registered');
    });
  });
});
