import { Router } from 'express';
import { sha256Hex } from '../../lib/crypto';
import { requireAuth, requireRole } from '../../middleware/auth';
import { validate } from '../../middleware/validate';
import { auditRequest } from '../audit/audit.service';
import { idParamSchema } from '../loans/loan.schemas';
import { repaymentSchema, stkConfirmPinSchema, stkPushSchema, type RepaymentInput, type StkConfirmPinInput, type StkPushInput } from './repayment.schemas';
import { confirmStkPin, getStkStatus, handleDarajaCallback, initiateStkPush } from './mpesa.service';
import { recordRepayment } from './repayment.service';
import { getStatement, renderStatementPdf, statementCsv } from './statement.service';

/**
 * Repayment and statement routes.
 *
 * A held repayment returns 202: the claim was recorded, the money was not
 * applied, and staff must review it. That distinction matters in a
 * dispute, so it is explicit in the status code rather than hidden in a
 * success payload.
 */
export const repaymentsRouter = Router();

repaymentsRouter.post(
  '/loans/:id/repayments',
  requireAuth,
  requireRole('staff', 'borrower'),
  validate(idParamSchema, 'params'),
  validate(repaymentSchema),
  async (req, res) => {
    const result = await recordRepayment(req.user!, req.params.id as string, req.body as RepaymentInput, req);
    res.status(result.held ? 202 : 201).json(result);
  },
);

repaymentsRouter.post(
  '/loans/:id/mpesa/stk-push',
  requireAuth,
  requireRole('borrower'),
  validate(idParamSchema, 'params'),
  validate(stkPushSchema),
  async (req, res) => {
    const result = await initiateStkPush(req.user!, req.params.id as string, req.body as StkPushInput, req);
    res.status(201).json(result);
  },
);

repaymentsRouter.post(
  '/loans/:id/mpesa/confirm-pin',
  requireAuth,
  requireRole('borrower'),
  validate(idParamSchema, 'params'),
  validate(stkConfirmPinSchema),
  async (req, res) => {
    const result = await confirmStkPin(req.user!, req.params.id as string, req.body as StkConfirmPinInput, req);
    res.status(result.held ? 202 : 200).json(result);
  },
);

repaymentsRouter.get(
  '/loans/:id/mpesa/status/:requestId',
  requireAuth,
  requireRole('borrower'),
  async (req, res) => {
    const status = await getStkStatus(req.user!, req.params.id as string, req.params.requestId as string);
    res.json(status);
  },
);

repaymentsRouter.post('/mpesa/callback', async (req, res) => {
  await handleDarajaCallback(req.body, req);
  res.json({ ResultCode: 0, ResultDesc: 'Accepted' });
});

repaymentsRouter.get('/loans/:id/statement', requireAuth, validate(idParamSchema, 'params'), async (req, res) => {
  const statement = await getStatement(req.user!, req.params.id as string);
  await auditRequest(req, 'statement.generated', 'loan', req.params.id as string, {
    ref: statement.ref,
    format: 'json',
  });
  res.json({ statement });
});

repaymentsRouter.get('/loans/:id/statement.pdf', requireAuth, validate(idParamSchema, 'params'), async (req, res) => {
  const { pdf, statement } = await renderStatementPdf(req.user!, req.params.id as string);
  await auditRequest(req, 'statement.generated', 'loan', req.params.id as string, {
    ref: statement.ref,
    format: 'pdf',
    sha256: sha256Hex(pdf),
  });
  res.setHeader('X-Document-SHA256', sha256Hex(pdf));
  res.type('application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="${statement.ref}-statement.pdf"`);
  res.send(pdf);
});

repaymentsRouter.get('/loans/:id/statement.csv', requireAuth, validate(idParamSchema, 'params'), async (req, res) => {
  const statement = await getStatement(req.user!, req.params.id as string);
  const csv = statementCsv(statement);
  await auditRequest(req, 'statement.generated', 'loan', req.params.id as string, {
    ref: statement.ref,
    format: 'csv',
    sha256: sha256Hex(csv),
  });
  res.type('text/csv');
  res.setHeader('Content-Disposition', `attachment; filename="${statement.ref}-statement.csv"`);
  res.send(csv);
});
