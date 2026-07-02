import React, { useState, useEffect } from 'react';
import { FolderOpen, GitCommit, FileText, RefreshCw, Layers, Calendar, Sparkles, CheckCircle, FileDown } from 'lucide-react';

interface ProjectMemory {
  workingDir: string;
  projectName?: string | null;
  techStack?: string | null;
  conventions?: string | null;
  progress?: string | null;
  lastUpdated?: string | null;
  totalRuns?: number;
  runCount?: number;
  latestRun?: any;
}

interface Commit { sha: string; author: string; date: string; subject: string }
interface FileEntry { name: string; isDirectory: boolean }

interface Props {
  onRefreshStatus: () => void;
}

const safeJson = async (res: Response) => {
  if (!res.ok) return null;
  const ct = res.headers.get('content-type') || '';
  if (!ct.includes('application/json')) return null;
  try { return await res.json(); } catch { return null; }
};

export default function ProjectsPanel({ onRefreshStatus }: Props) {
  const [projects, setProjects] = useState<ProjectMemory[]>([]);
  const [selectedDir, setSelectedDir] = useState<string | null>(null);
  const [detail, setDetail] = useState<{
    project: ProjectMemory;
    commits: Commit[];
    files: FileEntry[];
    runs: any[];
    designDoc: string | null;
    acceptanceReport: string | null;
  } | null>(null);
  const [loading, setLoading] = useState(false);
  const [openedFile, setOpenedFile] = useState<{ path: string; content: string } | null>(null);

  const fetchProjects = async () => {
    setLoading(true);
    try {
      const r = await fetch('/api/projects/list');
      const d = await safeJson(r);
      if (d && Array.isArray(d.projects)) {
        setProjects(d.projects);
        if (!selectedDir && d.projects.length > 0) {
          setSelectedDir(d.projects[0].workingDir);
        }
      }
    } finally {
      setLoading(false);
    }
  };

  const fetchDetail = async (dir: string) => {
    setOpenedFile(null);
    try {
      const [projR, fileR] = await Promise.all([
        fetch(`/api/projects?dir=${encodeURIComponent(dir)}`),
        fetch(`/api/projects/${encodeURIComponent(dir)}/detail`)
      ]);
      const projD = await safeJson(projR);
      const detailD = await safeJson(fileR);

      if (projD && projD.project) {
        setDetail({
          project: projD.project,
          commits: projD.commits || [],
          files: projD.files || [],
          runs: detailD?.runs || [],
          designDoc: detailD?.designDoc || null,
          acceptanceReport: detailD?.acceptanceReport || null
        });
      } else {
        setDetail(null);
      }
    } catch {
      setDetail(null);
    }
  };

  const openFile = async (name: string) => {
    if (!detail) return;
    const full = `${detail.project.workingDir}/${name}`;
    try {
      const r = await fetch(`/api/project/file?path=${encodeURIComponent(full)}`);
      const d = await safeJson(r);
      if (d && typeof d.content === 'string') setOpenedFile({ path: full, content: d.content });
    } catch {}
  };

  useEffect(() => { fetchProjects(); }, []);
  useEffect(() => { if (selectedDir) fetchDetail(selectedDir); }, [selectedDir]);

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
      {/* Left: project list */}
      <div className="lg:col-span-3 space-y-3">
        <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-3 shadow-sm">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2">
            <div className="flex items-center gap-2 text-slate-700">
              <FolderOpen className="w-4 h-4 text-indigo-500" />
              <h3 className="text-xs font-semibold uppercase tracking-wide">已记忆项目</h3>
            </div>
            <button onClick={fetchProjects} className="p-1 text-slate-400 hover:text-slate-600 hover:bg-slate-100 rounded-lg transition-all cursor-pointer">
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
          <div className="space-y-1.5 max-h-[70vh] overflow-y-auto custom-scrollbar pt-1">
            {projects.length === 0 ? (
              <div className="text-center py-6 text-[11px] text-slate-400 font-mono">
                尚无项目记忆。<br />在「开发者助手」启动一次 claude-real 模式即可记录。
              </div>
            ) : projects.map(p => (
              <div
                key={p.workingDir}
                onClick={() => setSelectedDir(p.workingDir)}
                className={`p-2.5 rounded-lg border cursor-pointer transition-all hover-lift ${
                  selectedDir === p.workingDir
                    ? 'bg-indigo-50 border-indigo-200'
                    : 'bg-slate-50/50 border-slate-100 hover:bg-slate-50 hover:border-slate-200'
                }`}
              >
                <div className="text-xs font-semibold text-slate-800 truncate">{p.projectName || p.workingDir.split('/').pop()}</div>
                <div className="text-[10px] text-slate-400 font-mono truncate" title={p.workingDir}>{p.workingDir}</div>
                <div className="flex items-center gap-2 pt-1 text-[10px] text-slate-500">
                  <span className="bg-indigo-100 text-indigo-700 px-1.5 py-0.5 rounded-md font-mono font-semibold">{p.runCount ?? p.totalRuns ?? 0} runs</span>
                  {p.lastUpdated && <span className="text-slate-400">{new Date(p.lastUpdated).toLocaleDateString()}</span>}
                  {p.latestRun && (
                    <span className={`px-1.5 py-0.5 rounded-md font-mono font-semibold ${
                      p.latestRun.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                      p.latestRun.status === 'failed' ? 'bg-rose-100 text-rose-700' :
                      'bg-blue-100 text-blue-700'
                    }`}>{p.latestRun.status === 'completed' ? '✅' : p.latestRun.status === 'failed' ? '❌' : '⏳'}</span>
                  )}
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Right: detail */}
      <div className="lg:col-span-9 space-y-4">
        {!detail ? (
          <div className="bg-white rounded-xl border border-slate-200 p-8 shadow-sm text-center text-slate-400 font-mono text-sm">
            选择左侧一个项目以查看详情
          </div>
        ) : (
          <>
            <div className="bg-white rounded-xl border border-slate-200 p-5 shadow-sm space-y-4">
              <div className="flex items-start justify-between border-b border-slate-100 pb-3">
                <div>
                  <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-indigo-500" />
                    {detail.project.projectName || detail.project.workingDir.split('/').pop()}
                  </h2>
                  <p className="text-[11px] text-slate-500 font-mono mt-0.5">{detail.project.workingDir}</p>
                </div>
                <div className="text-right text-[10px] text-slate-500 font-mono space-y-0.5">
                  <div>更新: {detail.project.lastUpdated ? new Date(detail.project.lastUpdated).toLocaleString() : '-'}</div>
                  <div>累计 <span className="font-bold text-indigo-600">{detail.project.totalRuns ?? 0}</span> 次 run</div>
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5">
                    <Layers className="w-3 h-3" /> 技术栈
                  </div>
                  <div className="text-[12px] text-slate-700 leading-relaxed whitespace-pre-wrap p-2 bg-slate-50 rounded border border-slate-100">
                    {detail.project.techStack || '(尚未记录)'}
                  </div>
                </div>
                <div className="space-y-1">
                  <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5">
                    <FileText className="w-3 h-3" /> 项目约定
                  </div>
                  <div className="text-[12px] text-slate-700 leading-relaxed whitespace-pre-wrap p-2 bg-slate-50 rounded border border-slate-100">
                    {detail.project.conventions || '(尚未记录)'}
                  </div>
                </div>
              </div>

              <div className="space-y-1">
                <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5">
                  <Calendar className="w-3 h-3" /> 进度时间线
                </div>
                <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap p-2 bg-slate-50 rounded border border-slate-100 max-h-[260px] overflow-y-auto custom-scrollbar leading-relaxed">
                  {detail.project.progress || '(尚无进度记录)'}
                </pre>
              </div>

              {/* Design Doc & Acceptance Report */}
              {(detail.designDoc || detail.acceptanceReport) && (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-2 border-t border-slate-100">
                  {detail.designDoc && (
                    <div className="space-y-1">
                      <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5">
                        📐 架构设计
                      </div>
                      <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap p-2 bg-slate-50 rounded border border-slate-100 max-h-[200px] overflow-y-auto">{detail.designDoc.slice(0, 1000)}{detail.designDoc.length > 1000 ? '...' : ''}</pre>
                    </div>
                  )}
                  {detail.acceptanceReport && (
                    <div className="space-y-1">
                      <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5">
                        ✅ 验收报告
                      </div>
                      <pre className="text-[11px] text-slate-700 font-mono whitespace-pre-wrap p-2 bg-emerald-50 rounded border border-emerald-100 max-h-[200px] overflow-y-auto">{detail.acceptanceReport.slice(0, 1000)}{detail.acceptanceReport.length > 1000 ? '...' : ''}</pre>
                    </div>
                  )}
                </div>
              )}

              {/* Runs History */}
              {detail.runs && detail.runs.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-2">
                  <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5">
                    🚀 历史运行 ({detail.runs.length})
                  </div>
                  <div className="space-y-1 max-h-[200px] overflow-y-auto custom-scrollbar">
                    {detail.runs.slice(0, 10).map((run: any) => (
                      <div key={run.id} className="text-[11px] p-2 bg-slate-50 rounded border border-slate-100 flex items-center justify-between">
                        <div>
                          <span className="font-mono text-indigo-600 font-bold">{run.id}</span>
                          <span className="text-slate-400 ml-2 text-[10px]">{new Date(run.createdAt).toLocaleString()}</span>
                        </div>
                        <span className={`px-1.5 py-0.5 rounded-md text-[9px] font-mono font-semibold ${
                          run.status === 'completed' ? 'bg-emerald-100 text-emerald-700' :
                          run.status === 'failed' ? 'bg-rose-100 text-rose-700' :
                          run.status === 'interrupted' ? 'bg-amber-100 text-amber-700' :
                          'bg-blue-100 text-blue-700'
                        }`}>
                          {run.status === 'completed' ? '✅ 完成' : run.status === 'failed' ? '❌ 失败' : run.status === 'interrupted' ? '⚠️ 中断' : '⏳ 运行中'}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {/* Commits */}
              <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm space-y-2">
                <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5 border-b border-slate-100 pb-2">
                  <GitCommit className="w-3 h-3" /> Git 提交 ({detail.commits.length})
                </div>
                <div className="space-y-1.5 max-h-[280px] overflow-y-auto custom-scrollbar">
                  {detail.commits.length === 0 ? (
                    <div className="text-[11px] text-slate-400 font-mono p-2">(尚无提交)</div>
                  ) : detail.commits.map(c => (
                    <div key={c.sha} className="text-[11px] p-2 bg-slate-50 rounded border border-slate-100 hover:bg-slate-100 transition-all">
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-indigo-600 font-bold">{c.sha.slice(0, 7)}</span>
                        <span className="text-slate-400 text-[10px]">{new Date(c.date).toLocaleString()}</span>
                      </div>
                      <div className="text-slate-700 mt-0.5 truncate" title={c.subject}>{c.subject}</div>
                    </div>
                  ))}
                </div>
              </div>

              {/* Files */}
              <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm space-y-2">
                <div className="text-[10px] uppercase font-bold text-slate-500 flex items-center gap-1.5 border-b border-slate-100 pb-2">
                  <FileText className="w-3 h-3" /> 文件 ({detail.files.length})
                </div>
                <div className="space-y-1 max-h-[280px] overflow-y-auto custom-scrollbar">
                  {detail.files.length === 0 ? (
                    <div className="text-[11px] text-slate-400 font-mono p-2">(空目录或无权读)</div>
                  ) : detail.files.map(f => (
                    <div
                      key={f.name}
                      onClick={() => !f.isDirectory && openFile(f.name)}
                      className={`text-[11px] px-2 py-1 rounded font-mono flex items-center gap-2 ${
                        f.isDirectory ? 'text-slate-500' : 'cursor-pointer text-slate-700 hover:bg-indigo-50 hover:text-indigo-700'
                      }`}
                    >
                      <span>{f.isDirectory ? '📁' : '📄'}</span>
                      <span className="truncate">{f.name}</span>
                    </div>
                  ))}
                </div>
              </div>
            </div>

            {openedFile && (
              <div className="bg-slate-950 rounded-xl border border-slate-800 shadow-lg overflow-hidden">
                <div className="bg-slate-900/80 backdrop-blur border-b border-slate-800 px-4 py-2 flex items-center justify-between">
                  <span className="text-[11px] font-mono text-slate-400 truncate">{openedFile.path}</span>
                  <button onClick={() => setOpenedFile(null)} className="text-slate-500 hover:text-slate-300 text-xs">关闭</button>
                </div>
                <pre className="p-3 text-[11px] font-mono text-slate-300 leading-relaxed whitespace-pre-wrap max-h-[400px] overflow-y-auto custom-scrollbar">
                  {openedFile.content}
                </pre>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
