import { z } from 'zod';
import { moneySchema } from '../../middleware/validate';

/** Repayment input contract. */
export const repaymentSchema = z.object({
  amountCents: moneySchema,
  method: z.enum(['cash', 'mobile_money', 'bank']).default('mobile_money'),
  mobileTxnCode: z.string().trim().max(40).optional(),
  occurredAt: z
    .string()
    .trim()
    .refine((value) => !Number.isNaN(Date.parse(value)), 'must be an ISO timestamp')
    .optional(),
  note: z.string().trim().max(300).optional(),
});

export type RepaymentInput = z.infer<typeof repaymentSchema>;

export const stkPushSchema = z.object({
  phone: z.string().trim().min(9, 'enter a valid M-Pesa phone number').max(20),
  amountCents: moneySchema,
});

export const stkConfirmPinSchema = z.object({
  requestId: z.string().uuid('invalid payment request id'),
  pin: z.string().trim().regex(/^\d{4}$/, 'M-Pesa PIN must be 4 digits'),
});

export type StkPushInput = z.infer<typeof stkPushSchema>;
export type StkConfirmPinInput = z.infer<typeof stkConfirmPinSchema>;
