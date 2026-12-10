import type { Request } from 'express';
import { query, queryOne } from '../../db/pool';
import { notFound } from '../../lib/errors';
import { auditRequest } from '../audit/audit.service';
import type { Role } from '../../types/express';

export type FeedbackCategory = 'general' | 'bug' | 'feature' | 'loan_experience' | 'support';
export type FeedbackStatus = 'open' | 'reviewed' | 'resolved';

interface Actor {
  id: string;
  role: Role;
}

interface FeedbackRow {
  id: string;
  user_id: string;
  author_role: Role;
  author_name: string;
  author_email: string;
  category: FeedbackCategory;
  rating: number;
  subject: string;
  message: string;
  status: FeedbackStatus;
  admin_response: string | null;
  responded_by: string | null;
  responded_by_name: string | null;
  responded_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

function toFeedbackDto(row: FeedbackRow) {
  return {
    id: row.id,
    userId: row.user_id,
    authorRole: row.author_role,
    authorName: row.author_name,
    authorEmail: row.author_email,
    category: row.category,
    rating: row.rating,
    subject: row.subject,
    message: row.message,
    status: row.status,
    adminResponse: row.admin_response,
    respondedByName: row.responded_by_name,
    respondedAt: row.responded_at ? new Date(row.responded_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function listFeedback(
  actor: Actor,
  filters: { status?: FeedbackStatus; category?: FeedbackCategory } = {},
) {
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (actor.role === 'borrower') {
    params.push(actor.id);
    conditions.push(`f.user_id = $${params.length}`);
  }
  if (filters.status) {
    params.push(filters.status);
    conditions.push(`f.status = $${params.length}`);
  }
  if (filters.category) {
    params.push(filters.category);
    conditions.push(`f.category = $${params.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
  const rows = await query<FeedbackRow>(
    `SELECT f.*,
            u.full_name AS author_name,
            u.email     AS author_email,
            r.full_name AS responded_by_name
       FROM feedback_entries f
       JOIN users u ON u.id = f.user_id
       LEFT JOIN users r ON r.id = f.responded_by
       ${where}
      ORDER BY f.created_at DESC
      LIMIT 100`,
    params,
  );

  const totalCount = rows.length;
  const openCount = rows.filter((row) => row.status === 'open').length;
  const averageRating =
    totalCount > 0 ? Number((rows.reduce((sum, row) => sum + row.rating, 0) / totalCount).toFixed(1)) : 0;

  return {
    items: rows.map(toFeedbackDto),
    summary: {
      total: totalCount,
      open: openCount,
      averageRating,
    },
  };
}

export async function createFeedback(
  actor: Actor,
  input: {
    category: FeedbackCategory;
    rating: number;
    subject: string;
    message: string;
  },
  req: Request,
) {
  const inserted = await queryOne<{ id: string }>(
    `INSERT INTO feedback_entries (user_id, author_role, category, rating, subject, message)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING id`,
    [actor.id, actor.role, input.category, input.rating, input.subject.trim(), input.message.trim()],
  );
  if (!inserted) throw notFound('Could not save feedback');

  await auditRequest(req, 'feedback.submitted', 'feedback', inserted.id, {
    category: input.category,
    rating: input.rating,
    role: actor.role,
  });

  const row = await queryOne<FeedbackRow>(
    `SELECT f.*,
            u.full_name AS author_name,
            u.email     AS author_email,
            r.full_name AS responded_by_name
       FROM feedback_entries f
       JOIN users u ON u.id = f.user_id
       LEFT JOIN users r ON r.id = f.responded_by
      WHERE f.id = $1`,
    [inserted.id],
  );
  if (!row) throw notFound('Feedback entry not found');
  return toFeedbackDto(row);
}

export async function respondToFeedback(
  actor: Actor,
  feedbackId: string,
  input: { status: FeedbackStatus; adminResponse?: string },
  req: Request,
) {
  const responseText = input.adminResponse?.trim() || null;
  const updated = await queryOne<{ id: string }>(
    `UPDATE feedback_entries
        SET status = $2,
            admin_response = COALESCE($3, admin_response),
            responded_by = $4,
            responded_at = now(),
            updated_at = now()
      WHERE id = $1
      RETURNING id`,
    [feedbackId, input.status, responseText, actor.id],
  );
  if (!updated) throw notFound('Feedback entry not found');

  await auditRequest(req, 'feedback.updated', 'feedback', feedbackId, {
    status: input.status,
    hasResponse: Boolean(responseText),
  });

  const row = await queryOne<FeedbackRow>(
    `SELECT f.*,
            u.full_name AS author_name,
            u.email     AS author_email,
            r.full_name AS responded_by_name
       FROM feedback_entries f
       JOIN users u ON u.id = f.user_id
       LEFT JOIN users r ON r.id = f.responded_by
      WHERE f.id = $1`,
    [feedbackId],
  );
  if (!row) throw notFound('Feedback entry not found');
  return toFeedbackDto(row);
}
