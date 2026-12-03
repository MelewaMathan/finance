import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { formatMoney } from '../lib/format';
import { listLoans, STATUS_LABEL, STATUS_TONE, type LoanSummary } from '../lib/loans';
import { Badge } from './ui';

const QUICK_PAGES = [
  { label: 'Apply for a loan', to: '/borrower/apply', keywords: 'apply new loan emergency short long term' },
  { label: 'My loans & schedules', to: '/borrower/loans', keywords: 'loans repayments schedule balance' },
  { label: 'My profile & KYC', to: '/profile', keywords: 'profile kra pin national id phone income' },
  { label: 'FAQs', to: '/faqs', keywords: 'faq help questions rates interest' },
  { label: 'Help & Contact', to: '/help', keywords: 'support contact help email' },
];

export function BorrowerHeaderSearch({ compact = false }: { compact?: boolean }) {
  const navigate = useNavigate();
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [loans, setLoans] = useState<LoanSummary[] | null>(null);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open || loans !== null) return;
    let cancelled = false;
    listLoans({ pageSize: 100 })
      .then((res) => {
        if (!cancelled) setLoans(res.items);
      })
      .catch(() => {
        if (!cancelled) setLoans([]);
      });
    return () => {
      cancelled = true;
    };
  }, [open, loans]);

  useEffect(() => {
    if (!open) return;
    function onDocClick(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [open]);

  const q = query.trim().toLowerCase();

  const matchedLoans = useMemo(() => {
    if (!loans) return [];
    if (!q) return loans.slice(0, 4);
    return loans
      .filter(
        (loan) =>
          loan.ref.toLowerCase().includes(q) ||
          loan.purpose.toLowerCase().includes(q) ||
          STATUS_LABEL[loan.status].toLowerCase().includes(q) ||
          loan.frequency.toLowerCase().includes(q),
      )
      .slice(0, 6);
  }, [loans, q]);

  const matchedPages = useMemo(() => {
    if (!q) return [];
    return QUICK_PAGES.filter(
      (p) => p.label.toLowerCase().includes(q) || p.keywords.includes(q),
    ).slice(0, 4);
  }, [q]);

  function onSubmit(event: FormEvent) {
    event.preventDefault();
    setOpen(false);
    const trimmed = query.trim();
    navigate(trimmed ? `/borrower/loans?q=${encodeURIComponent(trimmed)}` : '/borrower/loans');
  }

  return (
    <div ref={wrapRef} className="relative">
      <form onSubmit={onSubmit} className="relative">
        <svg
          viewBox="0 0 24 24"
          className="pointer-events-none absolute left-2.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          aria-hidden="true"
        >
          <circle cx="11" cy="11" r="7" />
          <path d="M20 20l-3.5-3.5" />
        </svg>
        <input
          type="search"
          value={query}
          onFocus={() => setOpen(true)}
          onChange={(e) => {
            setQuery(e.target.value);
            setOpen(true);
          }}
          placeholder={compact ? 'Search loans…' : 'Search loans, ref, status…'}
          aria-label="Search borrower loans and pages"
          className={`rounded-xl border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-3 text-xs text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:bg-white focus:outline-none ${
            compact ? 'w-36 sm:w-48' : 'w-60 xl:w-72'
          }`}
        />
      </form>

      {open && (q.length > 0 || matchedLoans.length > 0) ? (
        <div className="absolute right-0 top-10 z-50 w-80 rounded-2xl border border-slate-200 bg-white shadow-xl overflow-hidden">
          {matchedLoans.length > 0 ? (
            <div className="p-2">
              <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                {q ? 'Matching loans' : 'Recent loans'}
              </p>
              <ul className="divide-y divide-slate-50">
                {matchedLoans.map((loan) => (
                  <li key={loan.id}>
                    <Link
                      to={`/borrower/loans/${loan.id}`}
                      onClick={() => setOpen(false)}
                      className="flex items-center justify-between gap-2 rounded-xl px-2.5 py-2 hover:bg-slate-50 transition"
                    >
                      <div className="min-w-0">
                        <p className="font-mono text-xs font-semibold text-slate-900 truncate">{loan.ref}</p>
                        <p className="text-[11px] text-slate-500 truncate">{loan.purpose}</p>
                      </div>
                      <div className="shrink-0 text-right">
                        <Badge tone={STATUS_TONE[loan.status]}>{STATUS_LABEL[loan.status]}</Badge>
                        <p className="mt-0.5 text-[11px] font-medium text-slate-700">
                          {formatMoney(loan.principalCents)}
                        </p>
                      </div>
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {matchedPages.length > 0 ? (
            <div className="border-t border-slate-100 p-2">
              <p className="px-2 py-1 text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Quick links
              </p>
              <ul>
                {matchedPages.map((p) => (
                  <li key={p.to}>
                    <Link
                      to={p.to}
                      onClick={() => setOpen(false)}
                      className="block rounded-xl px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 hover:text-brand-700"
                    >
                      {p.label} →
                    </Link>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {q && matchedLoans.length === 0 && matchedPages.length === 0 ? (
            <p className="px-4 py-4 text-center text-xs text-slate-500">No results for “{query}”.</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

