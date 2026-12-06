import crypto from 'node:crypto';
import type { Request } from 'express';
import { query, queryOne } from '../../db/pool';
import { maskValue } from '../../lib/crypto';
import { badRequest, conflict, notFound, unprocessable } from '../../lib/errors';
import { auditRequest } from '../audit/audit.service';
import { getInstitutionLoanSettings } from '../admin/loanSettings.service';
import { loadVisibleLoan, type Actor } from '../loans/loan.service';
import { accruePenalties } from './penalty.service';
import { recordRepayment } from './repayment.service';
import type { StkConfirmPinInput, StkPushInput } from './repayment.schemas';

/**
 * M-Pesa STK Push payment flow.
 *
 * When Daraja credentials (MPESA_CONSUMER_KEY, MPESA_CONSUMER_SECRET,
 * MPESA_SHORTCODE, MPESA_PASSKEY, MPESA_CALLBACK_URL) are set, sends a live
 * Safaricom STK Push to the borrower's handset. Otherwise runs in interactive
 * simulated mode where the borrower confirms with a 4-digit M-Pesa PIN prompt
 * in the UI, which generates a valid 10-character M-Pesa receipt and applies
 * the payment through `recordRepayment`.
 */
function darajaConfig() {
  const consumerKey = process.env.MPESA_CONSUMER_KEY;
  const consumerSecret = process.env.MPESA_CONSUMER_SECRET;
  const shortcode = process.env.MPESA_SHORTCODE;
  const partyB = process.env.MPESA_PARTY_B || shortcode;
  const passkey = process.env.MPESA_PASSKEY;
  const callbackUrl = process.env.MPESA_CALLBACK_URL;
  const transactionType =
    process.env.MPESA_TRANSACTION_TYPE === 'CustomerBuyGoodsOnline'
      ? 'CustomerBuyGoodsOnline'
      : 'CustomerPayBillOnline';
  const env = process.env.MPESA_ENV === 'production' ? 'production' : 'sandbox';
  const enabled = Boolean(consumerKey && consumerSecret && shortcode && passkey && callbackUrl);
  return { enabled, consumerKey, consumerSecret, shortcode, partyB, passkey, callbackUrl, transactionType, env };
}

export function normalizeMpesaPhone(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^\+?[\d -]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, '');
  const national = digits.startsWith('254')
    ? digits.slice(3)
    : digits.startsWith('0')
      ? digits.slice(1)
      : digits;
  if (!/^[71]\d{8}$/.test(national)) return null;
  return `254${national}`;
}

async function outstandingBalanceCents(loanId: string): Promise<number> {
  const row = await queryOne<{ outstanding: number }>(
    `SELECT COALESCE(SUM(
              principal_due_cents + interest_due_cents + penalty_accrued_cents
              - paid_principal_cents - paid_interest_cents - paid_penalty_cents), 0)::bigint AS outstanding
       FROM loan_installments WHERE loan_id = $1`,
    [loanId],
  );
  return Number(row?.outstanding ?? 0);
}

function generateMpesaReceiptCode(): string {
  // 10 uppercase alphanumeric characters starting with 'MP', matching /^[A-Z0-9]{10}$/.
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let suffix = '';
  const bytes = crypto.randomBytes(8);
  for (let i = 0; i < 8; i += 1) {
    suffix += chars[bytes[i] % chars.length];
  }
  return `MP${suffix}`;
}

async function sendDarajaStkPush(input: {
  phone254: string;
  amountKes: number;
  accountRef: string;
}): Promise<{ checkoutRequestId: string; merchantRequestId: string; customerMessage: string }> {
  const cfg = darajaConfig();
  const baseUrl = cfg.env === 'production' ? 'https://api.safaricom.co.ke' : 'https://sandbox.safaricom.co.ke';

  const authHeader = Buffer.from(`${cfg.consumerKey}:${cfg.consumerSecret}`).toString('base64');
  const tokenRes = await fetch(`${baseUrl}/oauth/v1/generate?grant_type=client_credentials`, {
    headers: { Authorization: `Basic ${authHeader}` },
  });
  if (!tokenRes.ok) {
    throw new Error('Could not authenticate with M-Pesa gateway');
  }
  const tokenData = (await tokenRes.json()) as { access_token?: string };
  if (!tokenData.access_token) throw new Error('M-Pesa gateway returned no access token');

  const now = new Date();
  const timestamp = [
    now.getUTCFullYear(),
    String(now.getUTCMonth() + 1).padStart(2, '0'),
    String(now.getUTCDate()).padStart(2, '0'),
    String(now.getUTCHours()).padStart(2, '0'),
    String(now.getUTCMinutes()).padStart(2, '0'),
    String(now.getUTCSeconds()).padStart(2, '0'),
  ].join('');
  const password = Buffer.from(`${cfg.shortcode}${cfg.passkey}${timestamp}`).toString('base64');

  const stkRes = await fetch(`${baseUrl}/mpesa/stkpush/v1/processrequest`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${tokenData.access_token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      BusinessShortCode: cfg.shortcode,
      Password: password,
      Timestamp: timestamp,
      TransactionType: cfg.transactionType,
      Amount: Math.round(input.amountKes),
      PartyA: input.phone254,
      PartyB: cfg.partyB,
      PhoneNumber: input.phone254,
      CallBackURL: cfg.callbackUrl,
      AccountReference: input.accountRef,
      TransactionDesc: `Loan repayment ${input.accountRef}`,
    }),
  });

  const stkData = (await stkRes.json()) as {
    CheckoutRequestID?: string;
    MerchantRequestID?: string;
    CustomerMessage?: string;
    errorMessage?: string;
  };
  if (!stkRes.ok || !stkData.CheckoutRequestID) {
    throw new Error(stkData.errorMessage ?? 'M-Pesa STK Push request failed');
  }

  return {
    checkoutRequestId: stkData.CheckoutRequestID,
    merchantRequestId: stkData.MerchantRequestID ?? '',
    customerMessage: stkData.CustomerMessage ?? 'Check your phone and enter your M-Pesa PIN.',
  };
}

export async function initiateStkPush(
  actor: Actor,
  loanId: string,
  input: StkPushInput,
  req: Request,
) {
  const loan = await loadVisibleLoan(actor, loanId);
  if (loan.status !== 'disbursed' && loan.status !== 'active') {
    throw conflict(`Payments can only be made on a disbursed loan (this loan is ${loan.status})`);
  }

  const phone254 = normalizeMpesaPhone(input.phone);
  if (!phone254) {
    throw badRequest('Enter a valid Kenyan M-Pesa number (e.g. 0712 345 678)');
  }

  await accruePenalties(loanId);
  const owed = await outstandingBalanceCents(loanId);
  if (owed <= 0) throw conflict('This loan has nothing left to repay');
  if (input.amountCents < 100) throw badRequest('Minimum M-Pesa payment is KES 1.00');
  if (input.amountCents > owed) {
    throw unprocessable(`Amount exceeds the outstanding balance of KES ${(owed / 100).toFixed(2)}`);
  }

  const cfg = darajaConfig();
  const settings = await getInstitutionLoanSettings();
  const receiverPhone = settings.mpesaReceiverPhone ?? '0748259528';
  let mode: 'daraja' | 'simulated' = 'simulated';
  let checkoutRequestId = `SIM_${crypto.randomUUID()}`;
  let merchantRequestId = `MR_${loan.ref}`;
  let customerMessage = 'Enter your 4-digit M-Pesa PIN to complete the payment.';

  if (cfg.enabled) {
    const pushed = await sendDarajaStkPush({
      phone254,
      amountKes: input.amountCents / 100,
      accountRef: loan.ref,
    });
    mode = 'daraja';
    checkoutRequestId = pushed.checkoutRequestId;
    merchantRequestId = pushed.merchantRequestId;
    customerMessage = pushed.customerMessage;
  }

  const created = await queryOne<{ id: string }>(
    `INSERT INTO mpesa_stk_requests
       (loan_id, borrower_id, phone_e164, amount_cents, mode, checkout_request_id, merchant_request_id, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'pending')
     RETURNING id`,
    [loanId, actor.id, `+${phone254}`, input.amountCents, mode, checkoutRequestId, merchantRequestId],
  );
  if (!created) throw new Error('Failed to create M-Pesa payment request');

  await auditRequest(req, 'mpesa.stk_initiated', 'loan', loanId, {
    requestId: created.id,
    ref: loan.ref,
    amountCents: input.amountCents,
    mode,
    receiverPhone,
    phoneMasked: maskValue(`+${phone254}`),
  });

  return {
    requestId: created.id,
    mode,
    checkoutRequestId,
    phoneMasked: maskValue(`+${phone254}`),
    amountCents: input.amountCents,
    paybill: cfg.shortcode ?? '400200',
    receiverPhone,
    institutionName: settings.institutionName,
    accountRef: loan.ref,
    customerMessage,
  };
}

export async function confirmStkPin(
  actor: Actor,
  loanId: string,
  input: StkConfirmPinInput,
  req: Request,
) {
  const row = await queryOne<{
    id: string;
    loan_id: string;
    borrower_id: string;
    amount_cents: number;
    mode: string;
    status: string;
  }>(
    `SELECT id, loan_id, borrower_id, amount_cents, mode, status
       FROM mpesa_stk_requests
      WHERE id = $1 AND loan_id = $2 AND borrower_id = $3`,
    [input.requestId, loanId, actor.id],
  );

  if (!row) throw notFound('M-Pesa payment prompt not found');
  if (row.status !== 'pending') throw conflict(`This M-Pesa payment is already ${row.status}`);
  if (row.mode !== 'simulated') {
    throw badRequest('Live M-Pesa prompts must be confirmed on your handset');
  }

  // PIN format (/^\d{4}$/) is already validated by Zod; never log or persist the PIN.
  const receiptCode = generateMpesaReceiptCode();

  const repaymentResult = await recordRepayment(
    actor,
    loanId,
    {
      amountCents: Number(row.amount_cents),
      method: 'mobile_money',
      mobileTxnCode: receiptCode,
    },
    req,
  );

  await query(
    `UPDATE mpesa_stk_requests
        SET status = 'completed',
            mpesa_receipt_code = $2,
            result_desc = 'Confirmed via M-Pesa PIN prompt',
            completed_at = now()
      WHERE id = $1`,
    [row.id, receiptCode],
  );

  await auditRequest(req, 'mpesa.stk_confirmed', 'loan', loanId, {
    requestId: row.id,
    receiptCode,
    amountCents: Number(row.amount_cents),
    held: repaymentResult.held,
  });

  return {
    receiptCode,
    ...repaymentResult,
  };
}

export async function getStkStatus(actor: Actor, loanId: string, requestId: string) {
  const row = await queryOne<{
    id: string;
    status: string;
    mode: string;
    amount_cents: number;
    mpesa_receipt_code: string | null;
    result_desc: string | null;
  }>(
    `SELECT id, status, mode, amount_cents, mpesa_receipt_code, result_desc
       FROM mpesa_stk_requests
      WHERE id = $1 AND loan_id = $2 AND borrower_id = $3`,
    [requestId, loanId, actor.id],
  );
  if (!row) throw notFound('M-Pesa payment request not found');
  return {
    requestId: row.id,
    status: row.status,
    mode: row.mode,
    amountCents: Number(row.amount_cents),
    receiptCode: row.mpesa_receipt_code,
    resultDesc: row.result_desc,
  };
}

export async function handleDarajaCallback(payload: unknown, req: Request): Promise<void> {
  const stk = (payload as {
    Body?: {
      stkCallback?: {
        CheckoutRequestID?: string;
        ResultCode?: number;
        ResultDesc?: string;
        CallbackMetadata?: { Item?: Array<{ Name?: string; Value?: unknown }> };
      };
    };
  })?.Body?.stkCallback;

  if (!stk?.CheckoutRequestID) return;

  const row = await queryOne<{
    id: string;
    loan_id: string;
    borrower_id: string;
    amount_cents: number;
    status: string;
  }>(
    `SELECT id, loan_id, borrower_id, amount_cents, status
       FROM mpesa_stk_requests
      WHERE checkout_request_id = $1`,
    [stk.CheckoutRequestID],
  );
  if (!row || row.status !== 'pending') return;

  if (stk.ResultCode !== 0) {
    await query(
      `UPDATE mpesa_stk_requests SET status = 'failed', result_desc = $2, completed_at = now() WHERE id = $1`,
      [row.id, stk.ResultDesc ?? 'Cancelled or failed on handset'],
    );
    return;
  }

  const receiptItem = stk.CallbackMetadata?.Item?.find((i) => i.Name === 'MpesaReceiptNumber');
  const receiptCode = typeof receiptItem?.Value === 'string' && receiptItem.Value.trim()
    ? receiptItem.Value.trim().toUpperCase()
    : generateMpesaReceiptCode();

  await recordRepayment(
    { id: row.borrower_id, role: 'borrower' },
    row.loan_id,
    {
      amountCents: Number(row.amount_cents),
      method: 'mobile_money',
      mobileTxnCode: receiptCode,
    },
    req,
  );

  await query(
    `UPDATE mpesa_stk_requests
        SET status = 'completed',
            mpesa_receipt_code = $2,
            result_desc = $3,
            completed_at = now()
      WHERE id = $1`,
    [row.id, receiptCode, stk.ResultDesc ?? 'Confirmed via M-Pesa'],
  );
}
