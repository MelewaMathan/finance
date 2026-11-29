/**
 * Notifications API routes.
 *
 * GET  /notifications          – list the caller's notifications (newest first, paginated)
 * POST /notifications/:id/read – mark one notification read
 * POST /notifications/read-all – mark all as read
 * GET  /notifications/unread-count – lightweight count for the bell badge
 */
import { Router } from 'express';
import { requireAuth } from '../../middleware/auth';
import { query, queryOne } from '../../db/pool';
import { notFound } from '../../lib/errors';

export const notificationsRouter = Router();

notificationsRouter.get('/notifications/unread-count', requireAuth, async (req, res) => {
  const row = await queryOne<{ count: string }>(
    `SELECT COUNT(*) AS count FROM notifications WHERE user_id = $1 AND read_at IS NULL`,
    [req.user!.id],
  );
  res.json({ count: parseInt(row?.count ?? '0', 10) });
});

notificationsRouter.get('/notifications', requireAuth, async (req, res) => {
  const page     = Math.max(1, parseInt((req.query.page as string) ?? '1', 10));
  const pageSize = Math.min(50, Math.max(1, parseInt((req.query.pageSize as string) ?? '20', 10)));
  const offset   = (page - 1) * pageSize;

  const rows = await query<{
    id: string;
    loan_id: string | null;
    installment_id: string | null;
    type: string;
    title: string;
    body: string;
    read_at: Date | null;
    created_at: Date;
    total_count: string;
  }>(
    `SELECT id, loan_id, installment_id, type, title, body, read_at, created_at,
            COUNT(*) OVER() AS total_count
       FROM notifications
      WHERE user_id = $1
      ORDER BY created_at DESC
      LIMIT $2 OFFSET $3`,
    [req.user!.id, pageSize, offset],
  );

  res.json({
    items: rows.map((r) => ({
      id:            r.id,
      loanId:        r.loan_id,
      installmentId: r.installment_id,
      type:          r.type,
      title:         r.title,
      body:          r.body,
      read:          Boolean(r.read_at),
      createdAt:     r.created_at,
    })),
    page,
    pageSize,
    total: parseInt(rows[0]?.total_count ?? '0', 10),
  });
});

notificationsRouter.post('/notifications/read-all', requireAuth, async (req, res) => {
  await query(
    `UPDATE notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL`,
    [req.user!.id],
  );
  res.json({ ok: true });
});

notificationsRouter.post('/notifications/:id/read', requireAuth, async (req, res) => {
  const updated = await queryOne<{ id: string }>(
    `UPDATE notifications SET read_at = now()
      WHERE id = $1 AND user_id = $2 AND read_at IS NULL
      RETURNING id`,
    [req.params.id, req.user!.id],
  );
  if (!updated) throw notFound('Notification not found or already read');
  res.json({ ok: true });
});

