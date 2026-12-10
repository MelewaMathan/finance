import { api } from './api';

export type FeedbackCategory = 'general' | 'bug' | 'feature' | 'loan_experience' | 'support';
export type FeedbackStatus = 'open' | 'reviewed' | 'resolved';

export interface FeedbackItem {
  id: string;
  userId: string;
  authorRole: 'borrower' | 'staff' | 'admin';
  authorName: string;
  authorEmail: string;
  category: FeedbackCategory;
  rating: number;
  subject: string;
  message: string;
  status: FeedbackStatus;
  adminResponse: string | null;
  respondedByName: string | null;
  respondedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface FeedbackListResponse {
  items: FeedbackItem[];
  summary: {
    total: number;
    open: number;
    averageRating: number;
  };
}

export const CATEGORY_LABEL: Record<FeedbackCategory, string> = {
  general: 'General',
  bug: 'Bug report',
  feature: 'Feature request',
  loan_experience: 'Loan experience',
  support: 'Support',
};

export const STATUS_LABEL: Record<FeedbackStatus, string> = {
  open: 'Open',
  reviewed: 'Reviewed',
  resolved: 'Resolved',
};

export const STATUS_TONE: Record<FeedbackStatus, 'warning' | 'info' | 'success'> = {
  open: 'warning',
  reviewed: 'info',
  resolved: 'success',
};

export function listFeedback(filters: { status?: FeedbackStatus; category?: FeedbackCategory } = {}) {
  const params = new URLSearchParams();
  if (filters.status) params.set('status', filters.status);
  if (filters.category) params.set('category', filters.category);
  const qs = params.toString();
  return api<FeedbackListResponse>(`/feedback${qs ? `?${qs}` : ''}`);
}

export function submitFeedback(input: {
  category: FeedbackCategory;
  rating: number;
  subject: string;
  message: string;
}) {
  return api<{ item: FeedbackItem }>('/feedback', { method: 'POST', body: input });
}

export function respondFeedback(id: string, input: { status: FeedbackStatus; adminResponse?: string }) {
  return api<{ item: FeedbackItem }>(`/feedback/${id}`, { method: 'PATCH', body: input });
}
