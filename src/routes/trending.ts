import { Router, Request, Response } from 'express';
import {
  TRENDING_PLATFORMS,
  getTrendingItems,
  pushItemToBoard,
  dispatchItemToAgent,
  saveItemToKnowledge,
  TrendingCategory
} from '../services/trendingService';

const router = Router();

// GET /api/trending/platforms
router.get('/platforms', (_req: Request, res: Response) => {
  res.json({ ok: true, platforms: TRENDING_PLATFORMS });
});

// GET /api/trending/items
router.get('/items', async (req: Request, res: Response) => {
  try {
    const platform = typeof req.query.platform === 'string' ? req.query.platform : undefined;
    const category = typeof req.query.category === 'string' ? (req.query.category as TrendingCategory) : undefined;
    const forceRefresh = req.query.refresh === 'true' || req.query.refresh === '1';

    const items = await getTrendingItems(platform, category, forceRefresh);
    res.json({ ok: true, items, count: items.length });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message || '获取热点失败' });
  }
});

// POST /api/trending/push-to-board
router.post('/push-to-board', async (req: Request, res: Response) => {
  try {
    const { boardId, item, sprintId, priority } = req.body;
    if (!boardId || !item || !item.title) {
      return res.status(400).json({ ok: false, error: '缺少 boardId 或 item' });
    }
    const card = await pushItemToBoard({ boardId, item, sprintId, priority });
    res.json({ ok: true, card });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message || '导入看板失败' });
  }
});

// POST /api/trending/dispatch-to-agent
router.post('/dispatch-to-agent', async (req: Request, res: Response) => {
  try {
    const { item, workingDir, boardId, sprintId } = req.body;
    if (!item || !item.title) {
      return res.status(400).json({ ok: false, error: '缺少 item 信息' });
    }
    const result = await dispatchItemToAgent({ item, workingDir, boardId, sprintId });
    res.json({ ok: true, run: result.run, card: result.card });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message || '派发 Agent 调研失败' });
  }
});

// POST /api/trending/save-to-knowledge
router.post('/save-to-knowledge', async (req: Request, res: Response) => {
  try {
    const { item } = req.body;
    if (!item || !item.url) {
      return res.status(400).json({ ok: false, error: '缺少 item 或 url' });
    }
    const doc = await saveItemToKnowledge(item);
    res.json({ ok: true, doc });
  } catch (err: any) {
    res.status(500).json({ ok: false, error: err.message || '保存知识库失败' });
  }
});

// POST /api/trending/digest/send — manually fire the trending morning digest
// (ignores trending_digest_enabled; still respects Feishu quiet hours).
router.post('/digest/send', async (_req: Request, res: Response) => {
  try {
    const { sendTrendingDigest } = await import('../services/dailyDigestService');
    const result = await sendTrendingDigest(true);
    res.json(result);
  } catch (err: any) {
    res.status(500).json({ ok: false, reason: err.message || '晨报发送失败' });
  }
});

export default router;
