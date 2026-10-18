import { getSetting } from '../db/sqlite';
import { Card } from '../types';

export interface BroadcastOptions {
  webhookUrl?: string;
  card: Card;
  eventType?: 'done' | 'review' | 'manual';
  summary?: string;
  gitSha?: string;
  branch?: string;
}

/**
 * Send an interactive card message to a Feishu/Lark group via webhook
 */
export async function sendLarkCardBroadcast(
  options: BroadcastOptions
): Promise<{ success: boolean; message: string }> {
  const webhookUrl =
    options.webhookUrl ||
    getSetting('feishu_webhook_url', '') ||
    getSetting('lark_webhook_url', '') ||
    process.env.FEISHU_WEBHOOK_URL ||
    process.env.LARK_WEBHOOK_URL;

  if (!webhookUrl) {
    return {
      success: false,
      message: '未配置飞书群机器人 Webhook 地址（请在设置或环境变量中配置 FEISHU_WEBHOOK_URL）',
    };
  }

  const { card, eventType = 'manual', summary, gitSha, branch } = options;

  let titlePrefix = '【研发任务进展】';
  let headerColor = 'blue';

  if (eventType === 'done' || card.status === 'done') {
    titlePrefix = '🎉【任务研发完成】';
    headerColor = 'green';
  } else if (eventType === 'review' || card.status === 'review') {
    titlePrefix = '🔍【任务待代码评审/验收】';
    headerColor = 'turquoise';
  }

  const lines: string[] = [
    `**任务名称**：${card.title}`,
    `**当前状态**：\`${card.status}\``,
  ];

  if (branch) lines.push(`**关联分支**：\`${branch}\``);
  if (gitSha) lines.push(`**最新 Commit**：\`${gitSha.slice(0, 7)}\``);
  if (summary) lines.push(`**成果摘要**：\n> ${summary}`);

  if (card.external_url) {
    lines.push(`**原始任务**：[点击在飞书中打开](${card.external_url})`);
  }

  const cardPayload = {
    msg_type: 'interactive',
    card: {
      config: {
        wide_screen_mode: true,
      },
      header: {
        title: {
          tag: 'plain_text',
          content: `${titlePrefix} ${card.title.slice(0, 30)}`,
        },
        template: headerColor,
      },
      elements: [
        {
          tag: 'div',
          text: {
            tag: 'lark_md',
            content: lines.join('\n'),
          },
        },
      ],
    },
  };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(cardPayload),
    });

    const data = await res.json().catch(() => ({}));
    if (res.ok && (data.code === 0 || data.StatusCode === 0 || data.ok)) {
      return { success: true, message: '已成功向飞书群推送通知卡片' };
    }

    return {
      success: false,
      message: `飞书推送响应异常: ${JSON.stringify(data)}`,
    };
  } catch (err: any) {
    return {
      success: false,
      message: `推送网络异常: ${err?.message || err}`,
    };
  }
}
