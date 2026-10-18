import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../llm', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../llm')>();
  return {
    ...actual,
    callUnifiedLlm: vi.fn(),
  };
});

vi.mock('../projectTooling', () => ({
  getCardGitDiff: vi.fn(),
}));

vi.mock('../db/sqlite', () => ({
  createChecklistItem: vi.fn(() => 'chk_test_123'),
  getSetting: vi.fn(() => null),
  setSetting: vi.fn(),
}));

import { callUnifiedLlm } from '../llm';
import { getCardGitDiff } from '../projectTooling';
import { createChecklistItem } from '../db/sqlite';
import {
  runAiCodeReview,
  getLatestCodeReviewReport,
  adoptReviewIssueToChecklist,
} from './codeReviewService';

describe('codeReviewService', () => {
  const boardId = 'board_test_review';
  const cardId = 'card_test_review';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('returns clean passed report when working tree diff is empty', async () => {
    vi.mocked(getCardGitDiff).mockResolvedValue({
      diff: '',
      branch: 'main',
      filesChanged: [],
      statusSummary: 'clean',
    });

    const report = await runAiCodeReview({
      boardId,
      cardId,
      workingDir: '/dummy/path',
    });

    expect(report.passed).toBe(true);
    expect(report.score).toBe(100);
    expect(report.totalIssues).toBe(0);
    expect(report.issues).toHaveLength(0);
    expect(report.summary).toContain('工作区代码干净');
  });

  it('runs AI code review on git diff and parses structured issues', async () => {
    vi.mocked(getCardGitDiff).mockResolvedValue({
      diff: 'diff --git a/src/api.ts b/src/api.ts\n+const token = "secret_123";',
      branch: 'feat/test',
      filesChanged: ['src/api.ts'],
      statusSummary: '1 file changed',
    });

    const mockLlmResponse = JSON.stringify({
      score: 70,
      passed: false,
      summary: '检测到敏感密钥硬编码',
      issues: [
        {
          severity: 'blocker',
          file: 'src/api.ts',
          line: 1,
          title: '硬编码 Secret 密钥',
          description: '代码中包含了未加密硬编码的 Secret Token',
          suggestion: '请使用 process.env.TOKEN 读取环境变量',
        },
        {
          severity: 'warning',
          file: 'src/api.ts',
          line: 5,
          title: '缺少空指针校验',
          description: 'user 对象未做 null 检查即访问 id',
          suggestion: '使用 user?.id 可选链',
        },
      ],
    });

    vi.mocked(callUnifiedLlm).mockResolvedValue(mockLlmResponse);

    const report = await runAiCodeReview({
      boardId,
      cardId,
      workingDir: '/dummy/path',
      contextTitle: '添加 API 鉴权',
    });

    expect(report.passed).toBe(false);
    expect(report.totalIssues).toBe(2);
    expect(report.blockersCount).toBe(1);
    expect(report.warningsCount).toBe(1);
    expect(report.score).toBeLessThanOrEqual(70);
    expect(report.issues[0].title).toBe('硬编码 Secret 密钥');
    expect(report.issues[0].severity).toBe('blocker');

    // Verify it is cached and retrievable
    const cached = getLatestCodeReviewReport(boardId, cardId);
    expect(cached).toBeDefined();
    expect(cached?.id).toBe(report.id);
  });

  it('adoptReviewIssueToChecklist creates a checklist item and marks issue as adopted', async () => {
    const report = getLatestCodeReviewReport(boardId, cardId);
    expect(report).toBeDefined();
    const issueToAdopt = report!.issues[0];

    const result = adoptReviewIssueToChecklist(boardId, cardId, issueToAdopt.id);
    expect(result.success).toBe(true);
    expect(result.itemId).toBe('chk_test_123');
    expect(vi.mocked(createChecklistItem)).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createChecklistItem)).toHaveBeenCalledWith(
      expect.objectContaining({
        card_id: cardId,
        title: expect.stringContaining('【严重阻断】 (src/api.ts:1) 硬编码 Secret 密钥'),
      })
    );

    expect(issueToAdopt.adopted).toBe(true);
  });
});
