import { Router } from 'express';
import { z } from 'zod';
import { requireAuth, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { clientIp, userAgent } from '../../middleware/requestContext';
import { getInstitutionLoanSettings, updateInstitutionLoanSettings } from './loanSettings.service';
import { listAdmins, reactivateAdmin, suspendAdmin } from './admin.service';
import { DEFAULT_STAFF_INVITE_CODES } from '../auth/auth.service';

/**
 * Admin-management endpoints — admin role required on every route.
 * Staff and borrowers receive 403 from requireRole('admin').
 */
export const adminRouter = Router();

// All routes in this file require admin role.
adminRouter.use(requireAuth, requireRole('admin'));

const statusActionSchema = z.object({
  action: z.enum(['suspend', 'reactivate']),
});

const loanSettingsSchema = z
  .object({
    interestRateBps: z.number().int().min(0).max(10_000),
    minPrincipalCents: z.number().int().positive().max(1_000_000_000),
    maxPrincipalCents: z.number().int().positive().max(1_000_000_000),
    maxInstallments: z.number().int().min(1).max(365),
    allowedFrequencies: z.array(z.enum(['daily', 'weekly', 'monthly'])).min(1).max(3),
    institutionName: z.string().trim().min(2).max(120),
    mpesaReceiverPhone: z.string().trim().min(9).max(20).optional(),
  })
  .refine((value) => value.minPrincipalCents <= value.maxPrincipalCents, {
    message: 'Minimum amount cannot exceed maximum amount',
    path: ['maxPrincipalCents'],
  })
  .refine((value) => new Set(value.allowedFrequencies).size === value.allowedFrequencies.length, {
    message: 'Repayment frequencies must be unique',
    path: ['allowedFrequencies'],
  });

adminRouter.get('/loan-settings', async (_req, res) => {
  res.json({ settings: await getInstitutionLoanSettings() });
});

adminRouter.get('/staff-invite-codes', async (_req, res) => {
  res.json({ codes: DEFAULT_STAFF_INVITE_CODES });
});

adminRouter.put('/loan-settings', validate(loanSettingsSchema), async (req, res) => {
  const settings = await updateInstitutionLoanSettings(
    req.user!.id,
    req.body as z.infer<typeof loanSettingsSchema>,
    req,
  );
  res.json({ settings });
});

/** List all admin accounts. */
adminRouter.get('/users', async (_req, res) => {
  const rows = await listAdmins();
  res.json({
    items: rows.map((r) => ({
      id: r.id,
      email: r.email,
      fullName: r.full_name,
      status: r.status,
      createdAt: r.created_at,
      lastLoginAt: r.last_login_at,
      mustChangePassword: r.must_change_password,
    })),
  });
});

/** Creating additional admin accounts is disabled — only one admin is permitted. */
adminRouter.post('/users', (_req, res) => {
  res.status(403).json({
    error: { code: 'FORBIDDEN', message: 'Only one administrator account is permitted in this system.' },
  });
});

/** Suspend or reactivate an admin. */
adminRouter.post(
  '/users/:id/status',
  validate(statusActionSchema),
  async (req, res) => {
    const { action } = req.body as z.infer<typeof statusActionSchema>;
    const context = {
      ip: clientIp(req),
      userAgent: userAgent(req),
      requestId: req.requestId,
    };
    if (action === 'suspend') {
      await suspendAdmin(req.user!.id, req.params.id as string, context);
    } else {
      await reactivateAdmin(req.user!.id, req.params.id as string, context);
    }
    res.json({ ok: true });
  },
);
