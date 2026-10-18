import { Card } from '../types';
import { getSetting } from '../db/sqlite';
import { getCurrentBranch, getRecentCommits } from '../projectTooling';

export interface ReleaseApprovalRequest {
  boardId: string;
  version: string;
  title: string;
  description: string;
  cardIds: string[];
  cards: Card[];
  applicant: string;
  workingDir: string;
  webhookUrl?: string;
}

export interface ReleaseApprovalResult {
  success: boolean;
  approvalId: string;
  version: string;
  message: string;
  summary: string;
  status: 'pending' | 'submitted' | 'approved';
}

// Memory cache for recent release approvals
const releaseApprovalHistory: Array<ReleaseApprovalResult & { createdAt: string; cards: string[] }> = [];

export function listReleaseApprovals(boardId: string) {
  return releaseApprovalHistory;
}

/**
 * Trigger Feishu Release Approval and broadcast approval card to release group
 */
export async function createReleaseApproval(
  req: ReleaseApprovalRequest
): Promise<ReleaseApprovalResult> {
  const approvalId = `rel-${Date.now()}`;
  const branch = await getCurrentBranch(req.workingDir).catch(() => 'main');
  const recentCommits = await getRecentCommits(req.workingDir, 5).catch(() => []);

  const cardListStr = req.cards.length > 0
    ? req.cards.map(c => `- **${c.title}** (${c.status})`).join('\n')
    : '(未指定关联卡片)';

  const commitListStr = recentCommits.length > 0
    ? recentCommits.map(c => `- \`${c.sha.slice(0, 7)}\` ${c.subject}`).join('\n')
    : '(无最近提交)';

  const summary = [
    `### 🚀 发版上线审批单 [${req.version}]`,
    `**申请人**：${req.applicant}`,
    `**分支**：\`${branch}\``,
    `**发版说明**：\n${req.description}`,
    `\n**包含需求/变更清单 (${req.cards.length})**：\n${cardListStr}`,
    `\n**最新 Commit 记录**：\n${commitListStr}`,
  ].join('\n');

  // Push to Feishu Webhook / Approval Channel
  const webhookUrl =
    req.webhookUrl ||
    getSetting('feishu_webhook_url', '') ||
    getSetting('lark_webhook_url', '') ||
    process.env.FEISHU_WEBHOOK_URL ||
    process.env.LARK_WEBHOOK_URL;

  let broadcastOk = false;
  if (webhookUrl) {
    try {
      const cardPayload = {
        msg_type: 'interactive',
        card: {
          config: { wide_screen_mode: true },
          header: {
            title: {
              tag: 'plain_text',
              content: `🚀【发版上线审批】${req.version} - ${req.title.slice(0, 20)}`,
            },
            template: 'purple',
          },
          elements: [
            {
              tag: 'div',
              text: {
                tag: 'lark_md',
                content: summary,
              },
            },
            {
              tag: 'action',
              actions: [
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: '✅ 同意发布' },
                  type: 'primary',
                  value: { action: 'approve', approvalId },
                },
                {
                  tag: 'button',
                  text: { tag: 'plain_text', content: '❌ 驳回申请' },
                  type: 'danger',
                  value: { action: 'reject', approvalId },
                },
              ],
            },
          ],
        },
      };

      const res = await fetch(webhookUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(cardPayload),
      });
      broadcastOk = res.ok;
    } catch {}
  }

  const result: ReleaseApprovalResult = {
    success: true,
    approvalId,
    version: req.version,
    message: broadcastOk
      ? '发版审批单已提交并推送至飞书群交互卡片，等待审核人员放行！'
      : '发版审批单已在看板内生成（未配置 Webhook 或推送降级）',
    summary,
    status: 'submitted',
  };

  releaseApprovalHistory.unshift({
    ...result,
    createdAt: new Date().toISOString(),
    cards: req.cardIds,
  });

  return result;
}
