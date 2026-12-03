import { Router } from 'express';
import { requireAuth, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { idParamSchema } from '../loans/loan.schemas';
import {
  alertQuerySchema,
  createEscalationSchema,
  createFraudReportSchema,
  flagQuerySchema,
  holdDecisionSchema,
  resolveFlagSchema,
  respondFraudReportSchema,
  updateEscalationSchema,
} from './fraud.schemas';
import {
  createEscalation,
  createFraudReport,
  getFraudSummary,
  listAlerts,
  listEscalations,
  listFlags,
  listFraudReports,
  listLoanFlags,
  markAlertRead,
  resolveFlag,
  resolveHold,
  respondToFraudReport,
  updateEscalation,
} from './fraud.service';

/**
 * Fraud review + alert routes (M6).
 *
 * Reading the queue is staff/admin only; acting on it is institution staff's
 * responsibility because staff act for the institution. An admin
 * reviews the reviewer while remaining read-only.
 */
export const fraudRouter = Router();

fraudRouter.get('/fraud/summary', requireAuth, requireRole('staff', 'admin'), async (req, res) => {
  res.json({ summary: await getFraudSummary(req.user!) });
});

fraudRouter.get(
  '/fraud/flags',
  requireAuth,
  requireRole('staff', 'admin'),
  validate(flagQuerySchema, 'query'),
  async (req, res) => {
    const flags = await listFlags(req.user!, req.query as unknown as Parameters<typeof listFlags>[1]);
    res.json({ flags, count: flags.length });
  },
);

fraudRouter.post(
  '/fraud/flags/:id/resolve',
  requireAuth,
  requireRole('staff'),
  validate(idParamSchema, 'params'),
  validate(resolveFlagSchema, 'body'),
  async (req, res) => {
    const flag = await resolveFlag(req.user!, req.params.id as string, req.body, req);
    res.json({ flag });
  },
);

fraudRouter.get('/loans/:id/flags', requireAuth, validate(idParamSchema, 'params'), async (req, res) => {
  const flags = await listLoanFlags(req.user!, req.params.id as string);
  res.json({ flags, count: flags.length });
});

fraudRouter.post(
  '/loans/:id/holds/resolve',
  requireAuth,
  requireRole('staff'),
  validate(idParamSchema, 'params'),
  validate(holdDecisionSchema, 'body'),
  async (req, res) => {
    const result = await resolveHold(req.user!, req.params.id as string, req.body, req);
    res.json(result);
  },
);

fraudRouter.get('/alerts', requireAuth, validate(alertQuerySchema, 'query'), async (req, res) => {
  const unreadOnly = (req.query as unknown as { unread: 'true' | 'false' }).unread === 'true';
  res.json(await listAlerts(req.user!, unreadOnly));
});

fraudRouter.post('/alerts/:id/read', requireAuth, validate(idParamSchema, 'params'), async (req, res) => {
  const alert = await markAlertRead(req.user!, req.params.id as string);
  res.json({ alert });
});

// ---------------------------------------------------------------------------
// Staff -> Fraud Officer escalations
// ---------------------------------------------------------------------------

fraudRouter.get('/fraud/escalations', requireAuth, requireRole('staff', 'admin'), async (req, res) => {
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  const escalations = await listEscalations(req.user!, status);
  res.json({ escalations, count: escalations.length });
});

fraudRouter.post(
  '/fraud/escalations',
  requireAuth,
  requireRole('staff'),
  validate(createEscalationSchema, 'body'),
  async (req, res) => {
    const escalation = await createEscalation(req.user!, req.body, req);
    res.status(201).json({ escalation });
  },
);

fraudRouter.post(
  '/fraud/escalations/:id/status',
  requireAuth,
  requireRole('staff'),
  validate(idParamSchema, 'params'),
  validate(updateEscalationSchema, 'body'),
  async (req, res) => {
    const escalation = await updateEscalation(req.user!, req.params.id as string, req.body, req);
    res.json({ escalation });
  },
);

// ---------------------------------------------------------------------------
// Fraud Officer -> Finance Manager & Admin reports
// ---------------------------------------------------------------------------

fraudRouter.get('/fraud/reports', requireAuth, requireRole('staff', 'admin'), async (req, res) => {
  const reports = await listFraudReports(req.user!);
  res.json({ reports, count: reports.length });
});

fraudRouter.post(
  '/fraud/reports',
  requireAuth,
  requireRole('staff'),
  validate(createFraudReportSchema, 'body'),
  async (req, res) => {
    const report = await createFraudReport(req.user!, req.body, req);
    res.status(201).json({ report });
  },
);

fraudRouter.post(
  '/fraud/reports/:id/respond',
  requireAuth,
  requireRole('staff', 'admin'),
  validate(idParamSchema, 'params'),
  validate(respondFraudReportSchema, 'body'),
  async (req, res) => {
    const report = await respondToFraudReport(req.user!, req.params.id as string, req.body, req);
    res.json({ report });
  },
);
