import { useState, useRef, useEffect } from 'react';
import { format } from 'date-fns';
import { AlertTriangle, TrendingUp, Edit2, X } from 'lucide-react';
import { usePct } from '../hooks/usePct';
import { useFinance } from '../context/FinanceContext';
import { parseLocaleNumber } from '../lib/validators';
import { currentMonthKey } from '../lib/date';
import { textOnFill } from '../lib/chartColors';
import { Card } from './ui/Card';
import { SectionLabel } from './ui/SectionLabel';

// Category roles (shared by the pills, allocation strip and legend).
// Saving has ONE colour and ONE name across this card. It used to have two of
// each — brass "Sparing" for what was already automated, slate "Investering" for
// the rest of the target — which read as two separate pots and made a fully
// automated plan show "Investering 0 kr" next to a healthy "Kan bruke".
const ROLE_FIXED = 'var(--teal)';
const ROLE_SPEND = 'var(--forest-light)';
const ROLE_SAVED = 'var(--brass)';

interface EditablePillProps {
  label: string;
  value: number;
  roleColor: string;
  formatCurrency: (v: number) => string;
  onCommit: (newValue: number) => void;
  hint?: string;
  /** Muted second line under the value (e.g. "1 494 kr ufordelt"). */
  note?: string;
  /** A recorded month: shown, not edited. */
  readOnly?: boolean;
}

function EditablePill({ label, value, roleColor, formatCurrency, onCommit, hint, note, readOnly }: EditablePillProps) {
  const { lang } = useFinance();
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState('');
  // Set only by typing. Until then the draft follows `value` (a refetch can
  // change it while the pill is open) and a blur saves nothing, so a stale
  // figure is never written back.
  const [dirty, setDirty] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const bg = 'bg-[var(--bg-raised)] border-[var(--border)]';

  useEffect(() => {
    if (editing) inputRef.current?.select();
  }, [editing]);

  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { if (editing && !dirty) setDraft(Math.round(value).toString()); }, [editing, dirty, value]);

  const startEditing = () => {
    setDraft(Math.round(value).toString());
    setDirty(false);
    setEditing(true);
  };

  // The draft starts as the rounded value, so leaving it as it was saves
  // nothing (not the rounded figure in place of the real one).
  const commit = () => {
    const n = parseLocaleNumber(draft, lang);
    if (dirty && !isNaN(n) && n >= 0 && n !== Math.round(value)) onCommit(n);
    setEditing(false);
  };

  return (
    <div
      role="presentation"
      className={`flex flex-col justify-center gap-1.5 rounded-[6px] border p-3 md:p-4 ${readOnly ? '' : 'cursor-pointer'} ${bg}`}
      onClick={() => { if (!editing && !readOnly) startEditing(); }}
    >
      <div className="flex items-center justify-between">
        <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--text-2)]">{label}</span>
        {!readOnly && <Edit2 size={11} className="opacity-40 hover:opacity-100 transition-opacity text-[var(--text-2)]" />}
      </div>
      {editing ? (
        <input
          ref={inputRef}
          type="number"
          min={0}
          value={draft}
          onChange={e => { setDirty(true); setDraft(e.target.value); }}
          onBlur={commit}
          onClick={e => e.stopPropagation()}
          onKeyDown={e => { if (e.key === 'Enter') commit(); if (e.key === 'Escape') setEditing(false); }}
          className="text-[13px] md:text-[15px] font-bold font-mono bg-transparent border-b outline-none w-full"
          style={{ color: roleColor, borderColor: roleColor }}
        />
      ) : readOnly ? (
        <span className="text-[13px] md:text-[15px] font-bold font-mono tracking-tight" style={{ color: roleColor }}>
          {formatCurrency(value)}
        </span>
      ) : (
        <button
          type="button"
          onClick={e => { e.stopPropagation(); startEditing(); }}
          className="text-left text-[13px] md:text-[15px] font-bold font-mono tracking-tight"
          style={{ color: roleColor }}
        >
          {formatCurrency(value)}
        </button>
      )}
      {note && (
        <span className="text-[10px] text-[var(--text-3)] leading-tight">{note}</span>
      )}
      {hint && (
        <span className="text-[10px] text-[var(--warning)] leading-tight">{hint}</span>
      )}
    </div>
  );
}

export default function SmartRecommendations() {
  const {
    t,
    averageIncome,
    incomeSeries,
    totalFixedExpenses,
    recommendedSpending,
    recommendedInvestment,
    savingsContributions,
    planPaydown,
    suggestedInvestment,
    conservativeMode,
    conservativeReason,
    currentMonth,
    conservativeNudgeDismissedMonth,
    dismissConservativeNudge,
    monthlyIncomes,
    savingsTargetPercent,
    setSavingsTargetPercent,
    savingsMonthOverrides,
    setSavingsMonthOverride,
    planMonthlySaving,
    formatCurrencyShort: formatCurrency,
    formatCurrencyShort,
    effectiveIncome,
    lang,
  } = useFinance();
  const { fmtPct } = usePct();

  const [editingPct, setEditingPct] = useState(false);
  const [pctDraft, setPctDraft] = useState('');
  const [hoveredSlice, setHoveredSlice] = useState<number | null>(null);
  // Click pins a slice so its focus persists after the pointer leaves; hover
  // still previews. Effective focus = pinned, else hovered.
  const [pinnedSlice, setPinnedSlice] = useState<number | null>(null);
  const focusSlice = pinnedSlice ?? hoveredSlice;
  const togglePin = (i: number) => setPinnedSlice(prev => (prev === i ? null : i));
  const pctInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (editingPct) {
      // Seed the draft from the live value when entering edit mode, then select it.
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setPctDraft(savingsTargetPercent.toString());
      setTimeout(() => pctInputRef.current?.select(), 0);
    }
  }, [editingPct, savingsTargetPercent]);

  const commitPct = () => {
    const n = parseLocaleNumber(pctDraft, lang);
    if (!isNaN(n) && n >= 0 && n <= 100 && n !== savingsTargetPercent) setSavingsTargetPercent(n);
    setEditingPct(false);
  };

  // The pool the plan actually splits, and the split itself. `spendFixed` is the
  // real bills; saving is not one of them, so it stays inside the pool.
  //
  // This MUST be the same denominator calcRecommendations divides by
  // (src/lib/calculations.ts `base`). It used to
  // subtract the savings contributions too — so typing a figure into a pill
  // wrote a percentage against a smaller pool and came back inflated, by ~3x
  // once most of the target was automated. `plannedSaving + recommendedSpending`
  // equals `base` exactly, which is what makes the pills a clean two-way split.
  // The plan's own loan paydowns are saving, not bills (see planPaydownTotal).
  const spendFixed = Math.max(0, totalFixedExpenses - savingsContributions - planPaydown);
  const base = effectiveIncome - spendFixed;
  const plannedSaving = savingsContributions + planPaydown + Math.max(0, recommendedInvestment);

  // The pills adjust THIS month only (life happens: a month with no room to
  // save). The plan — the Sparemål badge — is untouched, so the forecast and
  // every other month keep it, and next month is back to normal on its own.
  // Any amount from 0 to the whole pool: transfers that don't fit are cut for
  // this month (see resolveSavingsForMonth). A recorded month is read-only.
  // The adjustment is what the transfers move: the plan's paydowns are fixed
  // expenses it can't cut, so the saving floors at them (said out loud, not
  // snapped silently) and they come off what is stored.
  const monthKey = format(currentMonth, 'yyyy-MM');
  const isPastMonth = monthKey < currentMonthKey();
  const monthAdjusted = savingsMonthOverrides[monthKey] !== undefined;
  const [paydownFloorMonth, setPaydownFloorMonth] = useState<string | null>(null);
  const commitPool = (saving: number) => {
    if (base <= 0) return;
    const wanted = Math.min(Math.max(0, saving), base);
    setPaydownFloorMonth(wanted < planPaydown ? monthKey : null);
    setSavingsMonthOverride(monthKey, Math.max(0, wanted - planPaydown));
  };
  const paydownFloorHint = paydownFloorMonth === monthKey && planPaydown > 0
    ? t.budgetPage.paydownFloor.replace('{amount}', formatCurrency(planPaydown))
    : undefined;

  const handleSpendingEdit = (newSpending: number) => commitPool(base - Math.max(0, newSpending));
  const handleSavingEdit = (newSaving: number) => commitPool(Math.max(0, newSaving));

  // The average covers the income series window, not every month ever recorded.
  const recordedMonthCount = Object.keys(monthlyIncomes).length > 0 ? incomeSeries.length : 0;

  // This card is deliberately transaction-free: it is the budget, and nothing a bank
  // imports may move a number in it. It used to also show a "Budsjettbalanse" of
  // (residual − spent) and a spend-progress bar, both derived from dailyData — so a
  // single stray transfer moved figures the user thought they controlled. Both now
  // live below the divider in `SpendVsPlan`, where they are labelled as actuals.

  // Saving is not an expense, so it gets its own slice rather than hiding inside
  // the fixed-costs bar — otherwise a big automated transfer reads as "85% of my
  // income goes to bills". `totalFixedExpenses` still holds both, so the
  // consumption slice is it minus the savings contributions.
  //
  // Three slices, never four: the part of the saving target not yet pointed at a
  // destination is drawn INSIDE the saving band (dimmed) instead of as its own
  // colour, because it is the same money at a different stage, not a fourth
  // category. `unfunded` is what the Sparing card calls "Ledig å fordele".
  const unfunded = Math.max(0, recommendedInvestment);
  const pieData = [
    { name: t.fixedCosts, value: spendFixed, color: ROLE_FIXED, unfunded: 0 },
    ...(plannedSaving > 0
      ? [{ name: t.budgetPage.savingSlice, value: plannedSaving, color: ROLE_SAVED, unfunded }]
      : []),
    { name: t.canSpend, value: recommendedSpending, color: ROLE_SPEND, unfunded: 0 },
  ];
  const pieTotal = pieData.reduce((s, d) => s + d.value, 0);
  const slicePct = (v: number) => (pieTotal > 0 ? (v / pieTotal) * 100 : 0);
  const unfundedNote = unfunded > 0
    ? t.savingsAllocation.unallocated.replace('{amount}', formatCurrency(unfunded))
    : undefined;

  // The advice to save at least 30 % is only for a plan that saves less: a higher
  // target, or transfers that already reach it, make the two figures equal.
  // Each transfer is rounded to whole kroner, so a few kroner is not a shortfall.
  const savingBelowFloor = conservativeMode && suggestedInvestment - recommendedInvestment > 5;

  return (
    <Card data-tour="budget-plan" padding="none" className="p-5 md:p-7">
      {savingBelowFloor && conservativeNudgeDismissedMonth !== format(currentMonth, 'yyyy-MM') && (
        <div className="mb-4 flex items-center gap-2 border bg-[var(--warning-bg)] border-[color-mix(in_srgb,var(--warning)_30%,transparent)] rounded-[6px] px-4 py-2.5 text-[12px] text-[var(--warning)] font-medium">
          <AlertTriangle size={13} className="shrink-0" />
          <span className="flex-1">{conservativeReason === 'volatility' ? t.volatileIncomeWarning : t.conservativeWarning}</span>
          <button
            type="button"
            onClick={() => dismissConservativeNudge(format(currentMonth, 'yyyy-MM'))}
            aria-label={t.dismiss}
            title={t.dismiss}
            className="shrink-0 -mr-1 p-1 rounded-[6px] transition-opacity hover:opacity-70"
          >
            <X size={14} />
          </button>
        </div>
      )}

      {/* Header */}
      <div className="flex items-start justify-between pb-4 border-b border-[var(--border)]">
        <div>
          <div className="flex items-center gap-2">
            <TrendingUp size={13} className="text-[var(--text-2)]" />
            <SectionLabel as="h2">{t.smartRecommendations}</SectionLabel>
          </div>
          {recordedMonthCount > 0 && (
            <p className="text-[11px] text-[var(--text-2)] mt-1 ml-5">
              {t.avgIncome} ({recordedMonthCount} {t.common.moAbbr}): {formatCurrency(averageIncome)}
            </p>
          )}
        </div>

        {/* Savings % badge */}
        <div className="flex items-center gap-1.5">
          <span className="text-[10px] font-medium uppercase tracking-[0.08em] text-[var(--text-2)]">{t.savingsTarget}</span>
          {editingPct ? (
            <div className="flex items-center gap-1">
              <input
                ref={pctInputRef}
                type="number"
                min={0}
                max={100}
                value={pctDraft}
                onChange={e => setPctDraft(e.target.value)}
                onBlur={commitPct}
                onKeyDown={e => { if (e.key === 'Enter') commitPct(); if (e.key === 'Escape') setEditingPct(false); }}
                className="w-12 text-center text-[12px] font-bold font-mono bg-transparent border-b border-[var(--forest-light)] text-[var(--text-1)] outline-none"
              />
              <span className="text-[12px] font-bold text-[var(--text-1)]">%</span>
            </div>
          ) : (
            <button onClick={() => setEditingPct(true)} className="flex items-center gap-1 group">
              <span className="text-[13px] font-bold font-mono text-[var(--forest-light)]">{fmtPct(savingsTargetPercent, 0)}</span>
              <Edit2 size={11} className="text-[var(--text-2)] row-action" />
            </button>
          )}
        </div>
      </div>

      {/* Main content: stats + chart */}
      <div className="mt-4 flex flex-col md:flex-row gap-4 md:gap-6 items-stretch">
        {/* Left: the split of what is left after fixed costs */}
        <div className="flex-1 min-w-0">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 md:gap-3">
            <EditablePill
              label={t.canSpend}
              value={recommendedSpending}
              roleColor={ROLE_SPEND}
              formatCurrency={formatCurrency}
              onCommit={handleSpendingEdit}
              readOnly={isPastMonth}
            />
            <EditablePill
              label={t.budgetPage.savingSlice}
              value={plannedSaving}
              roleColor={ROLE_SAVED}
              formatCurrency={formatCurrency}
              onCommit={handleSavingEdit}
              note={unfundedNote}
              readOnly={isPastMonth}
              hint={paydownFloorHint ?? (savingBelowFloor
                ? `${t.common.recommended}: ${formatCurrency(savingsContributions + planPaydown + suggestedInvestment)}`
                : undefined)}
            />
          </div>
          {monthAdjusted && (
            <p className="mt-2 text-[11px] text-[var(--text-2)]">
              {t.budgetPage.savingAdjusted.replace('{amount}', formatCurrency(planMonthlySaving + planPaydown))}
              {!isPastMonth && (
                <>
                  {' · '}
                  <button
                    type="button"
                    onClick={() => setSavingsMonthOverride(monthKey, null)}
                    className="underline underline-offset-2 hover:text-[var(--text-1)]"
                  >
                    {t.budgetPage.savingAdjustedReset}
                  </button>
                </>
              )}
            </p>
          )}
        </div>

        {/* Right: allocation strip + legend (replaces the donut) */}
        <div className="w-full md:w-[240px] shrink-0">
          <div className="flex items-baseline justify-between text-[10px] uppercase tracking-[0.1em] text-[var(--text-3)] mb-2">
            <span>{t.common.allocation}</span>
            <span className="font-mono">{formatCurrencyShort(pieTotal)}</span>
          </div>
          <div className="flex h-[30px] rounded-[4px] overflow-hidden border border-[var(--rule)]">
            {pieData.map((entry, i) => {
              const pct = slicePct(entry.value);
              if (pct <= 0) return null;
              return (
                <div
                  key={i}
                  role="presentation"
                  className="relative flex items-center justify-center font-mono text-[10px] transition-opacity"
                  style={{
                    width: `${pct}%`,
                    background: entry.color,
                    color: textOnFill(entry.color),
                    opacity: focusSlice === null || focusSlice === i ? 1 : 0.4,
                    cursor: 'pointer',
                  }}
                  onMouseEnter={() => setHoveredSlice(i)}
                  onMouseLeave={() => setHoveredSlice(null)}
                  onClick={() => togglePin(i)}
                >
                  {/* The not-yet-allocated tail of the saving band, dimmed in place
                      rather than split off into a colour of its own. */}
                  {entry.unfunded > 0 && (
                    <span
                      className="absolute inset-y-0 right-0"
                      style={{
                        width: `${(entry.unfunded / entry.value) * 100}%`,
                        background: 'color-mix(in srgb, var(--bg) 55%, transparent)',
                      }}
                    />
                  )}
                  <span className="relative">{pct >= 10 ? fmtPct(pct, 0) : ''}</span>
                </div>
              );
            })}
          </div>
          {/* Legend with shares */}
          <div className="flex flex-col gap-2 mt-4">
            {pieData.map((entry, i) => (
              <div
                key={i}
                role="button"
                tabIndex={0}
                aria-pressed={pinnedSlice === i}
                className="flex items-center justify-between gap-2 cursor-pointer transition-opacity"
                style={{ opacity: focusSlice === null || focusSlice === i ? 1 : 0.4 }}
                onMouseEnter={() => setHoveredSlice(i)}
                onMouseLeave={() => setHoveredSlice(null)}
                onClick={() => togglePin(i)}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); togglePin(i); } }}
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-[9px] h-[9px] rounded-[2px] shrink-0" style={{ backgroundColor: entry.color }} />
                  <span className="text-[12px] text-[var(--text-2)] truncate">{entry.name}</span>
                </div>
                <div className="flex items-center gap-2 shrink-0 tabular-nums">
                  <span className="text-[12px] font-mono text-[var(--text-1)]">{formatCurrencyShort(entry.value)}</span>
                  <span className="text-[10px] text-[var(--text-3)] w-8 text-right">{fmtPct(slicePct(entry.value), 0)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>
    </Card>
  );
}
