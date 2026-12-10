import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Alert, Badge, Card, EmptyState, Field, PageHeader, Select, Spinner, TextInput } from '../../components/ui';
import { ROLE_LABEL, useAuth } from '../../lib/auth';
import { formatDate } from '../../lib/format';
import {
  CATEGORY_LABEL,
  listFeedback,
  respondFeedback,
  STATUS_LABEL,
  STATUS_TONE,
  submitFeedback,
  type FeedbackCategory,
  type FeedbackItem,
  type FeedbackStatus,
} from '../../lib/feedback';

export function FeedbackPage() {
  const { user } = useAuth();
  const isBorrower = user?.role === 'borrower';
  const canManage = user?.role === 'staff' || user?.role === 'admin';

  const [items, setItems] = useState<FeedbackItem[] | null>(null);
  const [summary, setSummary] = useState<{ total: number; open: number; averageRating: number } | null>(null);
  const [statusFilter, setStatusFilter] = useState<FeedbackStatus | 'all'>('all');
  const [error, setError] = useState<string | null>(null);

  const [category, setCategory] = useState<FeedbackCategory>('general');
  const [rating, setRating] = useState<number>(5);
  const [subject, setSubject] = useState('');
  const [message, setMessage] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [replyStatus, setReplyStatus] = useState<FeedbackStatus>('reviewed');
  const [replyText, setReplyText] = useState('');
  const [savingReply, setSavingReply] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const res = await listFeedback(statusFilter === 'all' ? {} : { status: statusFilter });
      setItems(res.items);
      setSummary(res.summary);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Could not load feedback');
    }
  }, [statusFilter]);

  useEffect(() => {
    void load();
  }, [load]);

  async function onSubmit(event: FormEvent) {
    event.preventDefault();
    setSubmitting(true);
    setSubmitError(null);
    setSubmitNotice(null);
    try {
      await submitFeedback({ category, rating, subject, message });
      setSubject('');
      setMessage('');
      setRating(5);
      setCategory('general');
      setSubmitNotice('Thank you! Your feedback has been submitted.');
      await load();
    } catch (cause: unknown) {
      setSubmitError(cause instanceof Error ? cause.message : 'Could not submit feedback');
    } finally {
      setSubmitting(false);
    }
  }

  async function onSaveResponse(id: string) {
    setSavingReply(true);
    setError(null);
    try {
      await respondFeedback(id, { status: replyStatus, adminResponse: replyText });
      setEditingId(null);
      setReplyText('');
      await load();
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : 'Could not update feedback');
    } finally {
      setSavingReply(false);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Feedback"
        subtitle={
          canManage
            ? 'Review and respond to feedback submitted by borrowers.'
            : 'Share your experience, report an issue, or suggest improvements. Staff and admins review every submission.'
        }
      />

      {canManage && summary ? (
        <div className="grid gap-4 sm:grid-cols-3">
          <div className="card p-5">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Total submissions</p>
            <p className="mt-2 text-2xl font-semibold text-slate-900">{summary.total}</p>
          </div>
          <div className="card p-5">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Open items</p>
            <p className="mt-2 text-2xl font-semibold text-amber-600">{summary.open}</p>
          </div>
          <div className="card p-5">
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Average rating</p>
            <p className="mt-2 text-2xl font-semibold text-brand-700">{summary.averageRating} / 5</p>
          </div>
        </div>
      ) : null}

      <div className={isBorrower ? 'grid gap-6 lg:grid-cols-3' : 'space-y-4'}>
        {isBorrower ? (
        <Card title="Submit feedback" description="Share your experience with our team.">
          <form className="space-y-4" onSubmit={onSubmit}>
            {submitError ? <Alert>{submitError}</Alert> : null}
            {submitNotice ? <Alert tone="info">{submitNotice}</Alert> : null}

            <Field label="Category" htmlFor="fb-category">
              <Select
                id="fb-category"
                value={category}
                onChange={(e) => setCategory(e.target.value as FeedbackCategory)}
              >
                {Object.entries(CATEGORY_LABEL).map(([val, label]) => (
                  <option key={val} value={val}>
                    {label}
                  </option>
                ))}
              </Select>
            </Field>

            <div>
              <span className="label">Rating</span>
              <div className="mt-1 flex gap-1.5" role="group" aria-label="Rating">
                {[1, 2, 3, 4, 5].map((star) => (
                  <button
                    key={star}
                    type="button"
                    onClick={() => setRating(star)}
                    className={`rounded-lg px-2.5 py-1.5 text-sm font-semibold transition ${
                      star <= rating
                        ? 'bg-amber-400 text-slate-900'
                        : 'bg-slate-100 text-slate-500 hover:bg-slate-200'
                    }`}
                  >
                    ★ {star}
                  </button>
                ))}
              </div>
            </div>

            <Field label="Subject" htmlFor="fb-subject">
              <TextInput
                id="fb-subject"
                required
                minLength={3}
                maxLength={120}
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                placeholder="Short summary of your feedback"
              />
            </Field>

            <Field label="Message" htmlFor="fb-message">
              <textarea
                id="fb-message"
                className="input"
                required
                minLength={5}
                maxLength={2000}
                rows={4}
                value={message}
                onChange={(e) => setMessage(e.target.value)}
                placeholder="Tell us what worked well or what we should improve..."
              />
            </Field>

            <button type="submit" className="btn-brand w-full" disabled={submitting}>
              {submitting ? 'Submitting…' : 'Send feedback'}
            </button>
          </form>
        </Card>
        ) : null}

        <div className={isBorrower ? 'space-y-4 lg:col-span-2' : 'space-y-4'}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-slate-900">
              {canManage ? 'All user feedback' : 'My submitted feedback'}
            </h2>
            <div className="flex flex-wrap gap-1.5">
              {(['all', 'open', 'reviewed', 'resolved'] as const).map((status) => (
                <button
                  key={status}
                  type="button"
                  onClick={() => setStatusFilter(status)}
                  className={`rounded-full px-3 py-1 text-xs font-semibold transition ${
                    statusFilter === status
                      ? 'bg-ink-900 text-white'
                      : 'bg-white text-slate-600 ring-1 ring-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {status === 'all' ? 'All' : STATUS_LABEL[status]}
                </button>
              ))}
            </div>
          </div>

          {error ? <Alert>{error}</Alert> : null}
          {!items && !error ? <Spinner label="Loading feedback" /> : null}

          {items && items.length === 0 ? (
            <EmptyState
              title="No feedback yet"
              description={
                canManage
                  ? 'Submitted feedback from borrowers, staff, and admins will appear here.'
                  : 'Use the form on the left to share your first piece of feedback.'
              }
            />
          ) : null}

          {items && items.length > 0 ? (
            <div className="space-y-3">
              {items.map((item) => (
                <div key={item.id} className="card p-5 space-y-3">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="font-semibold text-slate-900">{item.subject}</h3>
                        <Badge tone={STATUS_TONE[item.status]}>{STATUS_LABEL[item.status]}</Badge>
                        <Badge tone="neutral">{CATEGORY_LABEL[item.category]}</Badge>
                      </div>
                      <p className="mt-1 text-xs text-slate-500">
                        {canManage ? `${item.authorName} (${ROLE_LABEL[item.authorRole]}) · ` : ''}
                        {'★'.repeat(item.rating)}
                        {'☆'.repeat(5 - item.rating)} · {formatDate(item.createdAt)}
                      </p>
                    </div>

                    {canManage && editingId !== item.id ? (
                      <button
                        type="button"
                        className="btn-secondary text-xs"
                        onClick={() => {
                          setEditingId(item.id);
                          setReplyStatus(item.status);
                          setReplyText(item.adminResponse ?? '');
                        }}
                      >
                        Respond / Update
                      </button>
                    ) : null}
                  </div>

                  <p className="text-sm text-slate-700 whitespace-pre-wrap">{item.message}</p>

                  {item.adminResponse ? (
                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm">
                      <p className="text-xs font-semibold text-slate-600">
                        Response{item.respondedByName ? ` from ${item.respondedByName}` : ''}
                        {item.respondedAt ? ` · ${formatDate(item.respondedAt)}` : ''}
                      </p>
                      <p className="mt-1 text-slate-700 whitespace-pre-wrap">{item.adminResponse}</p>
                    </div>
                  ) : null}

                  {canManage && editingId === item.id ? (
                    <div className="space-y-3 rounded-xl border border-brand-200 bg-brand-50/40 p-3">
                      <div className="grid gap-3 sm:grid-cols-2">
                        <Field label="Status" htmlFor={`status-${item.id}`}>
                          <Select
                            id={`status-${item.id}`}
                            value={replyStatus}
                            onChange={(e) => setReplyStatus(e.target.value as FeedbackStatus)}
                          >
                            <option value="open">Open</option>
                            <option value="reviewed">Reviewed</option>
                            <option value="resolved">Resolved</option>
                          </Select>
                        </Field>
                      </div>
                      <Field label="Response note" htmlFor={`reply-${item.id}`}>
                        <textarea
                          id={`reply-${item.id}`}
                          className="input"
                          rows={2}
                          value={replyText}
                          onChange={(e) => setReplyText(e.target.value)}
                          placeholder="Write a response to the user..."
                        />
                      </Field>
                      <div className="flex gap-2">
                        <button
                          type="button"
                          className="btn-brand text-xs"
                          disabled={savingReply}
                          onClick={() => void onSaveResponse(item.id)}
                        >
                          {savingReply ? 'Saving…' : 'Save update'}
                        </button>
                        <button
                          type="button"
                          className="btn-secondary text-xs"
                          onClick={() => setEditingId(null)}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : null}
                </div>
              ))}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
