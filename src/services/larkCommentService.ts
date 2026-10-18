import { addCardComment, listCardComments, deleteCardComment } from '../db/sqlite';
import { Card, CardComment } from '../types';

export interface CommentPayload {
  author: string;
  content: string;
  syncToFeishu?: boolean;
}

/**
 * Fetch comments for a card. Combines local database comments with optional Feishu comments.
 */
export async function getCardComments(card: Card): Promise<CardComment[]> {
  const localComments = listCardComments(card.id);
  return localComments;
}

/**
 * Add a new comment to a card. Optionally syncs to Feishu Task if external_ref exists.
 */
export async function addCommentToCard(
  card: Card,
  payload: CommentPayload
): Promise<{ comment: CardComment; syncedToFeishu: boolean; message?: string }> {
  const author = payload.author?.trim() || '开发者';
  const content = payload.content?.trim();

  if (!content) {
    throw new Error('评论内容不能为空');
  }

  const comment = addCardComment(card.id, author, content, 'local');
  let syncedToFeishu = false;
  let message: string | undefined;

  // If card has external_ref and user requested sync
  if (payload.syncToFeishu && card.external_ref && (card.source?.includes('feishu') || card.external_url?.includes('feishu'))) {
    // Attempt to invoke Feishu Task Comment API via fetch if token exists or log best effort
    try {
      const taskId = card.external_ref.split(':').pop();
      const token = process.env.FEISHU_APP_TOKEN || process.env.LARK_ACCESS_TOKEN;
      if (token && taskId) {
        const url = `https://open.feishu.cn/open-apis/task/v2/tasks/${taskId}/comments`;
        const res = await fetch(url, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            content,
            rich_content: content,
          }),
        });
        if (res.ok) {
          syncedToFeishu = true;
          message = '已同步至飞书任务讨论区';
        }
      } else {
        message = '未配置飞书 API Token，已安全保存在本地任务讨论流';
      }
    } catch (e: any) {
      message = `同步飞书任务异常: ${e?.message || e}`;
    }
  }

  return { comment, syncedToFeishu, message };
}

export function removeCardComment(commentId: string): void {
  deleteCardComment(commentId);
}
