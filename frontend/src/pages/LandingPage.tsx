import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { LogoMark } from '../components/ui';

const LOAN_PRODUCTS = [
  {
    name: 'Emergency Loans',
    badge: 'Fast relief',
    description:
      'Quick financial support when unexpected medical, family, or urgent household expenses come up.',
    highlights: ['Rapid review process', 'Clear repayment schedule', 'No hidden charges'],
  },
  {
    name: 'Short-Term Loans',
    badge: 'Business boost',
    description:
      'Flexible working capital designed for shopkeepers, traders, and growing micro-enterprises.',
    highlights: ['Daily, weekly, or monthly terms', 'Transparent flat rate', 'Track every shilling'],
  },
  {
    name: 'Long-Term Loans',
    badge: 'Scale up',
    description:
      'Structured financing to help you invest in equipment, stock expansion, or long-term projects.',
    highlights: ['Extended installment plans', 'Digital SHA-256 agreement', 'Tamper-proof receipts'],
  },
];

const TRUST_PILLARS = [
  {
    title: 'Transparent terms upfront',
    description:
      'See your exact installment amount, interest, and total repayable before you ever commit.',
  },
  {
    title: 'Fair, human-centered review',
    description:
      'AI-assisted credit scoring supports our dedicated team so every applicant gets a fair, timely review.',
  },
  {
    title: 'Bank-grade protection & receipts',
    description:
      'Your identity data is encrypted at rest and every payment generates a verifiable, tamper-proof receipt.',
  },
];

const QUICK_TOPICS = [
  { title: 'How to apply for a loan', summary: 'Create a borrower account with your @gmail.com address and apply online.', to: '/login' },
  { title: 'Interest rates & repayment schedules', summary: 'Flat interest per daily, weekly, or monthly installment shown upfront.', to: '/faqs' },
  { title: 'M-Pesa & payment receipts', summary: 'Every disbursement and repayment is hashed and verified with tamper-proof receipts.', to: '/faqs' },
  { title: 'Contact support & help desk', summary: 'Reach our support team or report a suspicious activity alert.', to: '/help' },
];

/**
 * Public customer-friendly landing page.
 * Tapping "Apply with us today" takes the visitor to the Sign In / second page (/login).
 */
export function LandingPage() {
  const [search, setSearch] = useState('');
  const query = search.trim().toLowerCase();

  const filteredProducts = useMemo(() => {
    if (!query) return LOAN_PRODUCTS;
    return LOAN_PRODUCTS.filter((p) =>
      [p.name, p.badge, p.description, ...p.highlights].some((text) => text.toLowerCase().includes(query)),
    );
  }, [query]);

  const filteredPillars = useMemo(() => {
    if (!query) return TRUST_PILLARS;
    return TRUST_PILLARS.filter(
      (p) => p.title.toLowerCase().includes(query) || p.description.toLowerCase().includes(query),
    );
  }, [query]);

  const matchingTopics = useMemo(() => {
    if (!query) return [];
    return QUICK_TOPICS.filter(
      (t) => t.title.toLowerCase().includes(query) || t.summary.toLowerCase().includes(query),
    );
  }, [query]);

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col">
      {/* Top Navigation */}
      <header className="sticky top-0 z-30 border-b border-slate-200/80 bg-white/90 backdrop-blur">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-3.5 sm:px-6">
          <Link to="/" className="flex items-center gap-3 shrink-0">
            <LogoMark className="h-9 w-9" />
            <span>
              <span className="block text-sm font-bold tracking-tight text-slate-900">
                SecureMicrofinance
              </span>
              <span className="block text-xs text-slate-500">Verified lending ledger</span>
            </span>
          </Link>

          <div className="hidden md:flex flex-1 max-w-sm mx-4">
            <label htmlFor="cover-nav-search" className="sr-only">
              Search loans and topics
            </label>
            <div className="relative w-full">
              <svg
                viewBox="0 0 24 24"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                id="cover-nav-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search loans, rates, FAQs…"
                className="w-full rounded-xl border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 focus:border-brand-500 focus:bg-white focus:outline-none"
              />
            </div>
          </div>

          <nav className="flex items-center gap-2 sm:gap-4 shrink-0" aria-label="Primary">
            <Link
              to="/faqs"
              className="hidden sm:inline-block rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition"
            >
              FAQs
            </Link>
            <Link
              to="/help"
              className="hidden sm:inline-block rounded-lg px-3 py-2 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 transition"
            >
              Help & Contact
            </Link>
            <Link
              to="/login"
              className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-brand-700 transition"
            >
              Apply with us today
              <span aria-hidden="true">→</span>
            </Link>
          </nav>
        </div>
      </header>

      {/* Hero Section */}
      <section
        className="relative overflow-hidden bg-slate-100 bg-[length:100%_100%] bg-center bg-no-repeat text-blue-950"
        style={{ backgroundImage: "url('/loan.jpg')" }}
      >
        <div
          className="absolute inset-0 bg-gradient-to-r from-white/70 via-white/40 to-white/25"
          aria-hidden="true"
        />
        <div className="relative z-10 mx-auto grid max-w-6xl gap-10 px-4 py-16 sm:px-6 sm:py-24 lg:grid-cols-12 lg:items-center">
          <div className="lg:col-span-7">
            <span className="inline-flex items-center gap-2 rounded-full border border-blue-700/30 bg-white/80 px-3.5 py-1 text-xs font-semibold text-blue-900">
              Trusted microfinance · Transparent & verified
            </span>
            <h1 className="mt-5 text-3xl font-bold tracking-tight text-blue-950 sm:text-5xl sm:leading-tight">
              Simple, fair financing built to help you move forward.
            </h1>
            <p className="mt-4 max-w-xl text-base font-medium leading-relaxed text-blue-900 sm:text-lg">
              Whether you need quick emergency support, working capital for your business, or a
              long-term growth loan, SecureMicrofinance gives you clear terms, fast reviews, and
              verifiable receipts every step of the way.
            </p>

            <div className="mt-8 flex flex-wrap items-center gap-3">
              <Link
                to="/login"
                className="inline-flex items-center gap-2 rounded-xl bg-blue-700 px-6 py-3.5 text-base font-semibold text-white shadow-lg shadow-blue-900/25 hover:bg-blue-800 transition"
              >
                Apply with us today
                <span aria-hidden="true">→</span>
              </Link>
              <Link
                to="/faqs"
                className="inline-flex items-center rounded-xl border border-blue-800/30 bg-white/80 px-5 py-3.5 text-sm font-semibold text-blue-900 hover:bg-white transition"
              >
                Read FAQs
              </Link>
            </div>

            <div className="mt-8 flex flex-wrap gap-6 text-xs font-semibold text-blue-950">
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-blue-700" />
                Clear flat interest rates
              </span>
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-blue-700" />
                Encrypted customer profiles
              </span>
              <span className="flex items-center gap-2">
                <span className="h-2 w-2 rounded-full bg-blue-700" />
                Blockchain-anchored receipts
              </span>
            </div>
          </div>

          {/* Friendly 3-Step Card */}
          <div className="lg:col-span-5">
            <div className="rounded-3xl border border-blue-200/80 bg-white/75 p-6 backdrop-blur-md shadow-2xl">
              <p className="text-xs font-semibold uppercase tracking-wider text-blue-700">
                How it works
              </p>
              <h2 className="mt-1 text-lg font-semibold text-blue-950">
                Get started in 3 easy steps
              </h2>

              <ol className="mt-5 space-y-4">
                <li className="flex gap-3.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white">
                    1
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-blue-950">Sign in or create an account</p>
                    <p className="mt-0.5 text-xs text-blue-900">
                      Tap <strong>Apply with us today</strong> to access your secure borrower portal.
                    </p>
                  </div>
                </li>
                <li className="flex gap-3.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white">
                    2
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-blue-950">Choose your loan plan</p>
                    <p className="mt-0.5 text-xs text-blue-900">
                      Pick Emergency, Short-Term, or Long-Term financing with instant schedule previews.
                    </p>
                  </div>
                </li>
                <li className="flex gap-3.5">
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-blue-700 text-xs font-bold text-white">
                    3
                  </span>
                  <div>
                    <p className="text-sm font-semibold text-blue-950">Receive funds & track repayments</p>
                    <p className="mt-0.5 text-xs text-blue-900">
                      Download your sealed agreement and track every payment in real time.
                    </p>
                  </div>
                </li>
              </ol>

              <Link
                to="/login"
                className="mt-6 block w-full rounded-xl bg-blue-700 px-4 py-3 text-center text-sm font-semibold text-white hover:bg-blue-800 transition"
              >
                Apply with us today →
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Loan Products */}
      <section className="mx-auto w-full max-w-6xl px-4 py-16 sm:px-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="max-w-2xl">
            <p className="text-xs font-semibold uppercase tracking-wider text-brand-700">
              Loan products
            </p>
            <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Financing tailored to your needs
            </h2>
            <p className="mt-2 text-sm text-slate-600 sm:text-base">
              Every loan comes with a clear repayment schedule and zero surprise charges.
            </p>
          </div>

          <div className="w-full sm:w-80">
            <label htmlFor="cover-section-search" className="sr-only">
              Search loan products and topics
            </label>
            <div className="relative">
              <svg
                viewBox="0 0 24 24"
                className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              <input
                id="cover-section-search"
                type="search"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search Emergency, Short-Term, rates…"
                className="w-full rounded-xl border border-slate-300 bg-white py-2.5 pl-9 pr-3 text-sm text-slate-900 placeholder:text-slate-400 shadow-sm focus:border-brand-500 focus:outline-none"
              />
            </div>
          </div>
        </div>

        {matchingTopics.length > 0 ? (
          <div className="mt-6 rounded-2xl border border-brand-200 bg-brand-50/70 p-4">
            <p className="text-xs font-semibold uppercase tracking-wider text-brand-700">Matching help topics</p>
            <div className="mt-2 grid gap-2 sm:grid-cols-2">
              {matchingTopics.map((topic) => (
                <Link
                  key={topic.title}
                  to={topic.to}
                  className="rounded-xl bg-white p-3 border border-brand-100 hover:border-brand-300 transition"
                >
                  <p className="text-sm font-semibold text-slate-900">{topic.title} →</p>
                  <p className="mt-0.5 text-xs text-slate-600">{topic.summary}</p>
                </Link>
              ))}
            </div>
          </div>
        ) : null}

        {filteredProducts.length === 0 ? (
          <div className="mt-8 rounded-2xl border border-slate-200 bg-white p-8 text-center">
            <p className="text-sm font-semibold text-slate-900">No loan products match “{search}”</p>
            <p className="mt-1 text-xs text-slate-500">Try searching for Emergency, Short-Term, Long-Term, schedule, or M-Pesa.</p>
            <button
              type="button"
              onClick={() => setSearch('')}
              className="mt-4 rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Clear search
            </button>
          </div>
        ) : (
        <div className="mt-8 grid gap-6 md:grid-cols-3">
          {filteredProducts.map((product) => (
            <div
              key={product.name}
              className="flex flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-sm hover:border-brand-300 hover:shadow-md transition"
            >
              <div>
                <span className="inline-block rounded-full bg-brand-50 px-3 py-1 text-xs font-semibold text-brand-700">
                  {product.badge}
                </span>
                <h3 className="mt-4 text-lg font-bold text-slate-900">{product.name}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{product.description}</p>
                <ul className="mt-4 space-y-2 text-xs text-slate-600">
                  {product.highlights.map((item) => (
                    <li key={item} className="flex items-center gap-2">
                      <span className="text-brand-600 font-bold">✓</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>

              <Link
                to="/login"
                className="mt-6 inline-flex items-center justify-center rounded-xl border border-brand-200 bg-brand-50 px-4 py-2.5 text-sm font-semibold text-brand-700 hover:bg-brand-600 hover:text-white transition"
              >
                Apply with us today →
              </Link>
            </div>
          ))}
        </div>
        )}
      </section>

      {/* Why Customers Trust Us */}
      <section className="border-y border-slate-200 bg-white">
        <div className="mx-auto max-w-6xl px-4 py-16 sm:px-6">
          <div className="text-center max-w-2xl mx-auto">
            <p className="text-xs font-semibold uppercase tracking-wider text-brand-700">
              Built for trust
            </p>
            <h2 className="mt-1 text-2xl font-bold tracking-tight text-slate-900 sm:text-3xl">
              Why borrowers choose SecureMicrofinance
            </h2>
          </div>

          <div className="mt-10 grid gap-6 md:grid-cols-3">
            {(filteredPillars.length > 0 ? filteredPillars : TRUST_PILLARS).map((pillar) => (
              <div key={pillar.title} className="rounded-2xl bg-slate-50 p-6 border border-slate-100">
                <h3 className="text-base font-semibold text-slate-900">{pillar.title}</h3>
                <p className="mt-2 text-sm leading-relaxed text-slate-600">{pillar.description}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Bottom CTA */}
      <section className="mx-auto w-full max-w-6xl px-4 py-14 sm:px-6">
        <div className="flex flex-col items-start justify-between gap-6 rounded-3xl bg-ink-900 p-8 text-white sm:flex-row sm:items-center sm:p-10">
          <div>
            <h2 className="text-2xl font-bold">Ready to apply?</h2>
            <p className="mt-1 text-sm text-slate-300">
              Sign in or create your free borrower account in under two minutes.
            </p>
          </div>
          <Link
            to="/login"
            className="shrink-0 inline-flex items-center gap-2 rounded-xl bg-brand-500 px-6 py-3.5 text-sm font-semibold text-white hover:bg-brand-400 transition"
          >
            Apply with us today
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </section>

      {/* Footer */}
      <footer className="mt-auto border-t border-slate-200 bg-white">
        <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-6 text-xs text-slate-500 sm:flex-row sm:items-center sm:justify-between sm:px-6">
          <p>© {new Date().getFullYear()} SecureMicrofinance · Verified lending ledger</p>
          <div className="flex flex-wrap gap-4">
            <Link to="/login" className="font-medium text-slate-700 hover:text-brand-700">
              Apply with us today
            </Link>
            <Link to="/faqs" className="hover:text-slate-900">
              FAQs
            </Link>
            <Link to="/help" className="hover:text-slate-900">
              Help & Contact
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}

