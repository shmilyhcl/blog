/**
 * Skill Governance Service
 * Integrates Codex/Agent Project Creation Governance (codex-skills-export @ commit 8e1d168)
 * Provides autonomous skill recommendations, dependency resolution, lockfile tracking,
 * and tech stack skill application into target project directories.
 */
import path from 'path';
import fs from 'fs';
import { execFile } from 'child_process';
import { promisify } from 'util';

const execFileAsync = promisify(execFile);

export interface GovernanceRecommendation {
  requested: string[];
  resolved: string[];
  actions: Array<{ skill: string; action: string; destination: string }>;
  evidence: Record<string, string[]>;
  recommended_optional: string[];
}

export interface GovernancePlanResult {
  requested: string[];
  resolved: string[];
  actions: Array<{ skill: string; action: string; destination: string }>;
  evidence?: Record<string, string[]>;
  recommended_optional?: string[];
}

export interface GovernanceApplyResult {
  success: boolean;
  resolved: string[];
  installedSkills: string[];
  output: string;
  error?: string;
}

export interface ProjectGovernanceStatus {
  isGoverned: boolean;
  lockfilePath?: string;
  agentsMdPath?: string;
  installedSkills: string[];
  version?: string;
  updatedAt?: string;
}

export class SkillGovernanceService {
  private static getGovernanceScriptPath(): string {
    const candidatePaths = [
      path.resolve(process.cwd(), 'governance/codex-skills-export/project-creation-governance/scripts/install_project_skills.py'),
      path.resolve('/tmp/codex-skills-export/project-creation-governance/scripts/install_project_skills.py'),
    ];

    for (const p of candidatePaths) {
      if (fs.existsSync(p)) return p;
    }
    throw new Error(`治理工具脚本未找到，请确认已拉取 codex-skills-export`);
  }

  private static getCatalogDir(): string {
    const scriptPath = this.getGovernanceScriptPath();
    return path.resolve(path.dirname(scriptPath), '../catalog');
  }

  /**
   * List all skills available in the catalog across profiles, capabilities, workflows, etc.
   */
  static listCatalog(): { categories: Record<string, string[]>; totalCount: number } {
    const catalogDir = this.getCatalogDir();
    if (!fs.existsSync(catalogDir)) {
      return { categories: {}, totalCount: 0 };
    }

    const categories: Record<string, string[]> = {};
    let totalCount = 0;
    const subdirs = fs.readdirSync(catalogDir, { withFileTypes: true });

    for (const d of subdirs) {
      if (!d.isDirectory()) continue;
      const catPath = path.join(catalogDir, d.name);
      const skills = fs.readdirSync(catPath, { withFileTypes: true })
        .filter(item => item.isDirectory())
        .map(item => item.name);
      categories[d.name] = skills;
      totalCount += skills.length;
    }

    return { categories, totalCount };
  }

  /**
   * Recommend suitable skills based on project directory inspection and user requirement prompt.
   */
  static async recommendSkills(targetDir: string, prompt?: string): Promise<GovernanceRecommendation> {
    const script = this.getGovernanceScriptPath();
    const args = ['recommend', targetDir];
    if (prompt && prompt.trim()) {
      args.push('--prompt', prompt.trim());
    }

    try {
      const { stdout } = await execFileAsync('python3', [script, ...args], {
        cwd: path.dirname(script),
        maxBuffer: 10 * 1024 * 1024,
      });

      const parsed = JSON.parse(stdout.trim());
      return parsed as GovernanceRecommendation;
    } catch (err: any) {
      const msg = err.stderr || err.stdout || err.message;
      throw new Error(`推荐治理技能失败: ${msg}`);
    }
  }

  /**
   * Preview actions and dependencies before applying.
   */
  static async planSkills(targetDir: string, skills: string[]): Promise<GovernancePlanResult> {
    const script = this.getGovernanceScriptPath();
    const args = ['plan', targetDir, '--skills', skills.join(',')];

    try {
      const { stdout } = await execFileAsync('python3', [script, ...args], {
        cwd: path.dirname(script),
        maxBuffer: 10 * 1024 * 1024,
      });

      const parsed = JSON.parse(stdout.trim());
      return parsed as GovernancePlanResult;
    } catch (err: any) {
      const msg = err.stderr || err.stdout || err.message;
      throw new Error(`生成技能选配计划失败: ${msg}`);
    }
  }

  /**
   * Apply skills directly into target project repository (.agents/skills/*, AGENTS.md, governance.lock.json).
   */
  static async applySkills(targetDir: string, skills: string[]): Promise<GovernanceApplyResult> {
    const script = this.getGovernanceScriptPath();
    if (!fs.existsSync(targetDir)) {
      fs.mkdirSync(targetDir, { recursive: true });
    }

    const args = ['apply', targetDir, '--skills', skills.join(',')];

    try {
      const { stdout } = await execFileAsync('python3', [script, ...args], {
        cwd: path.dirname(script),
        maxBuffer: 10 * 1024 * 1024,
      });

      // Probe installed skills
      const status = this.getProjectGovernanceStatus(targetDir);

      return {
        success: true,
        resolved: skills,
        installedSkills: status.installedSkills,
        output: stdout,
      };
    } catch (err: any) {
      const msg = err.stderr || err.stdout || err.message;
      return {
        success: false,
        resolved: skills,
        installedSkills: [],
        output: '',
        error: `应用治理技能失败: ${msg}`,
      };
    }
  }

  /**
   * Check whether a project directory already has governance installed and list active skills.
   */
  static getProjectGovernanceStatus(targetDir: string): ProjectGovernanceStatus {
    const lockfilePath = path.join(targetDir, '.agents/governance.lock.json');
    const agentsMdPath = path.join(targetDir, 'AGENTS.md');
    const skillsDir = path.join(targetDir, '.agents/skills');

    if (!fs.existsSync(lockfilePath)) {
      return {
        isGoverned: false,
        installedSkills: [],
      };
    }

    let installedSkills: string[] = [];
    let version: string | undefined;
    let updatedAt: string | undefined;

    try {
      const content = JSON.parse(fs.readFileSync(lockfilePath, 'utf-8'));
      if (content.skills && typeof content.skills === 'object') {
        installedSkills = Object.keys(content.skills);
      }
      version = content.version || content.catalog_version;
      updatedAt = content.updated_at || content.created_at;
    } catch {}

    if (installedSkills.length === 0 && fs.existsSync(skillsDir)) {
      try {
        installedSkills = fs.readdirSync(skillsDir).filter(f => !f.startsWith('.'));
      } catch {}
    }

    return {
      isGoverned: true,
      lockfilePath,
      agentsMdPath: fs.existsSync(agentsMdPath) ? agentsMdPath : undefined,
      installedSkills,
      version,
      updatedAt,
    };
  }
}
