import { z } from 'zod';

/** Review-queue filters. `status=all` is what the forensic view asks for. */
export const flagQuerySchema = z.object({
  status: z.enum(['open', 'cleared', 'confirmed', 'all']).default('open'),
  severity: z.enum(['low', 'medium', 'high', 'critical']).optional(),
  loanId: z.string().uuid('must be a valid id').optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

/**
 * A resolution is a judgement, so a note is mandatory. "Cleared" without a
 * reason is indistinguishable from a rubber stamp six months later.
 */
export const resolveFlagSchema = z.object({
  resolution: z.enum(['cleared', 'confirmed']),
  note: z.string().trim().min(5, 'explain the decision').max(500),
});

/**
 * Releasing a hold moves real money, so it is a separate, explicitly named
 * action rather than a side effect of clearing a flag.
 */
export const holdDecisionSchema = z.object({
  decision: z.enum(['release', 'reject']),
  note: z.string().trim().min(5, 'explain the decision').max(500),
});

export type FlagQuery = z.infer<typeof flagQuerySchema>;
export type ResolveFlagInput = z.infer<typeof resolveFlagSchema>;
export type HoldDecisionInput = z.infer<typeof holdDecisionSchema>;

/** Alert inbox filter: the badge counts unread, the list can show everything. */
export const alertQuerySchema = z.object({
  unread: z.enum(['true', 'false']).default('false'),
});

export const createEscalationSchema = z.object({
  loanId: z.string().uuid('must be a valid loan id').optional(),
  flagId: z.string().uuid('must be a valid flag id').optional(),
  severity: z.enum(['low', 'medium', 'high', 'critical']).default('high'),
  title: z.string().trim().min(3, 'provide a short title').max(150),
  message: z.string().trim().min(5, 'describe what looks suspicious').max(1000),
});

export const updateEscalationSchema = z.object({
  status: z.enum(['investigating', 'resolved']),
  note: z.string().trim().min(5, 'explain the action taken').max(500),
});

export const createFraudReportSchema = z.object({
  recipientScope: z.enum(['both', 'finance_manager', 'admin']).default('both'),
  loanId: z.string().uuid('must be a valid loan id').optional(),
  flagId: z.string().uuid('must be a valid flag id').optional(),
  severity: z.enum(['low', 'medium', 'high', 'critical']).default('high'),
  title: z.string().trim().min(3, 'provide a report title').max(150),
  summary: z.string().trim().min(10, 'provide investigation details').max(2000),
  recommendedAction: z.string().trim().max(1000).optional(),
});

export const respondFraudReportSchema = z.object({
  action: z.enum(['acknowledge', 'resolve']),
  note: z.string().trim().min(3, 'provide a response note').max(1000),
});

export type AlertQuery = z.infer<typeof alertQuerySchema>;
export type CreateEscalationInput = z.infer<typeof createEscalationSchema>;
export type UpdateEscalationInput = z.infer<typeof updateEscalationSchema>;
export type CreateFraudReportInput = z.infer<typeof createFraudReportSchema>;
export type RespondFraudReportInput = z.infer<typeof respondFraudReportSchema>;
