import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import {
  createFeedback,
  listFeedback,
  respondToFeedback,
  type FeedbackCategory,
  type FeedbackStatus,
} from './feedback.service';

const categoryEnum = z.enum(['general', 'bug', 'feature', 'loan_experience', 'support']);
const statusEnum = z.enum(['open', 'reviewed', 'resolved']);

const listQuerySchema = z.object({
  status: statusEnum.optional(),
  category: categoryEnum.optional(),
});

const createFeedbackSchema = z.object({
  category: categoryEnum,
  rating: z.number().int().min(1).max(5),
  subject: z.string().trim().min(3).max(120),
  message: z.string().trim().min(5).max(2000),
});

const respondFeedbackSchema = z.object({
  status: statusEnum,
  adminResponse: z.string().trim().max(2000).optional(),
});

const idParamSchema = z.object({
  id: z.string().uuid(),
});

export const feedbackRouter = Router();

feedbackRouter.get('/feedback', requireAuth, validate(listQuerySchema, 'query'), async (req, res) => {
  const q = req.query as { status?: FeedbackStatus; category?: FeedbackCategory };
  const result = await listFeedback(req.user!, q);
  res.json(result);
});

feedbackRouter.post('/feedback', requireAuth, requireRole('borrower'), validate(createFeedbackSchema), async (req, res) => {
  const body = req.body as z.infer<typeof createFeedbackSchema>;
  const item = await createFeedback(req.user!, body, req);
  res.status(201).json({ item });
});

feedbackRouter.patch(
  '/feedback/:id',
  requireAuth,
  requireRole('staff', 'admin'),
  validate(idParamSchema, 'params'),
  validate(respondFeedbackSchema),
  async (req, res) => {
    const body = req.body as z.infer<typeof respondFeedbackSchema>;
    const item = await respondToFeedback(req.user!, req.params.id as string, body, req);
    res.json({ item });
  },
);
