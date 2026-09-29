/**
 * Feishu webhook notifications for the card pipeline — reuses the same
 * `feishu_webhook_url` setting the agent runner notifies with, so one
 * configuration covers run completion AND acceptance outcomes.
 * Best-effort: failures are logged, never thrown.
 */
import { getSetting } from '../db/sqlite';

export async function notifyFeishu(title: string, mdLines: string[], opts?: {
  success?: boolean;
}): Promise<boolean> {
  const webhookUrl = getSetting('feishu_webhook_url', '');
  if (!webhookUrl) return false;

  const success = opts?.success ?? true;
  const payload = {
    msg_type: 'interactive',
    card: {
      header: {
        title: { tag: 'plain_text', content: `${success ? '✅' : '⚠️'} ${title.slice(0, 60)}` },
        template: success ? 'green' : 'red',
      },
      elements: [{
        tag: 'div',
        text: {
          tag: 'lark_md',
          content: `${mdLines.join('\n')}\n**时间:** ${new Date().toLocaleString('zh-CN')}`,
        },
      }],
    },
  };

  try {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    return res.ok;
  } catch (e: any) {
    console.warn('[notify] feishu webhook failed:', e?.message || e);
    return false;
  }
}
