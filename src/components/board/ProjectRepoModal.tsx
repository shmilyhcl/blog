import React, { useState, useEffect, useCallback, useRef } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import {
  X, Folder, FolderOpen, FileText, GitBranch, GitCommit,
  Terminal, RefreshCw, Code2, Copy, Check, Sparkles, Send,
  Loader2, AlertCircle, CheckCircle2, ChevronRight, ChevronDown,
  Search, FileCode, File, Layers, BookOpen, GitCompare, Edit3, ShieldCheck
} from 'lucide-react';
import type { Board } from '../../types';
import { showToast } from '../feedback';
import type { FileTreeNode, ProjectDocument, ProjectRepoInfo } from '../../projectTooling';
import CodeReviewPanel, { type CodeReviewReport } from './CodeReviewPanel';

interface Props {
  board: Board;
  isOpen: boolean;
  onClose: () => void;
  onUpdateBoard?: (patch: Partial<Board>) => Promise<void>;
  initialTab?: 'tree' | 'docs' | 'diff' | 'review' | 'git';
}

function getFileIcon(extension?: string) {
  switch (extension) {
    case 'ts':
    case 'tsx':
    case 'js':
    case 'jsx':
      return <FileCode className="w-3.5 h-3.5 text-blue-500 flex-shrink-0" />;
    case 'json':
    case 'yaml':
    case 'yml':
      return <Code2 className="w-3.5 h-3.5 text-amber-500 flex-shrink-0" />;
    case 'md':
    case 'markdown':
      return <BookOpen className="w-3.5 h-3.5 text-emerald-500 flex-shrink-0" />;
    case 'css':
    case 'scss':
      return <FileCode className="w-3.5 h-3.5 text-sky-400 flex-shrink-0" />;
    default:
      return <File className="w-3.5 h-3.5 text-slate-400 flex-shrink-0" />;
  }
}

function FileTreeNodeItem({
  node,
  selectedPath,
  onSelectFile,
  depth = 0,
}: {
  node: FileTreeNode;
  selectedPath: string | null;
  onSelectFile: (path: string) => void;
  depth?: number;
}) {
  const [expanded, setExpanded] = useState(depth === 0);

  if (node.isDirectory) {
    return (
      <div>
        <div
          onClick={() => setExpanded(v => !v)}
          style={{ paddingLeft: `${depth * 12 + 6}px` }}
          className="flex items-center gap-1.5 py-1 px-2 hover:bg-slate-100 rounded cursor-pointer text-xs text-slate-700 select-none group"
        >
          {expanded ? (
            <ChevronDown className="w-3 h-3 text-slate-400 group-hover:text-slate-600" />
          ) : (
            <ChevronRight className="w-3 h-3 text-slate-400 group-hover:text-slate-600" />
          )}
          {expanded ? (
            <FolderOpen className="w-3.5 h-3.5 text-indigo-500 flex-shrink-0" />
          ) : (
            <Folder className="w-3.5 h-3.5 text-indigo-400 flex-shrink-0" />
          )}
          <span className="truncate font-medium">{node.name}</span>
        </div>
        {expanded && node.children && (
          <div>
            {node.children.map(child => (
              <FileTreeNodeItem
                key={child.path}
                node={child}
                selectedPath={selectedPath}
                onSelectFile={onSelectFile}
                depth={depth + 1}
              />
            ))}
          </div>
        )}
      </div>
    );
  }

  const isSelected = selectedPath === node.path;
  return (
    <div
      onClick={() => onSelectFile(node.path)}
      style={{ paddingLeft: `${depth * 12 + 20}px` }}
      className={`flex items-center gap-1.5 py-1 px-2 rounded cursor-pointer text-xs select-none truncate ${
        isSelected
          ? 'bg-indigo-50 text-indigo-700 font-semibold'
          : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
      }`}
      title={`${node.relativePath} (${node.size ? Math.round(node.size / 1024) + ' KB' : ''})`}
    >
      {getFileIcon(node.extension)}
      <span className="truncate">{node.name}</span>
      {node.size ? (
        <span className="text-[10px] text-slate-400 ml-auto opacity-70">
          {node.size > 1024 ? `${Math.round(node.size / 1024)}k` : `${node.size}b`}
        </span>
      ) : null}
    </div>
  );
}

export default function ProjectRepoModal({ board, isOpen, onClose, onUpdateBoard, initialTab = 'tree' }: Props) {
  const [tab, setTab] = useState<'tree' | 'docs' | 'diff' | 'review' | 'git'>(initialTab);
  const [repoInfo, setRepoInfo] = useState<ProjectRepoInfo | null>(null);
  const [fileTree, setFileTree] = useState<FileTreeNode[]>([]);
  const [loading, setLoading] = useState(false);

  // AI Code Review
  const [reviewReport, setReviewReport] = useState<CodeReviewReport | null>(null);
  const [reviewLoading, setReviewLoading] = useState(false);

  const loadRepoCodeReview = useCallback(async (triggerNew = false) => {
    setReviewLoading(true);
    try {
      const url = `/api/boards/${board.id}/repo/code-review`;
      const res = triggerNew
        ? await fetch(url, { method: 'POST' })
        : await fetch(url);
      const data = await res.json();
      if (data.ok && data.report) {
        setReviewReport(data.report);
      }
    } catch {}
    finally {
      setReviewLoading(false);
    }
  }, [board.id]);

  // Path edit
  const [isEditingPath, setIsEditingPath] = useState(false);
  const [workingDirDraft, setWorkingDirDraft] = useState(board.working_dir || '');

  // File viewing
  const [selectedFile, setSelectedFile] = useState<string | null>(null);
  const [fileContent, setFileContent] = useState<string | null>(null);
  const [fileLoading, setFileLoading] = useState(false);
  const [copiedFile, setCopiedFile] = useState(false);
  const [treeSearch, setTreeSearch] = useState('');

  // Doc viewing
  const [selectedDoc, setSelectedDoc] = useState<ProjectDocument | null>(null);
  const [docContent, setDocContent] = useState<string | null>(null);
  const [docRawMode, setDocRawMode] = useState(false);
  const [docLoading, setDocLoading] = useState(false);

  // Git Diff
  const [diffData, setDiffData] = useState<{ diff: string; branch: string; filesChanged: string[]; statusSummary: string } | null>(null);
  const [diffLoading, setDiffLoading] = useState(false);
  const [copiedDiff, setCopiedDiff] = useState(false);
  const [commitMsg, setCommitMsg] = useState('');
  const [committing, setCommitting] = useState(false);

  // Git Console
  const [gitCmdInput, setGitCmdInput] = useState('git status');
  const [gitOutput, setGitOutput] = useState<string>('欢迎使用本地 Git 命令行。点击快捷按钮或输入指令执行。');
  const [gitRunning, setGitRunning] = useState(false);
  const [lastGitCode, setLastGitCode] = useState<number | null>(0);

  const fetchRepoData = useCallback(async () => {
    setLoading(true);
    try {
      const [repoRes, treeRes] = await Promise.all([
        fetch(`/api/boards/${board.id}/repo`),
        fetch(`/api/boards/${board.id}/repo/tree`),
      ]);
      const repoD = await repoRes.json();
      const treeD = await treeRes.json();
      if (repoRes.ok && repoD.repo) {
        setRepoInfo(repoD.repo);
        // Default select first doc if in docs tab
        if (repoD.repo.documents?.length > 0 && !selectedDoc) {
          setSelectedDoc(repoD.repo.documents[0]);
        }
      }
      if (treeRes.ok && treeD.tree) {
        setFileTree(treeD.tree);
      }
    } catch {
      // best effort
    } finally {
      setLoading(false);
    }
  }, [board.id, selectedDoc]);

  const loadGitDiff = useCallback(async () => {
    setDiffLoading(true);
    try {
      // Find first card or use board git diff
      const cardsRes = await fetch(`/api/boards/${board.id}/cards`);
      const cardsData = await cardsRes.json();
      const firstCardId = cardsData.cards?.[0]?.id;
      if (firstCardId) {
        const r = await fetch(`/api/boards/${board.id}/cards/${firstCardId}/git-diff`);
        const d = await r.json();
        if (r.ok) setDiffData(d);
      } else {
        const r = await fetch(`/api/boards/${board.id}/repo/git-cmd`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ command: 'git diff HEAD' }),
        });
        const d = await r.json();
        setDiffData({
          diff: d.stdout || '(无代码改动)',
          branch: repoInfo?.currentBranch || 'main',
          filesChanged: repoInfo?.uncommittedFiles?.map(f => f.file) || [],
          statusSummary: repoInfo?.statusSummary || '未提交修改',
        });
      }
    } catch {
      // best effort
    } finally {
      setDiffLoading(false);
    }
  }, [board.id, repoInfo]);

  useEffect(() => {
    if (isOpen) {
      setWorkingDirDraft(board.working_dir || '');
      fetchRepoData();
    }
  }, [isOpen, board.working_dir, fetchRepoData]);

  useEffect(() => {
    if (tab === 'diff') {
      loadGitDiff();
    }
  }, [tab, loadGitDiff]);

  // Load file content when selected
  useEffect(() => {
    if (!selectedFile) return;
    setFileLoading(true);
    fetch(`/api/boards/${board.id}/repo/file?path=${encodeURIComponent(selectedFile)}`)
      .then(r => r.json())
      .then(d => {
        if (d.ok) setFileContent(d.content);
        else setFileContent(`// 读取失败: ${d.error}`);
      })
      .catch(e => setFileContent(`// 读取失败: ${e.message}`))
      .finally(() => setFileLoading(false));
  }, [board.id, selectedFile]);

  // Load doc content when selected
  useEffect(() => {
    if (!selectedDoc) return;
    setDocLoading(true);
    fetch(`/api/boards/${board.id}/repo/file?path=${encodeURIComponent(selectedDoc.path)}`)
      .then(r => r.json())
      .then(d => {
        if (d.ok) setDocContent(d.content);
        else setDocContent(`*读取文档失败: ${d.error}*`);
      })
      .catch(e => setDocContent(`*读取文档失败: ${e.message}*`))
      .finally(() => setDocLoading(false));
  }, [board.id, selectedDoc]);

  if (!isOpen) return null;

  const handleSaveWorkingDir = async () => {
    if (!onUpdateBoard) return;
    const next = workingDirDraft.trim();
    try {
      await onUpdateBoard({ working_dir: next || null });
      setIsEditingPath(false);
      showToast('工作目录已更新', 'success');
      fetchRepoData();
    } catch (e: any) {
      showToast(`更新目录失败：${e?.message || e}`, 'error');
    }
  };

  const handleGitInit = async () => {
    try {
      const r = await fetch(`/api/boards/${board.id}/repo/git-init`, { method: 'POST' });
      const d = await r.json();
      if (!r.ok || !d.ok) throw new Error(d.error || '初始化失败');
      showToast('Git 仓库已成功初始化', 'success');
      fetchRepoData();
    } catch (e: any) {
      showToast(`Git init 失败: ${e?.message || e}`, 'error');
    }
  };

  const handleRunGitCmd = async (cmd: string) => {
    const trimmed = cmd.trim();
    if (!trimmed) return;
    setGitRunning(true);
    try {
      const r = await fetch(`/api/boards/${board.id}/repo/git-cmd`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ command: trimmed }),
      });
      const d = await r.json();
      setLastGitCode(d.code);
      const out = [
        `$ ${d.command || trimmed}`,
        d.stdout ? d.stdout.trim() : null,
        d.stderr ? `[STDERR]\n${d.stderr.trim()}` : null,
        d.code === 0 ? `\n[完成] 退出码 0 (成功)` : `\n[警告] 退出码 ${d.code}`,
      ].filter(Boolean).join('\n');
      setGitOutput(out);
      // refresh status if command might change working tree
      if (/commit|checkout|switch|branch|pull|fetch|reset|stash/.test(trimmed)) {
        fetchRepoData();
      }
    } catch (e: any) {
      setLastGitCode(1);
      setGitOutput(`$ ${trimmed}\n执行异常: ${e?.message || e}`);
    } finally {
      setGitRunning(false);
    }
  };

  const handleCommit = async (push: boolean) => {
    if (!commitMsg.trim()) return;
    setCommitting(true);
    try {
      const cardsRes = await fetch(`/api/boards/${board.id}/cards`);
      const cardsData = await cardsRes.json();
      const firstCardId = cardsData.cards?.[0]?.id;
      if (!firstCardId) throw new Error('当前看板无卡片，请使用 Git 命令行面板提交');
      const r = await fetch(`/api/boards/${board.id}/cards/${firstCardId}/git-commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ message: commitMsg.trim(), push }),
      });
      const d = await r.json();
      if (!r.ok || d.ok === false) throw new Error(d.error || '提交失败');
      showToast(push ? '已完成 Commit 并推送到远端' : '本地 Commit 成功', 'success');
      setCommitMsg('');
      loadGitDiff();
      fetchRepoData();
    } catch (e: any) {
      showToast(`Commit 失败: ${e?.message || e}`, 'error');
    } finally {
      setCommitting(false);
    }
  };

  const filterTree = (nodes: FileTreeNode[], term: string): FileTreeNode[] => {
    if (!term.trim()) return nodes;
    const lower = term.toLowerCase();
    const result: FileTreeNode[] = [];
    for (const node of nodes) {
      if (node.isDirectory) {
        const filteredChildren = filterTree(node.children || [], term);
        if (filteredChildren.length > 0 || node.name.toLowerCase().includes(lower)) {
          result.push({ ...node, children: filteredChildren });
        }
      } else if (node.name.toLowerCase().includes(lower)) {
        result.push(node);
      }
    }
    return result;
  };

  const displayedTree = filterTree(fileTree, treeSearch);

  return (
    <div className="fixed inset-0 bg-black/50 backdrop-blur-xs flex items-center justify-center z-50 p-4" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-2xl w-[960px] max-w-[95vw] h-[85vh] max-h-[800px] flex flex-col overflow-hidden border border-slate-200 animate-in fade-in zoom-in-95 duration-150"
        onClick={e => e.stopPropagation()}
      >
        {/* Top Header */}
        <header className="px-5 py-3 border-b border-slate-200 bg-slate-50/90 flex items-center justify-between gap-3">
          <div className="flex-1 min-w-0 flex items-center gap-2">
            <span className="p-1.5 rounded-lg bg-indigo-100 text-indigo-700">
              <Layers className="w-4 h-4" />
            </span>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="font-bold text-slate-900 text-sm truncate">
                  {board.title} &bull; 项目仓库与代码检视
                </h3>
                {repoInfo?.isGit ? (
                  <span className="inline-flex items-center gap-1 text-[11px] px-2 py-0.5 rounded-full bg-slate-800 text-indigo-300 font-mono font-medium">
                    <GitBranch className="w-3 h-3 text-indigo-400" />
                    <span>{repoInfo.currentBranch || 'main'}</span>
                  </span>
                ) : (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 font-medium">
                    非 Git 仓库
                  </span>
                )}
                {repoInfo?.uncommittedFiles && repoInfo.uncommittedFiles.length > 0 && (
                  <span className="text-[11px] px-2 py-0.5 rounded-full bg-amber-50 border border-amber-200 text-amber-700 font-medium">
                    ● {repoInfo.uncommittedFiles.length} 变动
                  </span>
                )}
              </div>
              {/* Working Dir bar */}
              <div className="flex items-center gap-1.5 mt-0.5 text-xs text-slate-500 font-mono">
                {isEditingPath ? (
                  <div className="flex items-center gap-1">
                    <input
                      autoFocus
                      value={workingDirDraft}
                      onChange={e => setWorkingDirDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter') handleSaveWorkingDir();
                        if (e.key === 'Escape') setIsEditingPath(false);
                      }}
                      className="px-2 py-0.5 border border-indigo-400 rounded text-xs text-slate-800 bg-white w-80 font-mono"
                      placeholder="/Users/username/my-project"
                    />
                    <button
                      onClick={handleSaveWorkingDir}
                      className="px-2 py-0.5 bg-indigo-600 text-white rounded text-xs font-sans hover:bg-indigo-700"
                    >
                      保存
                    </button>
                    <button
                      onClick={() => setIsEditingPath(false)}
                      className="px-2 py-0.5 bg-slate-200 text-slate-700 rounded text-xs font-sans hover:bg-slate-300"
                    >
                      取消
                    </button>
                  </div>
                ) : (
                  <span
                    onClick={() => setIsEditingPath(true)}
                    className="truncate hover:text-indigo-600 hover:underline cursor-pointer flex items-center gap-1"
                    title="点击修改关联的本地代码路径"
                  >
                    <span>路径：{repoInfo?.workingDir || board.working_dir || '(未设置，默认当前服务目录)'}</span>
                    <Edit3 className="w-3 h-3 text-slate-400" />
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex items-center gap-2 flex-shrink-0">
            {!repoInfo?.isGit && repoInfo?.exists && (
              <button
                type="button"
                onClick={handleGitInit}
                className="flex items-center gap-1 text-xs px-2.5 py-1 rounded bg-amber-500 hover:bg-amber-600 text-white font-medium transition-colors shadow-xs"
                title="为此目录初始化 Git 仓库"
              >
                <GitBranch className="w-3.5 h-3.5" />
                <span>初始化 Git (init)</span>
              </button>
            )}
            <button
              type="button"
              onClick={fetchRepoData}
              disabled={loading}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200 transition-colors"
              title="刷新仓库数据"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 text-slate-400 hover:text-slate-700 rounded hover:bg-slate-200 transition-colors"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </header>

        {/* Navigation Tabs */}
        <div className="px-5 border-b border-slate-200 bg-white flex items-center justify-between">
          <div className="flex items-center gap-4 text-xs font-medium">
            <button
              onClick={() => setTab('tree')}
              className={`py-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'tree'
                  ? 'border-indigo-600 text-indigo-700 font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Folder className="w-4 h-4" />
              <span>项目结构 (File Tree)</span>
            </button>

            <button
              onClick={() => setTab('docs')}
              className={`py-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'docs'
                  ? 'border-indigo-600 text-indigo-700 font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <BookOpen className="w-4 h-4" />
              <span>项目文档 (Docs)</span>
              {repoInfo?.documents && repoInfo.documents.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-slate-100 text-slate-600">
                  {repoInfo.documents.length}
                </span>
              )}
            </button>

            <button
              onClick={() => setTab('diff')}
              className={`py-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'diff'
                  ? 'border-indigo-600 text-indigo-700 font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <GitCompare className="w-4 h-4" />
              <span>代码变动 (Git Diff)</span>
              {repoInfo?.uncommittedFiles && repoInfo.uncommittedFiles.length > 0 && (
                <span className="text-[10px] px-1.5 py-0.2 rounded-full bg-amber-100 text-amber-700 font-semibold">
                  {repoInfo.uncommittedFiles.length}
                </span>
              )}
            </button>

            <button
              onClick={() => {
                setTab('review');
                if (!reviewReport) void loadRepoCodeReview(false);
              }}
              className={`py-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'review'
                  ? 'border-purple-600 text-purple-700 font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <ShieldCheck className="w-4 h-4 text-purple-600" />
              <span>AI 代码审查</span>
              {reviewReport && (
                <span className={`text-[10px] px-1.5 py-0.2 rounded-full font-bold ${
                  reviewReport.passed ? 'bg-emerald-100 text-emerald-800' : 'bg-rose-100 text-rose-800'
                }`}>
                  {reviewReport.score}分
                </span>
              )}
            </button>

            <button
              onClick={() => setTab('git')}
              className={`py-2.5 border-b-2 flex items-center gap-1.5 transition-colors cursor-pointer ${
                tab === 'git'
                  ? 'border-indigo-600 text-indigo-700 font-semibold'
                  : 'border-transparent text-slate-500 hover:text-slate-800'
              }`}
            >
              <Terminal className="w-4 h-4" />
              <span>Git 命令行控制台</span>
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => {
                const target = repoInfo?.workingDir || board.working_dir || '';
                if (target) window.open(`vscode://file/${encodeURI(target)}`, '_self');
              }}
              className="text-[11px] text-blue-600 hover:text-blue-800 hover:bg-blue-50 px-2 py-1 rounded font-medium flex items-center gap-1"
              title="在本地 VS Code 中打开工作区"
            >
              <Code2 className="w-3.5 h-3.5" />
              <span>VS Code</span>
            </button>
          </div>
        </div>

        {/* Tab Content Body */}
        <div className="flex-1 min-h-0 flex overflow-hidden bg-slate-50/50">
          {/* TAB 1: FILE TREE */}
          {tab === 'tree' && (
            <div className="flex-1 flex min-h-0 overflow-hidden">
              {/* Left Tree Explorer */}
              <div className="w-72 border-r border-slate-200 bg-white flex flex-col flex-shrink-0">
                <div className="p-2.5 border-b border-slate-200">
                  <div className="flex items-center gap-1.5 bg-slate-50 border border-slate-200 rounded px-2 py-1 focus-within:border-indigo-400">
                    <Search className="w-3 h-3 text-slate-400" />
                    <input
                      value={treeSearch}
                      onChange={e => setTreeSearch(e.target.value)}
                      placeholder="搜索文件…"
                      className="bg-transparent text-xs outline-none w-full text-slate-700"
                    />
                    {treeSearch && (
                      <button onClick={() => setTreeSearch('')} className="text-slate-400 hover:text-slate-600">
                        <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                </div>
                <div className="flex-1 overflow-y-auto p-1.5 space-y-0.5">
                  {displayedTree.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400">
                      {treeSearch ? '无匹配文件' : '目录为空或无法读取'}
                    </div>
                  ) : (
                    displayedTree.map(node => (
                      <FileTreeNodeItem
                        key={node.path}
                        node={node}
                        selectedPath={selectedFile}
                        onSelectFile={p => setSelectedFile(p)}
                      />
                    ))
                  )}
                </div>
              </div>

              {/* Right Code Viewer */}
              <div className="flex-1 flex flex-col min-w-0 bg-slate-900 text-slate-200">
                {selectedFile ? (
                  <>
                    <div className="px-4 py-2 border-b border-slate-800 bg-slate-950 flex items-center justify-between text-xs">
                      <div className="flex items-center gap-2 truncate font-mono text-slate-400">
                        <span>{selectedFile.replace(repoInfo?.workingDir || '', '')}</span>
                      </div>
                      <button
                        type="button"
                        onClick={async () => {
                          if (!fileContent) return;
                          await navigator.clipboard.writeText(fileContent);
                          setCopiedFile(true);
                          setTimeout(() => setCopiedFile(false), 2000);
                        }}
                        className="text-[11px] text-slate-400 hover:text-slate-200 flex items-center gap-1 px-2 py-0.5 rounded hover:bg-slate-800 transition-colors"
                      >
                        {copiedFile ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                        <span>{copiedFile ? '已复制' : '复制内容'}</span>
                      </button>
                    </div>
                    <div className="flex-1 p-4 overflow-auto font-mono text-xs leading-relaxed select-text">
                      {fileLoading ? (
                        <div className="flex items-center justify-center py-12 gap-2 text-slate-400">
                          <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                          <span>读取文件中…</span>
                        </div>
                      ) : (
                        <pre className="whitespace-pre">{fileContent || '// 空文件'}</pre>
                      )}
                    </div>
                  </>
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center text-slate-500 text-xs gap-2">
                    <FileText className="w-8 h-8 opacity-40" />
                    <span>从左侧文件树中点击任意代码或文件进行查看</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 2: DOCUMENTS */}
          {tab === 'docs' && (
            <div className="flex-1 flex min-h-0 overflow-hidden">
              {/* Left Doc List */}
              <div className="w-64 border-r border-slate-200 bg-white flex flex-col flex-shrink-0">
                <div className="p-3 border-b border-slate-200 font-semibold text-xs text-slate-700 flex items-center gap-1.5">
                  <BookOpen className="w-3.5 h-3.5 text-indigo-600" />
                  <span>项目说明与文档列表</span>
                </div>
                <div className="flex-1 overflow-y-auto p-2 space-y-1">
                  {!repoInfo?.documents || repoInfo.documents.length === 0 ? (
                    <div className="py-8 text-center text-xs text-slate-400">
                      未探测到 Markdown 说明文档
                    </div>
                  ) : (
                    repoInfo.documents.map(d => {
                      const isSel = selectedDoc?.path === d.path;
                      return (
                        <div
                          key={d.path}
                          onClick={() => setSelectedDoc(d)}
                          className={`p-2 rounded-lg cursor-pointer text-xs transition-colors ${
                            isSel
                              ? 'bg-indigo-50 border border-indigo-200 text-indigo-900 font-medium'
                              : 'hover:bg-slate-50 text-slate-700'
                          }`}
                        >
                          <div className="flex items-center justify-between mb-0.5">
                            <span className="font-semibold truncate">{d.name}</span>
                            <span className={`text-[9px] px-1.5 py-0.2 rounded font-mono ${
                              d.category === 'readme' ? 'bg-emerald-100 text-emerald-800' :
                              d.category === 'design' ? 'bg-purple-100 text-purple-800' : 'bg-slate-100 text-slate-600'
                            }`}>
                              {d.category}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-400 truncate font-mono">
                            {d.relativePath}
                          </div>
                        </div>
                      );
                    })
                  )}
                </div>
              </div>

              {/* Right Doc Viewer */}
              <div className="flex-1 flex flex-col min-w-0 bg-white overflow-hidden">
                {selectedDoc ? (
                  docLoading ? (
                    <div className="flex items-center justify-center py-12 gap-2 text-slate-400 text-xs">
                      <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                      <span>渲染文档中…</span>
                    </div>
                  ) : (
                    <>
                      <div className="px-6 py-2.5 border-b border-slate-100 bg-slate-50/70 flex items-center justify-between gap-2 shrink-0">
                        <span className="font-mono text-[11px] text-slate-500 truncate">{selectedDoc.path}</span>
                        <div className="flex items-center gap-1 bg-slate-200/70 p-0.5 rounded-md text-[11px]">
                          <button
                            type="button"
                            onClick={() => setDocRawMode(false)}
                            className={`px-2 py-0.5 rounded cursor-pointer ${!docRawMode ? 'bg-white text-indigo-700 font-medium shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}
                          >
                            Markdown 渲染
                          </button>
                          <button
                            type="button"
                            onClick={() => setDocRawMode(true)}
                            className={`px-2 py-0.5 rounded cursor-pointer ${docRawMode ? 'bg-white text-indigo-700 font-medium shadow-2xs' : 'text-slate-600 hover:text-slate-900'}`}
                          >
                            原文源码
                          </button>
                        </div>
                      </div>
                      <div className="flex-1 p-6 overflow-y-auto">
                        {docRawMode ? (
                          <pre className="text-xs font-mono bg-slate-900 text-slate-100 rounded-lg p-4 overflow-x-auto whitespace-pre-wrap leading-relaxed">
                            {docContent || '（空文档）'}
                          </pre>
                        ) : (
                          <div className="prose max-w-none text-sm">
                            <ReactMarkdown remarkPlugins={[remarkGfm]}>
                              {docContent || '*（空文档）*'}
                            </ReactMarkdown>
                          </div>
                        )}
                      </div>
                    </>
                  )
                ) : (
                  <div className="flex-1 flex flex-col items-center justify-center py-20 text-slate-400 text-xs">
                    <span>从左侧选择文档进行查看</span>
                  </div>
                )}
              </div>
            </div>
          )}

          {/* TAB 3: GIT DIFF & CHANGES */}
          {tab === 'diff' && (
            <div className="flex-1 flex flex-col min-h-0 overflow-y-auto p-4 space-y-3">
              {/* Diff Header */}
              <div className="flex items-center justify-between bg-white border border-slate-200 rounded-lg p-3">
                <div className="flex items-center gap-2">
                  <span className="font-semibold text-slate-900 text-xs flex items-center gap-1.5">
                    <GitCompare className="w-4 h-4 text-indigo-600" />
                    当前代码改动与差异
                  </span>
                  <span className="text-xs text-slate-500 font-mono">
                    ({diffData?.statusSummary || repoInfo?.statusSummary || '未提交修改'})
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={loadGitDiff}
                    disabled={diffLoading}
                    className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100"
                  >
                    <RefreshCw className={`w-3.5 h-3.5 ${diffLoading ? 'animate-spin' : ''}`} />
                    <span>重新比对</span>
                  </button>
                  <button
                    type="button"
                    onClick={async () => {
                      if (!diffData?.diff) return;
                      await navigator.clipboard.writeText(diffData.diff);
                      setCopiedDiff(true);
                      setTimeout(() => setCopiedDiff(false), 2000);
                    }}
                    className="text-xs text-slate-600 hover:text-slate-900 flex items-center gap-1 px-2 py-1 rounded hover:bg-slate-100"
                  >
                    {copiedDiff ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                    <span>复制 Diff</span>
                  </button>
                </div>
              </div>

              {/* Changed files pills */}
              {repoInfo?.uncommittedFiles && repoInfo.uncommittedFiles.length > 0 && (
                <div className="flex items-center gap-1.5 flex-wrap bg-white border border-slate-200 rounded-lg p-2.5">
                  <span className="text-slate-500 text-xs">变动文件清单 ({repoInfo.uncommittedFiles.length}):</span>
                  {repoInfo.uncommittedFiles.map((f, i) => (
                    <span
                      key={i}
                      className={`inline-flex items-center gap-1 font-mono text-[11px] px-2 py-0.5 rounded border ${
                        f.status === 'untracked' ? 'bg-amber-50 border-amber-200 text-amber-800' :
                        f.status === 'staged' ? 'bg-emerald-50 border-emerald-200 text-emerald-800' :
                        f.status === 'deleted' ? 'bg-rose-50 border-rose-200 text-rose-800' :
                        'bg-blue-50 border-blue-200 text-blue-800'
                      }`}
                    >
                      <span className="font-bold opacity-75">{f.status[0].toUpperCase()}</span>
                      <span>{f.file}</span>
                    </span>
                  ))}
                </div>
              )}

              {/* Unified Diff Box */}
              <div className="bg-slate-950 border border-slate-800 rounded-lg p-3 text-slate-200 font-mono text-xs max-h-72 overflow-auto select-text leading-relaxed">
                {diffLoading ? (
                  <div className="py-8 text-center text-slate-400 flex items-center justify-center gap-2">
                    <Loader2 className="w-4 h-4 animate-spin text-indigo-400" />
                    <span>分析代码差异中…</span>
                  </div>
                ) : diffData?.diff ? (
                  diffData.diff.split('\n').map((line, idx) => {
                    let lineClass = 'text-slate-300';
                    if (line.startsWith('+') && !line.startsWith('+++')) {
                      lineClass = 'text-emerald-400 bg-emerald-950/40 px-1 rounded-xs';
                    } else if (line.startsWith('-') && !line.startsWith('---')) {
                      lineClass = 'text-rose-400 bg-rose-950/40 px-1 rounded-xs';
                    } else if (line.startsWith('@@')) {
                      lineClass = 'text-indigo-400 font-semibold bg-indigo-950/50 px-1 my-0.5 block rounded-xs';
                    } else if (line.startsWith('diff ') || line.startsWith('index ') || line.startsWith('commit ')) {
                      lineClass = 'text-amber-300/80 font-bold';
                    }
                    return (
                      <div key={idx} className={`${lineClass} whitespace-pre-wrap break-all`}>
                        {line || ' '}
                      </div>
                    );
                  })
                ) : (
                  <div className="text-slate-400 italic py-4 text-center">暂无代码改动</div>
                )}
              </div>

              {/* Commit & Push Form */}
              <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-2">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-semibold text-slate-700 flex items-center gap-1.5">
                    <GitCommit className="w-3.5 h-3.5 text-indigo-600" />
                    一键 Commit & Push 本地改动
                  </span>
                </div>
                <div className="flex items-center gap-2">
                  <input
                    value={commitMsg}
                    onChange={e => setCommitMsg(e.target.value)}
                    placeholder="输入提交说明 (如: feat: 完善项目结构与文档检视能力)…"
                    className="flex-1 px-3 py-1.5 border border-slate-300 rounded text-xs outline-none focus:border-indigo-500 font-mono"
                    onKeyDown={e => { if (e.key === 'Enter') handleCommit(false); }}
                  />
                  <button
                    type="button"
                    onClick={() => handleCommit(false)}
                    disabled={committing || !commitMsg.trim()}
                    className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-white disabled:opacity-50 rounded text-xs font-medium transition-colors"
                  >
                    {committing ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : '本地 Commit'}
                  </button>
                  <button
                    type="button"
                    onClick={() => handleCommit(true)}
                    disabled={committing || !commitMsg.trim()}
                    className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 text-white disabled:opacity-50 rounded text-xs font-medium transition-colors shadow-xs"
                  >
                    Commit & Push
                  </button>
                </div>
              </div>

              {/* Recent Commits */}
              {repoInfo?.recentCommits && repoInfo.recentCommits.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-lg p-3">
                  <div className="text-xs font-semibold text-slate-700 mb-2 flex items-center gap-1">
                    <GitCommit className="w-3.5 h-3.5 text-slate-500" />
                    <span>最近提交记录 (Git Log)</span>
                  </div>
                  <div className="space-y-1.5">
                    {repoInfo.recentCommits.slice(0, 8).map(c => (
                      <div key={c.sha} className="flex items-center justify-between text-xs py-1 border-b border-slate-100 last:border-none">
                        <div className="flex items-center gap-2 truncate">
                          <span className="font-mono text-indigo-600 bg-indigo-50 px-1.5 py-0.5 rounded text-[11px]">
                            {c.sha.slice(0, 7)}
                          </span>
                          <span className="text-slate-800 font-medium truncate">{c.subject}</span>
                        </div>
                        <div className="text-[11px] text-slate-400 flex items-center gap-2 flex-shrink-0">
                          <span>{c.author}</span>
                          <span>{c.date}</span>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* TAB: AI CODE REVIEW */}
          {tab === 'review' && (
            <div className="flex-1 overflow-auto p-4 max-w-4xl mx-auto w-full">
              <CodeReviewPanel
                boardId={board.id}
                report={reviewReport}
                onRefreshReview={() => loadRepoCodeReview(true)}
                isReviewing={reviewLoading}
              />
            </div>
          )}

          {/* TAB 4: GIT CLI CONSOLE */}
          {tab === 'git' && (
            <div className="flex-1 flex flex-col min-h-0 p-4 space-y-3">
              {/* Quick Actions */}
              <div className="bg-white border border-slate-200 rounded-lg p-3">
                <div className="text-xs font-semibold text-slate-700 mb-2">常用 Git 命令快捷执行</div>
                <div className="flex items-center gap-2 flex-wrap">
                  {[
                    'git status',
                    'git log --oneline -n 10',
                    'git diff',
                    'git branch -a',
                    'git remote -v',
                    'git pull',
                    'git fetch'
                  ].map(cmd => (
                    <button
                      key={cmd}
                      type="button"
                      onClick={() => {
                        setGitCmdInput(cmd);
                        handleRunGitCmd(cmd);
                      }}
                      disabled={gitRunning}
                      className="px-2.5 py-1 bg-slate-100 hover:bg-slate-200 text-slate-700 rounded text-xs font-mono font-medium border border-slate-200 transition-colors cursor-pointer"
                    >
                      {cmd}
                    </button>
                  ))}
                </div>
              </div>

              {/* Command Input Box */}
              <div className="flex items-center gap-2 bg-slate-900 border border-slate-800 rounded-lg p-2.5">
                <span className="text-emerald-400 font-mono font-bold text-xs select-none">$</span>
                <input
                  value={gitCmdInput}
                  onChange={e => setGitCmdInput(e.target.value)}
                  onKeyDown={e => { if (e.key === 'Enter') handleRunGitCmd(gitCmdInput); }}
                  placeholder="输入任何 git 命令，例如 git status 或 git checkout main…"
                  className="flex-1 bg-transparent text-slate-100 font-mono text-xs outline-none"
                />
                <button
                  type="button"
                  onClick={() => handleRunGitCmd(gitCmdInput)}
                  disabled={gitRunning || !gitCmdInput.trim()}
                  className="px-3 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded text-xs font-medium flex items-center gap-1 transition-colors cursor-pointer"
                >
                  {gitRunning ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Terminal className="w-3.5 h-3.5" />}
                  <span>执行</span>
                </button>
              </div>

              {/* Terminal Console Output */}
              <div className="flex-1 bg-slate-950 border border-slate-800 rounded-lg p-3 text-slate-200 font-mono text-xs overflow-auto flex flex-col select-text leading-relaxed">
                <div className="flex items-center justify-between pb-2 mb-2 border-b border-slate-800 text-[11px] text-slate-500">
                  <div className="flex items-center gap-2">
                    <span className="w-2 h-2 rounded-full bg-emerald-500" />
                    <span>工作目录: {repoInfo?.workingDir || board.working_dir || '未指定（使用默认目录）'}</span>
                  </div>
                  {lastGitCode !== null && (
                    <span className={lastGitCode === 0 ? 'text-emerald-400' : 'text-rose-400'}>
                      Exit: {lastGitCode}
                    </span>
                  )}
                </div>
                <pre className="flex-1 whitespace-pre-wrap">{gitOutput}</pre>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
