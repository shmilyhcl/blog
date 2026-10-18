import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { execSync } from 'child_process';
import {
  getCardGitDiff,
  getCurrentBranch,
  switchOrCreateBranch,
  gitCommitAndPush,
  openInEditor,
  getProjectFileTree,
  getProjectDocumentList,
  getProjectRepoInfo,
  runProjectGitCommand,
} from './projectTooling';

describe('projectTooling Git & Editor functions', () => {
  let tmpRepoDir: string;

  beforeAll(() => {
    tmpRepoDir = fs.mkdtempSync(path.join(os.tmpdir(), 'git-tooling-test-'));
    // Initialize git repository
    execSync('git init -b main', { cwd: tmpRepoDir });
    execSync('git config user.name "Tester"', { cwd: tmpRepoDir });
    execSync('git config user.email "test@example.com"', { cwd: tmpRepoDir });
    fs.writeFileSync(path.join(tmpRepoDir, 'README.md'), '# Initial Repo\n');
    execSync('git add README.md && git commit -m "initial commit"', { cwd: tmpRepoDir });
  });

  afterAll(() => {
    fs.rmSync(tmpRepoDir, { recursive: true, force: true });
  });

  it('getCurrentBranch returns the current active git branch', async () => {
    const branch = await getCurrentBranch(tmpRepoDir);
    expect(branch).toBe('main');
  });

  it('switchOrCreateBranch switches or creates a feature branch', async () => {
    const res = await switchOrCreateBranch(tmpRepoDir, 'feat/task-101');
    expect(res.branch).toBe('feat/task-101');
    expect(res.created).toBe(true);

    const current = await getCurrentBranch(tmpRepoDir);
    expect(current).toBe('feat/task-101');
  });

  it('getCardGitDiff reports statusSummary, filesChanged and diff content', async () => {
    fs.writeFileSync(path.join(tmpRepoDir, 'feature.txt'), 'Hello Dual Agent!\n');
    const diff = await getCardGitDiff(tmpRepoDir);
    expect(diff.branch).toBe('feat/task-101');
    expect(diff.filesChanged).toContain('feature.txt');
    expect(diff.statusSummary).toContain('1 个文件有未提交变更');
  });

  it('gitCommitAndPush commits working directory changes locally', async () => {
    const res = await gitCommitAndPush(tmpRepoDir, 'feat: add feature text file', false);
    expect(res.success).toBe(true);
    expect(res.sha).toBeDefined();
    expect(res.filesCommitted).toBeGreaterThanOrEqual(1);
    expect(res.pushed).toBe(false);

    // Verify git working tree is committed — falls back to HEAD commit record
    const afterDiff = await getCardGitDiff(tmpRepoDir);
    expect(afterDiff.statusSummary).toBe('HEAD 提交记录');
  });

  it('gitCommitAndPush handles clean working directory without errors', async () => {
    const res = await gitCommitAndPush(tmpRepoDir, 'feat: nothing to commit', false);
    expect(res.success).toBe(false);
    expect(res.error).toContain('暂无任何待提交修改');
  });

  it('openInEditor returns success and message', async () => {
    const res = await openInEditor(tmpRepoDir, 'vscode');
    expect(typeof res.success).toBe('boolean');
    expect(typeof res.message).toBe('string');
  });

  it('getProjectFileTree discovers files and folders while ignoring excluded dirs', () => {
    fs.mkdirSync(path.join(tmpRepoDir, 'docs'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepoDir, 'docs', 'architecture.md'), '# Architecture\n');
    fs.mkdirSync(path.join(tmpRepoDir, 'node_modules'), { recursive: true });
    fs.writeFileSync(path.join(tmpRepoDir, 'node_modules', 'dep.js'), 'console.log();');

    const tree = getProjectFileTree(tmpRepoDir);
    const names = tree.map(n => n.name);
    expect(names).toContain('docs');
    expect(names).toContain('README.md');
    expect(names).not.toContain('node_modules');
    expect(names).not.toContain('.git');

    const docsNode = tree.find(n => n.name === 'docs');
    expect(docsNode?.isDirectory).toBe(true);
    expect(docsNode?.children?.some(c => c.name === 'architecture.md')).toBe(true);
  });

  it('getProjectDocumentList discovers markdown files and classifies them', () => {
    const docs = getProjectDocumentList(tmpRepoDir);
    expect(docs.length).toBeGreaterThanOrEqual(2);
    const readmeDoc = docs.find(d => d.name === 'README.md');
    expect(readmeDoc?.category).toBe('readme');
    const archDoc = docs.find(d => d.name === 'architecture.md');
    expect(archDoc?.category).toBe('design');
  });

  it('getProjectRepoInfo returns comprehensive repo metadata', async () => {
    const info = await getProjectRepoInfo(tmpRepoDir);
    expect(info.exists).toBe(true);
    expect(info.isGit).toBe(true);
    expect(info.currentBranch).toBe('feat/task-101');
    expect(Array.isArray(info.recentCommits)).toBe(true);
    expect(info.recentCommits.length).toBeGreaterThanOrEqual(1);
    expect(info.documents.length).toBeGreaterThanOrEqual(2);
  });

  it('runProjectGitCommand executes safe git commands and prevents shell injections', async () => {
    const safeRes = await runProjectGitCommand(tmpRepoDir, 'git status');
    expect(safeRes.success).toBe(true);
    expect(safeRes.code).toBe(0);
    expect(safeRes.stdout).toContain('On branch feat/task-101');

    // Injection attempt with ; or &&
    const unsafeRes = await runProjectGitCommand(tmpRepoDir, 'status; echo hacked');
    expect(unsafeRes.success).toBe(false);
    expect(unsafeRes.code).toBe(1);
    expect(unsafeRes.stderr).toContain('禁止包含管道、重定向或命令连接符');
  });
});
