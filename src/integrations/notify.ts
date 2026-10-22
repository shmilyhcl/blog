/**
 * Feishu webhook notifications for the card pipeline — reuses the same
 * `feishu_webhook_url` setting the agent runner notifies with, so one
 * configuration covers run completion AND acceptance outcomes.
 * Best-effort: failures are logged, never thrown.
 */
import { getSetting } from '../db/sqlite';

/**
 * Check if the given date/time falls within quiet hours (e.g. "22:00-08:00").
 */
export function isWithinQuietHours(quietRange: string, date: Date = new Date()): boolean {
  if (!quietRange || !quietRange.includes('-')) return false;
  const [startStr, endStr] = quietRange.split('-');
  const [startH, startM] = (startStr || '').split(':').map(v => parseInt(v, 10));
  const [endH, endM] = (endStr || '').split(':').map(v => parseInt(v, 10));

  if (isNaN(startH) || isNaN(startM) || isNaN(endH) || isNaN(endM)) return false;

  const currentMinutes = date.getHours() * 60 + date.getMinutes();
  const startMinutes = startH * 60 + startM;
  const endMinutes = endH * 60 + endM;

  if (startMinutes > endMinutes) {
    // Crosses midnight, e.g. 22:00 -> 08:00
    return currentMinutes >= startMinutes || currentMinutes < endMinutes;
  } else {
    // Within same day, e.g. 12:00 -> 14:00
    return currentMinutes >= startMinutes && currentMinutes < endMinutes;
  }
}

export async function notifyFeishu(title: string, mdLines: string[], opts?: {
  success?: boolean;
}): Promise<boolean> {
  const webhookUrl = getSetting('feishu_webhook_url', '');
  if (!webhookUrl) return false;

  // Global notification switch (defaults to true)
  const enabled = getSetting('notifications_enabled', 'true') !== 'false';
  if (!enabled) return false;

  // Quiet hours guard
  const quietHours = getSetting('notifications_quiet_hours', '');
  if (quietHours && isWithinQuietHours(quietHours)) {
    console.log(`[notify] 当前处于静默时段 (${quietHours})，跳过推送`);
    return false;
  }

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
