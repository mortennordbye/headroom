import { useId, useRef, useState, useEffect, type ReactNode } from 'react';
import { format } from 'date-fns';
import {
  Languages,
  Coins,
  Sliders,
  Database,
  Info,
  Download,
  Upload,
  AlertTriangle,
  CheckCircle2,
  FileJson,
  Trash2,
  Globe,
  LayoutGrid,
  Eye,
  EyeOff,
  MonitorPlay,
  Sparkles,
  RotateCcw,
  Briefcase,
  Receipt,
  PiggyBank,
  Check,
  Minus,
  ArrowRight,
  History,
  CalendarClock,
  RefreshCw,
  Bell,
  User,
} from 'lucide-react';
import { usePct } from '../hooks/usePct';
import {
  useFinance,
  useFinanceSettings,
  type ExportPayload,
  DEFAULT_GROWTH_RATES,
  DEFAULT_TAX_RATES,
  DEFAULT_SAVINGS_TARGET_PCT,
  DEFAULT_NOK_TO_USD,
} from '../context/FinanceContext';
import { summarizeExport, totalRecords, type SummaryItem } from '../lib/exportSummary';
import { IMPORT_SECTIONS, filterPayloadToSections, type ImportSectionKey } from '../lib/importSections';
import { formatBytes } from '../lib/format';
import { downloadBlob } from '../lib/download';
import { NAV_GROUPS, ALWAYS_VISIBLE_NAV } from '../components/navItems';
import { ToggleRow } from '../components/ui/ToggleRow';
import { Card } from '../components/ui/Card';
import { SectionLabel } from '../components/ui/SectionLabel';
import { Button } from '../components/ui/Button';
import { RestoreDefaultsButton } from '../components/ui/RestoreDefaultsButton';
import { DeltaChip } from '../components/ui/DeltaChip';
import { ProvenanceBadge } from '../components/ui/ProvenanceBadge';
import { SegmentedControl } from '../components/ui/SegmentedControl';
import { provenanceOf } from '../lib/provenance';
import { ageFromBirthDate } from '../lib/date';
import { bufferBandFor, incomeStabilityOf, riskProfileOf } from '../lib/profile';
import { parseLocaleNumber } from '../lib/validators';
import { BankSyncCard } from '../components/BankSyncCard';
import { CategoryRules } from '../components/CategoryRules';
import { AuthSettings } from '../components/AuthSettings';
import { SpouseTaxFields } from '../components/SpouseTaxFields';
import { PaydayField } from '../components/PaydayField';
import RemindersCard from '../components/RemindersCard';
import PushDeviceCard from '../components/PushDeviceCard';
import { IS_DESKTOP } from '../lib/platform';
import { RestorePointsCard } from '../components/RestorePointsCard';
import { AiAccessCard } from '../components/AiAccessCard';
import HistoryManagerModal from '../components/HistoryManagerModal';

type ImportState = 'idle' | 'ready' | 'error' | 'done';

// Bump when the export payload shape changes incompatibly. Exports stamp this;
// import refuses a file whose version is newer than we understand (older or
// absent is treated as legacy and still imports).
const EXPORT_VERSION = 1;

export default function SettingsPage() {
  const {
    t,
    aiContext,
    setAiContext,
    profile,
    updateProfile,
    jobs,
    lang,
    setLang,
    displayCurrency,
    setDisplayCurrency,
    nokToUsd,
    setNokToUsd,
    customCurrencyCode,
    setCustomCurrencyCode,
    customCurrencyRate,
    setCustomCurrencyRate,
    savingsTargetPercent,
    setSavingsTargetPercent,
    growthReturnRate,
    setGrowthReturnRate,
    houseGrowthRate,
    setHouseGrowthRate,
    cashGrowthRate,
    setCashGrowthRate,
    cryptoGrowthRate,
    setCryptoGrowthRate,
    currentMonth,
    region,
    setRegion,
    customTaxRatePct,
    setCustomTaxRatePct,
    restoreGrowthRateDefaults,
    restoreCustomTaxRateDefault,
    demoMode,
    toggleDemoMode,
    demoLocked,
    resetDemo,
    startOnboarding,
    resetGuide,
    restoreDismissedTips,
    hiddenNavItems,
    toggleNavItem,
    automationEnabled,
    setAutomationEnabled,
    importAll,
    buildPayload,
    resetAll,
    touched,
    restoreSavingsTargetDefault,
  } = useFinance();
  const { fmtPct } = usePct();

  // "Restore defaults" for the whole Assumptions card resets the growth rates
  // AND the savings target that sits alongside them (the context helper only
  // covers the growth rates).
  const restoreAssumptions = () => {
    restoreGrowthRateDefaults();
    restoreSavingsTargetDefault();
  };

  // Profile card derivations: age from the birthday, and the current job read
  // from the active (open-ended) job on the Salary page — displayed, not stored.
  const profileAge = ageFromBirthDate(profile.birthDate);
  const profileBufferBand = bufferBandFor(profile);
  const activeJob = jobs.find(j => !j.endDate);
  const currentJob = activeJob ? [activeJob.role, activeJob.employer].filter(Boolean).join(' · ') : '';

  // Snapshot of the app's current persisted state — drives the export breakdown
  // and the "current → incoming" comparison shown in the import preview.
  const currentPayload = buildPayload();
  // Live blob size — the same JSON the server persists as one row (it warns at
  // 2 MB); surfaced so a self-hoster can watch it grow.
  const blobBytes = new Blob([JSON.stringify(currentPayload)]).size;

  // Currency editor local state (uncommitted text inputs)
  const [usdRateInput, setUsdRateInput] = useState(String(nokToUsd));
  const [customCodeInput, setCustomCodeInput] = useState(customCurrencyCode);
  const [customRateInput, setCustomRateInput] = useState(String(customCurrencyRate));
  // Re-sync the editable drafts when the committed context values change from
  // outside (a JSON import or demo toggle) — same pattern as RangeRow below.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setUsdRateInput(String(nokToUsd)); }, [nokToUsd]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setCustomCodeInput(customCurrencyCode); }, [customCurrencyCode]);
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setCustomRateInput(String(customCurrencyRate)); }, [customCurrencyRate]);

  // Import state
  const [importState, setImportState] = useState<ImportState>('idle');
  const [importPreview, setImportPreview] = useState<ExportPayload | null>(null);
  // Which sections of a previewed file to actually restore (all by default).
  const [restoreSections, setRestoreSections] = useState<Set<ImportSectionKey>>(() => new Set(IMPORT_SECTIONS));
  const toggleRestoreSection = (key: ImportSectionKey) => setRestoreSections(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  const [importError, setImportError] = useState('');
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const restoreInputRef = useRef<HTMLInputElement>(null);

  // Build identity for the About card. Fetched from the server so the version
  // has a single source (package.json) and the CI-stamped commit SHA is shown.
  const [appVersion, setAppVersion] = useState<{ version: string; sha: string } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch('/api/version')
      .then(r => (r.ok ? r.json() : null))
      .then(d => { if (!cancelled && d?.version) setAppVersion(d); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const versionLabel = appVersion
    ? appVersion.version + (appVersion.sha && appVersion.sha !== 'dev' ? ` · ${appVersion.sha.slice(0, 7)}` : '')
    : '…';

  // Reset state
  const [resetState, setResetState] = useState<'idle' | 'confirm' | 'done'>('idle');
  const [historyOpen, setHistoryOpen] = useState(false);

  // Build the current app state as an importable export payload, and download it
  // as a JSON file. Shared by the manual export and the automatic safety backup
  // taken before a destructive import/reset (which the existing import flow can
  // restore). Demo state is never persisted, so it's never backed up.
  const downloadSnapshot = (filename: string) => {
    const payload: ExportPayload & { _version: number; _exportedAt: string } = {
      _version: EXPORT_VERSION,
      _exportedAt: new Date().toISOString(),
      ...buildPayload(),
      currentMonth: format(currentMonth, 'yyyy-MM'),
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    downloadBlob(blob, filename);
  };

  // Auto-save a timestamped copy of the current data right before a destructive
  // op overwrites it, so a mis-clicked import/reset is recoverable.
  const backupBeforeDestructive = () => {
    if (demoMode) return;
    downloadSnapshot(`headroom-backup-${format(new Date(), 'yyyy-MM-dd-HHmmss')}.json`);
  };

  const handleReset = () => {
    backupBeforeDestructive();
    resetAll();
    setResetState('done');
    setTimeout(() => setResetState('idle'), 2500);
  };

  // ───── Export ─────
  const handleExport = () => downloadSnapshot(`headroom-export-${format(new Date(), 'yyyy-MM-dd')}.json`);

  // ───── Import ─────
  const validateAndPreview = (raw: string) => {
    try {
      const data = JSON.parse(raw);
      if (
        typeof data !== 'object' ||
        typeof data.income !== 'number' ||
        !Array.isArray(data.fixedExpenses) ||
        !Array.isArray(data.dailyTransactions)
      ) {
        setImportError(t.invalidFile);
        setImportState('error');
        return;
      }
      // Refuse a file written by a newer format than this build understands, so
      // an import can't silently drop or misread fields added in a later version.
      if (typeof data._version === 'number' && data._version > EXPORT_VERSION) {
        setImportError(t.importVersionTooNew);
        setImportState('error');
        return;
      }
      setImportPreview(data as ExportPayload);
      setRestoreSections(new Set(IMPORT_SECTIONS)); // every section selected by default
      setImportState('ready');
      setImportError('');
    } catch {
      setImportError(t.invalidFile);
      setImportState('error');
    }
  };

  const processFile = (file: File) => {
    if (!file.name.endsWith('.json') && file.type !== 'application/json') {
      setImportError(t.invalidFile);
      setImportState('error');
      return;
    }
    const reader = new FileReader();
    reader.onload = e => validateAndPreview(typeof e.target?.result === 'string' ? e.target.result : '');
    reader.onerror = () => {
      setImportError(t.invalidFile);
      setImportState('error');
    };
    reader.readAsText(file);
  };

  // Restore from a SQLite backup file (`make backup` output). The server only
  // extracts the JSON blob from it; the extracted data then flows through the
  // same preview → selective-restore → confirm path as a JSON import.
  const processRestoreFile = async (file: File) => {
    try {
      const buf = await file.arrayBuffer();
      const res = await fetch('/api/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        body: buf,
      });
      if (!res.ok) {
        setImportError(t.settings.restoreError);
        setImportState('error');
        return;
      }
      const { data } = await res.json();
      validateAndPreview(JSON.stringify(data));
    } catch {
      setImportError(t.settings.restoreError);
      setImportState('error');
    } finally {
      if (restoreInputRef.current) restoreInputRef.current.value = '';
    }
  };

  const confirmImport = () => {
    if (!importPreview || restoreSections.size === 0) return;
    backupBeforeDestructive();
    // Restore only the selected sections; unselected sections' keys are omitted,
    // so import-mode applyPayload leaves that data untouched.
    importAll(filterPayloadToSections(importPreview, restoreSections, touched));
    setImportState('done');
    setImportPreview(null);
    setTimeout(() => setImportState('idle'), 2500);
  };

  const resetImport = () => {
    setImportState('idle');
    setImportPreview(null);
    setImportError('');
    if (fileInputRef.current) fileInputRef.current.value = '';
  };

  // ───── Render ─────
  return (
    <div className="space-y-8">
      {/* Header */}
      <header>
        <div
          className="text-[12px] uppercase tracking-[0.16em] font-semibold mb-2"
          style={{ color: 'var(--accent)' }}
        >
          {t.settings.title}
        </div>
        <h1 className="font-serif text-4xl md:text-6xl font-medium leading-[1.05] tracking-[-0.01em]">
          {t.settings.subtitle}
        </h1>
      </header>

      {/* Bento grid */}
      <div data-tour="settings-all" className="grid grid-cols-1 md:grid-cols-12 gap-4">
        {/* ═══════ About you ═══════ */}
        <GroupHeading>{t.settings.groups.profile}</GroupHeading>

        {/* ──── Profile (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <SectionLabel as="h2" icon={<User />}>{t.settings.profileSection.title}</SectionLabel>
          <p className="mt-1 mb-4 text-[13px]" style={{ color: 'var(--text-3)' }}>
            {t.settings.profileSection.desc}
          </p>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-5">
            <div>
              <label htmlFor="settings-name" className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-2)' }}>
                {t.settings.profileSection.name}
              </label>
              <input
                id="settings-name"
                type="text"
                value={profile.name ?? ''}
                onChange={(e) => updateProfile({ name: e.target.value })}
                placeholder={t.settings.profileSection.namePlaceholder}
                className="w-full rounded-[8px] px-3 h-10 text-[14px] outline-none border"
                style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
              />
            </div>
            <div>
              <label htmlFor="settings-birthday" className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-2)' }}>
                {t.settings.profileSection.birthday}
              </label>
              <div className="flex items-center gap-2">
                <input
                  id="settings-birthday"
                  type="date"
                  value={profile.birthDate ?? ''}
                  onChange={(e) => updateProfile({ birthDate: e.target.value || undefined })}
                  className="w-full rounded-[8px] px-3 h-10 text-[14px] outline-none border"
                  style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
                />
                {profileAge !== null && (
                  <span
                    className="shrink-0 inline-flex items-center px-2.5 h-7 rounded-[6px] text-[12px] font-semibold tabular-nums"
                    style={{ background: 'var(--accent-bg)', color: 'var(--accent)' }}
                  >
                    {profileAge} {t.settings.profileSection.ageSuffix}
                  </span>
                )}
              </div>
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-2)' }}>
                {t.settings.profileSection.riskProfile}
              </label>
              <SegmentedControl
                role="radiogroup"
                bg="var(--surface-3)"
                ariaLabel={t.settings.profileSection.riskProfile}
                value={riskProfileOf(profile) ?? 'medium'}
                onChange={(riskProfile) => updateProfile({ riskProfile })}
                items={[
                  { value: 'low', label: t.settings.profileSection.riskLow },
                  { value: 'medium', label: t.settings.profileSection.riskMedium },
                  { value: 'high', label: t.settings.profileSection.riskHigh },
                ]}
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-2)' }}>
                {t.settings.profileSection.incomeStability}
              </label>
              <SegmentedControl
                role="radiogroup"
                bg="var(--surface-3)"
                ariaLabel={t.settings.profileSection.incomeStability}
                value={incomeStabilityOf(profile) ?? 'stable'}
                onChange={(incomeStability) => updateProfile({ incomeStability })}
                items={[
                  { value: 'stable', label: t.settings.profileSection.incomeStable },
                  { value: 'variable', label: t.settings.profileSection.incomeVariable },
                ]}
              />
            </div>
          </div>
          <p className="mt-3 text-[12px]" style={{ color: 'var(--text-3)' }}>
            {t.settings.profileSection.bufferHint
              .replace('{min}', String(profileBufferBand.minMonths))
              .replace('{max}', String(profileBufferBand.targetMonths))}
          </p>
          <SpouseTaxFields />
          <div
            className="mt-5 pt-4 border-t flex items-center justify-between gap-3 flex-wrap"
            style={{ borderColor: 'var(--border)' }}
          >
            <div>
              <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-2)' }}>
                {t.settings.profileSection.currentJob}
              </div>
              <div className="mt-1 text-[14px]" style={{ color: currentJob ? 'var(--text-1)' : 'var(--text-3)' }}>
                {currentJob || t.settings.profileSection.currentJobEmpty}
              </div>
            </div>
            <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>{t.settings.profileSection.editOnSalary}</span>
          </div>
        </Card>

        {/* ──── Context notes for the AI assistant (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12" data-tour="settings-ai-context">
          <SectionLabel as="h2" icon={<Sparkles />}>{t.settings.aiContextSection.title}</SectionLabel>
          <p className="mt-1 mb-4 text-[13px]" style={{ color: 'var(--text-3)' }}>
            {t.settings.aiContextSection.desc}
          </p>
          <textarea
            value={aiContext}
            onChange={(e) => setAiContext(e.target.value)}
            placeholder={t.settings.aiContextSection.placeholder}
            aria-label={t.settings.aiContextSection.title}
            rows={5}
            className="w-full rounded-[8px] p-3 text-[14px] leading-[1.6] outline-none border resize-y"
            style={{ background: 'var(--surface-3)', borderColor: 'var(--border)', color: 'var(--text-1)' }}
          />
          <p className="mt-2 text-[11px]" style={{ color: 'var(--text-3)' }}>
            {t.settings.aiContextSection.hint}
          </p>
        </Card>

        {/* ═══════ Preferences ═══════ */}
        <GroupHeading>{t.settings.groups.preferences}</GroupHeading>

        {/* ──── Currency (span 7) ──── */}
        <Card padding="lg" className="md:col-span-7">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <SectionLabel as="h2" icon={<Coins />}>{t.settings.currency}</SectionLabel>
            <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={() => setNokToUsd(DEFAULT_NOK_TO_USD)} />
          </div>
          <p className="mt-2 text-[13px]" style={{ color: 'var(--text-2)' }}>
            {t.settings.currencyDesc}
          </p>

          {/* Segmented control */}
          <SegmentedControl
            role="radiogroup"
            className="mt-5"
            bg="var(--surface-3)"
            ariaLabel={t.settings.currency}
            value={displayCurrency}
            onChange={setDisplayCurrency}
            items={[
              { value: 'NOK', label: 'NOK' },
              { value: 'USD', label: 'USD' },
              { value: 'custom', label: customCurrencyCode || '— custom —', disabled: !customCurrencyCode },
            ]}
          />

          <div className="mt-6 grid grid-cols-1 sm:grid-cols-2 gap-5">
            {/* USD rate */}
            <div>
              <label
                htmlFor="settings-usd-rate"
                className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2"
                style={{ color: 'var(--text-3)' }}
              >
                {t.settings.rateNokToUsd}
              </label>
              <div className="flex gap-2">
                <input
                  id="settings-usd-rate"
                  type="number"
                  step="0.001"
                  min="0.001"
                  value={usdRateInput}
                  onChange={e => setUsdRateInput(e.target.value)}
                  className="flex-1 min-w-0 h-10 px-3 rounded-[8px] text-[13px] font-mono outline-none border"
                  style={{
                    background: 'var(--surface-3)',
                    borderColor: 'var(--border)',
                    color: 'var(--text-1)',
                  }}
                />
                <Button
                  variant="secondary"
                  size="md"
                  onClick={() => {
                    const v = parseLocaleNumber(usdRateInput, lang);
                    if (!isNaN(v) && v > 0) setNokToUsd(v);
                  }}
                >
                  OK
                </Button>
              </div>
              <p className="mt-2 text-[11px]" style={{ color: 'var(--text-3)' }}>
                1 NOK = {nokToUsd} USD
              </p>
            </div>

            {/* Custom currency */}
            <div>
              <label
                htmlFor="settings-custom-code"
                className="block text-[11px] font-semibold uppercase tracking-[0.12em] mb-2"
                style={{ color: 'var(--text-3)' }}
              >
                {t.settings.customCurrencyLabel}
              </label>
              <div className="flex gap-2">
                <input
                  id="settings-custom-code"
                  type="text"
                  maxLength={5}
                  placeholder={t.settings.currencyCode}
                  value={customCodeInput}
                  onChange={e => setCustomCodeInput(e.target.value.toUpperCase())}
                  className="w-20 h-10 px-3 rounded-[8px] text-[13px] font-mono uppercase outline-none border"
                  style={{
                    background: 'var(--surface-3)',
                    borderColor: 'var(--border)',
                    color: 'var(--text-1)',
                  }}
                />
                <input
                  type="number"
                  step="0.0001"
                  min="0.0001"
                  placeholder={t.settings.currencyRate}
                  aria-label={t.settings.currencyRate}
                  value={customRateInput}
                  onChange={e => setCustomRateInput(e.target.value)}
                  className="flex-1 min-w-0 h-10 px-3 rounded-[8px] text-[13px] font-mono outline-none border"
                  style={{
                    background: 'var(--surface-3)',
                    borderColor: 'var(--border)',
                    color: 'var(--text-1)',
                  }}
                />
                <Button
                  variant="secondary"
                  size="md"
                  disabled={
                    !customCodeInput.trim() ||
                    isNaN(parseLocaleNumber(customRateInput, lang)) ||
                    parseLocaleNumber(customRateInput, lang) <= 0
                  }
                  onClick={() => {
                    const code = customCodeInput.trim().toUpperCase();
                    const rate = parseLocaleNumber(customRateInput, lang);
                    if (code && !isNaN(rate) && rate > 0) {
                      setCustomCurrencyCode(code);
                      setCustomCurrencyRate(rate);
                      setDisplayCurrency('custom');
                    }
                  }}
                >
                  OK
                </Button>
              </div>
              <p className="mt-2 text-[11px]" style={{ color: 'var(--text-3)' }}>
                {t.settings.customCurrencyHint}
              </p>
            </div>
          </div>
        </Card>

        {/* ──── Language (span 5) ──── */}
        <Card padding="lg" className="md:col-span-5 flex flex-col">
          <SectionLabel as="h2" icon={<Languages />}>{t.settings.language}</SectionLabel>
          <p className="mt-2 text-[13px]" style={{ color: 'var(--text-2)' }}>
            {t.settings.languageDesc}
          </p>

          <div className="mt-5 grid grid-cols-2 gap-3">
            <LangCard
              code="en"
              active={lang === 'en'}
              onClick={() => setLang('en')}
              flag="EN"
              label={t.settings.english}
            />
            <LangCard
              code="nb"
              active={lang === 'nb'}
              onClick={() => setLang('nb')}
              flag="NO"
              label={t.settings.norwegian}
            />
          </div>
        </Card>

        {/* ──── Region (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <SectionLabel as="h2" icon={<Globe />}>{t.settings.region}</SectionLabel>
              <p className="mt-2 text-[13px]" style={{ color: 'var(--text-2)' }}>
                {t.settings.regionDesc}
              </p>
            </div>
          </div>

          <div className="mt-5 grid grid-cols-1 md:grid-cols-2 gap-6">
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => setRegion('no')}
                className="rounded-[8px] border p-4 text-left transition-colors"
                style={{
                  borderColor: region === 'no' ? 'var(--accent)' : 'var(--border)',
                  background: region === 'no' ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                }}
              >
                <div className="text-[12px] font-mono uppercase tracking-wider" style={{ color: region === 'no' ? 'var(--accent)' : 'var(--text-3)' }}>NO</div>
                <div className="text-[14px] font-semibold mt-1">{t.settings.regionNorway}</div>
                <div className="text-[11px] mt-1" style={{ color: 'var(--text-2)' }}>SSB · trinnskatt</div>
              </button>
              <button
                onClick={() => setRegion('generic')}
                className="rounded-[8px] border p-4 text-left transition-colors"
                style={{
                  borderColor: region === 'generic' ? 'var(--accent)' : 'var(--border)',
                  background: region === 'generic' ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                }}
              >
                <div className="text-[12px] font-mono uppercase tracking-wider" style={{ color: region === 'generic' ? 'var(--accent)' : 'var(--text-3)' }}>—</div>
                <div className="text-[14px] font-semibold mt-1">{t.settings.regionGeneric}</div>
                <div className="text-[11px] mt-1" style={{ color: 'var(--text-2)' }}>{t.common.flatTaxRate}</div>
              </button>
            </div>

            {region === 'generic' && (
              <div className="space-y-3">
                <div>
                  <div className="flex items-center gap-2">
                    <div className="text-[12px] font-medium uppercase tracking-wider" style={{ color: 'var(--text-2)' }}>{t.settings.customTaxRate}</div>
                    <ProvenanceBadge kind={provenanceOf(customTaxRatePct, DEFAULT_TAX_RATES.customTaxRatePct, 'customTaxRatePct' in touched)} />
                  </div>
                  <p className="text-[11px] mt-1" style={{ color: 'var(--text-3)' }}>{t.settings.customTaxRateDesc}</p>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="range"
                    aria-label={t.settings.customTaxRate}
                    min={0}
                    max={70}
                    step={1}
                    value={customTaxRatePct}
                    onChange={(e) => setCustomTaxRatePct(parseFloat(e.target.value))}
                    className="flex-1 h-2 rounded-full appearance-none cursor-pointer accent-[var(--accent)]"
                    style={{ background: 'color-mix(in srgb, var(--text-3) 18%, transparent)' }}
                  />
                  <span className="font-mono text-[14px] font-semibold w-14 text-right" style={{ color: 'var(--accent)' }}>
                    {fmtPct(customTaxRatePct)}
                  </span>
                </div>
                <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={restoreCustomTaxRateDefault} className="-ml-3" />
              </div>
            )}
          </div>
        </Card>

        {/* ──── Navigation (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <SectionLabel as="h2" icon={<LayoutGrid />}>{t.settings.navVisibility}</SectionLabel>
          <p className="mt-2 text-[13px]" style={{ color: 'var(--text-2)' }}>
            {t.settings.navVisibilityDesc}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            {NAV_GROUPS.filter(group => group.primary !== ALWAYS_VISIBLE_NAV).map(group => {
              const visible = !hiddenNavItems.includes(group.primary);
              return (
                <button
                  key={group.primary}
                  onClick={() => toggleNavItem(group.primary)}
                  aria-pressed={visible}
                  className="inline-flex items-center gap-2 px-4 h-9 rounded-[6px] border text-[13px] font-medium transition-colors"
                  style={{
                    borderColor: visible ? 'var(--accent)' : 'var(--border)',
                    background: visible ? 'color-mix(in srgb, var(--accent) 12%, transparent)' : 'transparent',
                    color: visible ? 'var(--accent)' : 'var(--text-3)',
                  }}
                >
                  {visible ? <Eye size={14} /> : <EyeOff size={14} />}
                  {t.nav[group.key]}
                </button>
              );
            })}
          </div>
        </Card>

        {/* ═══════ Assumptions ═══════ */}
        <GroupHeading>{t.settings.groups.assumptions}</GroupHeading>

        {/* ──── Growth & savings (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <SectionLabel as="h2" icon={<Sliders />}>{t.settings.growthSavings}</SectionLabel>
              <p className="mt-2 text-[13px]" style={{ color: 'var(--text-2)' }}>
                {t.settings.growthSavingsDesc}
              </p>
            </div>
            <RestoreDefaultsButton label={t.settings.restoreDefaults} onRestore={restoreAssumptions} />
          </div>

          <div className="mt-6 grid grid-cols-1 md:grid-cols-2 gap-6">
            <RangeRow
              label={t.settings.savingsTargetPct}
              value={Math.round(savingsTargetPercent)}
              onChange={setSavingsTargetPercent}
              min={0}
              max={100}
              step={1}
              suffix="%"
              badge={<ProvenanceBadge kind={provenanceOf(savingsTargetPercent, DEFAULT_SAVINGS_TARGET_PCT, 'savingsTargetPercent' in touched)} />}
            />
            <RangeRow
              label={t.settings.growthReturnRate}
              value={growthReturnRate}
              onChange={setGrowthReturnRate}
              min={0}
              max={30}
              step={0.5}
              suffix="%"
              badge={<ProvenanceBadge kind={provenanceOf(growthReturnRate, DEFAULT_GROWTH_RATES.growthReturnRate, 'growthReturnRate' in touched)} />}
            />
            <RangeRow
              label={t.settings.houseGrowthRate}
              value={houseGrowthRate}
              onChange={setHouseGrowthRate}
              min={0}
              max={20}
              step={0.5}
              suffix="%"
              badge={<ProvenanceBadge kind={provenanceOf(houseGrowthRate, DEFAULT_GROWTH_RATES.houseGrowthRate, 'houseGrowthRate' in touched)} />}
            />
            <RangeRow
              label={t.settings.cashGrowthRate}
              value={cashGrowthRate}
              onChange={setCashGrowthRate}
              min={0}
              max={15}
              step={0.25}
              suffix="%"
              badge={<ProvenanceBadge kind={provenanceOf(cashGrowthRate, DEFAULT_GROWTH_RATES.cashGrowthRate, 'cashGrowthRate' in touched)} />}
            />
            <RangeRow
              label={t.settings.cryptoGrowthRate}
              value={cryptoGrowthRate}
              onChange={setCryptoGrowthRate}
              min={0}
              max={100}
              step={1}
              suffix="%"
              badge={<ProvenanceBadge kind={provenanceOf(cryptoGrowthRate, DEFAULT_GROWTH_RATES.cryptoGrowthRate, 'cryptoGrowthRate' in touched)} />}
            />
          </div>
          <p className="mt-4 text-[12px]" style={{ color: 'var(--text-3)' }}>
            {t.settings.growthRatesDesc}
          </p>
        </Card>

        {/* ──── Payday (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <div className="flex items-center justify-between gap-4 flex-wrap">
            <div>
              <SectionLabel as="h2" icon={<CalendarClock />}>{t.settings.payday}</SectionLabel>
              <p className="mt-2 text-[13px] max-w-2xl" style={{ color: 'var(--text-2)' }}>
                {t.settings.paydayDesc}
              </p>
            </div>
            <PaydayField />
          </div>
        </Card>

        {/* ──── Balance automations master switch (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <SectionLabel as="h2" icon={<RefreshCw />}>{t.settings.automation.title}</SectionLabel>
          <div className="mt-3">
            <ToggleRow
              label={t.settings.automation.toggleLabel}
              checked={automationEnabled}
              onChange={setAutomationEnabled}
              hint={t.settings.automation.desc}
            />
          </div>
        </Card>

        {/* ═══════ Import reminders ═══════ */}
        <GroupHeading>{t.reminders.settings.group}</GroupHeading>
        <RemindersCard />
        {/* Push needs a service worker: none in the desktop app, and a demo has no real reminders. */}
        {!demoMode && !IS_DESKTOP && <PushDeviceCard />}

        {/* ═══════ Data & integrations ═══════ */}
        <GroupHeading>{t.settings.groups.data}</GroupHeading>

        {/* ──── Bank sync (span 12) ──── */}
        {/* Hidden during a demo: "Sync now" would pull the real ledger into the
            visible demo state, which is exactly what demo mode exists to prevent. */}
        {!demoMode && <BankSyncCard />}

        {/* ──── Custom rules (span 12) ──── */}
        <CategoryRules />

        {/* ──── Data management (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12" data-tour="settings-data">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <SectionLabel as="h2" icon={<Database />}>{t.settings.dataManagement}</SectionLabel>
              <p className="mt-2 text-[13px]" style={{ color: 'var(--text-2)' }}>
                {t.settings.dataDesc}
              </p>
            </div>
            <DeltaChip tone="accent">JSON</DeltaChip>
          </div>

          <div className="mt-6 grid grid-cols-1 lg:grid-cols-2 gap-4">
            {/* Export */}
            <div
              className="rounded-[8px] border p-5 flex flex-col"
              style={{ background: 'var(--surface-1)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start gap-3">
                <div
                  className="w-10 h-10 rounded-[8px] grid place-items-center shrink-0"
                  style={{ background: 'var(--accent-bg)', color: 'var(--accent)' }}
                >
                  <Download size={18} />
                </div>
                <div>
                  <div className="text-[14px] font-semibold">{t.exportSection}</div>
                  <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>
                    {t.exportDesc}
                  </p>
                </div>
              </div>

              <div className="mt-4 flex items-baseline justify-between gap-2">
                <div className="text-[11px] font-semibold uppercase tracking-[0.12em]" style={{ color: 'var(--text-3)' }}>
                  {t.settings.summary.exportScope}
                </div>
                <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-2)' }}>
                  {totalRecords(currentPayload)} {t.settings.summary.records}
                </div>
              </div>
              <PayloadSummary payload={currentPayload} />

              <Button
                variant="primary"
                size="md"
                className="mt-5 self-start"
                leadingIcon={<Download />}
                onClick={handleExport}
              >
                {t.settings.exportData}
              </Button>
            </div>

            {/* Import */}
            <div
              className="rounded-[8px] border p-5 flex flex-col"
              style={{ background: 'var(--surface-1)', borderColor: 'var(--border)' }}
            >
              <div className="flex items-start gap-3">
                <div
                  className="w-10 h-10 rounded-[8px] grid place-items-center shrink-0"
                  style={{ background: 'var(--violet-bg)', color: 'var(--violet)' }}
                >
                  <Upload size={18} />
                </div>
                <div>
                  <div className="text-[14px] font-semibold">{t.importSection}</div>
                  <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>
                    {t.importDesc}
                  </p>
                </div>
              </div>

              {importState === 'idle' || importState === 'error' ? (
                <>
                  <label
                    onDragOver={e => {
                      e.preventDefault();
                      setIsDragOver(true);
                    }}
                    onDragLeave={() => setIsDragOver(false)}
                    onDrop={e => {
                      e.preventDefault();
                      setIsDragOver(false);
                      const file = e.dataTransfer.files[0];
                      if (file) processFile(file);
                    }}
                    className="mt-4 rounded-[8px] border-2 border-dashed cursor-pointer transition-colors p-6 grid place-items-center text-center"
                    style={{
                      borderColor: isDragOver ? 'var(--violet)' : 'var(--border-strong)',
                      background: isDragOver ? 'var(--violet-bg)' : 'transparent',
                    }}
                  >
                    <input
                      ref={fileInputRef}
                      type="file"
                      accept="application/json,.json"
                      className="sr-only"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (file) processFile(file);
                      }}
                    />
                    <FileJson
                      size={28}
                      style={{ color: isDragOver ? 'var(--violet)' : 'var(--text-3)' }}
                    />
                    <div className="mt-2 text-[13px]" style={{ color: 'var(--text-1)' }}>
                      {t.settings.dropZone}
                    </div>
                    <div className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                      {t.settings.browseFile}
                    </div>
                  </label>

                  {/* Restore from a raw SQLite backup (make backup) without a terminal.
                      Hidden on a public demo: it posts to /api/restore, which a demo
                      instance refuses, and it's about the owner's deployment anyway.
                      Export and JSON import above stay — both are client-side. */}
                  {!demoLocked && (
                  <div className="mt-3 flex items-center gap-2 text-[12px]" style={{ color: 'var(--text-3)' }}>
                    <span>{t.settings.restoreOr}</span>
                    <input
                      ref={restoreInputRef}
                      type="file"
                      accept=".sqlite,.db,application/octet-stream,application/vnd.sqlite3,application/x-sqlite3"
                      className="sr-only"
                      onChange={e => {
                        const file = e.target.files?.[0];
                        if (file) void processRestoreFile(file);
                      }}
                    />
                    <button
                      type="button"
                      onClick={() => restoreInputRef.current?.click()}
                      className="underline underline-offset-2 hover:opacity-80 transition-opacity"
                      style={{ color: 'var(--violet)' }}
                    >
                      {t.settings.restoreFromBackup}
                    </button>
                  </div>
                  )}

                  {importState === 'error' && (
                    <div
                      role="alert"
                      className="mt-3 flex items-start gap-2 text-[12px] rounded-[8px] p-3"
                      style={{ background: 'var(--negative-bg)', color: 'var(--negative)' }}
                    >
                      <AlertTriangle size={14} className="mt-0.5" />
                      <span>{importError}</span>
                    </div>
                  )}
                </>
              ) : importState === 'ready' && importPreview ? (
                <div className="mt-4 flex flex-col gap-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2 text-[12px] font-medium" style={{ color: 'var(--accent)' }}>
                      <CheckCircle2 size={14} />
                      {t.settings.summary.importScope}
                    </div>
                    <div className="text-[12px] tabular-nums" style={{ color: 'var(--text-2)' }}>
                      {totalRecords(importPreview)} {t.settings.summary.records}
                    </div>
                  </div>
                  <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                    {t.settings.summary.restoreHint}
                  </p>
                  <PayloadSummary
                    payload={importPreview}
                    compareTo={currentPayload}
                    selectedSections={restoreSections}
                    onToggleSection={toggleRestoreSection}
                  />
                  <div
                    className="flex items-start gap-2 text-[12px] rounded-[8px] p-3"
                    style={{ background: 'var(--warning-bg)', color: 'var(--warning)' }}
                  >
                    <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                    <span>{t.settings.replaceWarning}</span>
                  </div>
                  {!demoMode && (
                    <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                      {t.settings.backupNote}
                    </p>
                  )}
                  <div className="flex gap-2">
                    <Button variant="danger" size="md" leadingIcon={<Trash2 />} onClick={confirmImport} disabled={restoreSections.size === 0}>
                      {t.settings.replaceConfirm}
                    </Button>
                    <Button variant="ghost" size="md" onClick={resetImport}>
                      {t.cancel}
                    </Button>
                  </div>
                </div>
              ) : (
                <div
                  className="mt-4 flex items-center gap-2 text-[13px] font-medium rounded-[8px] p-4"
                  style={{ background: 'var(--positive-bg)', color: 'var(--positive)' }}
                >
                  <CheckCircle2 size={16} />
                  {t.settings.importDone}
                </div>
              )}
            </div>
          </div>

          {/* History manager — backfill & correct past months */}
          <div
            className="mt-4 rounded-[8px] border p-5 flex flex-col sm:flex-row sm:items-center gap-4"
            style={{ background: 'var(--surface-1)', borderColor: 'var(--border)' }}
          >
            <div className="flex items-start gap-3 flex-1 min-w-0">
              <div
                className="w-10 h-10 rounded-[8px] grid place-items-center shrink-0"
                style={{ background: 'var(--surface-4)', color: 'var(--text-2)' }}
              >
                <History size={18} />
              </div>
              <div>
                <div className="text-[14px] font-semibold">{t.historyManager.title}</div>
                <p className="mt-1 text-[12px]" style={{ color: 'var(--text-3)' }}>
                  {t.historyManager.desc}
                </p>
              </div>
            </div>
            <Button
              variant="secondary"
              size="md"
              className="shrink-0 self-start sm:self-auto"
              leadingIcon={<History />}
              onClick={() => setHistoryOpen(true)}
            >
              {t.historyManager.open}
            </Button>
          </div>
        </Card>

        {/* ──── Restore points — per-write revision history (span 12) ──── */}
        {/* Hidden on a public demo: the demo's volume is ephemeral and holds no
            revisions, and rolling back posts to an API that refuses writes. */}
        {!demoLocked && <RestorePointsCard />}

        {/* ──── Connect an AI assistant (MCP) — how-to (span 12) ──── */}
        <AiAccessCard />

        {/* ═══════ Security ═══════ */}
        {/* Setting a password on a public demo would either lock every other
            visitor out or silently fail against the read-only API. */}
        {!demoLocked && (
          <>
            <GroupHeading>{t.settings.groups.security}</GroupHeading>
            <AuthSettings />
          </>
        )}

        {/* ═══════ Advanced ═══════ */}
        <GroupHeading>{t.settings.groups.advanced}</GroupHeading>

        {/* ──── Demo mode (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <SectionLabel as="h2" icon={<MonitorPlay />}>
                {demoLocked ? t.settings.demoPublicTitle : t.settings.demoTitle}
              </SectionLabel>
              <p className="mt-2 text-[13px] max-w-2xl" style={{ color: 'var(--text-2)' }}>
                {demoLocked ? t.settings.demoPublicDesc : t.settings.demoDesc}
              </p>
            </div>
            {demoMode && (
              <span
                className="text-[12px] font-semibold px-3 py-1 rounded-[4px]"
                style={{ background: 'var(--violet-bg)', color: 'var(--violet)' }}
              >
                {t.settings.demoActive}
              </span>
            )}
          </div>
          <div className="mt-5 flex flex-wrap gap-3">
            {/* A public demo can't be exited — there's no real data behind it.
                The equivalent action is putting the sample data back. */}
            <Button
              variant={demoMode && !demoLocked ? 'secondary' : 'primary'}
              size="md"
              leadingIcon={demoLocked ? <RotateCcw /> : <MonitorPlay />}
              onClick={demoLocked ? resetDemo : toggleDemoMode}
            >
              {demoLocked
                ? t.settings.demoResetData
                : demoMode ? t.settings.demoDeactivate : t.settings.demoActivate}
            </Button>
            <Button
              variant="secondary"
              size="md"
              leadingIcon={<Sparkles />}
              onClick={() => startOnboarding('hub')}
            >
              {t.onboarding.replay}
            </Button>
            <Button
              variant="secondary"
              size="md"
              leadingIcon={<RotateCcw />}
              onClick={resetGuide}
            >
              {t.onboarding.resetGuide}
            </Button>
            <Button
              variant="secondary"
              size="md"
              leadingIcon={<Bell />}
              onClick={restoreDismissedTips}
            >
              {t.settings.restoreTips}
            </Button>
          </div>
        </Card>

        {/* ──── Danger zone (span 12) ──── */}
        {/* Hidden on a public demo: wiping the sample data leaves the next
            visitor an empty app, and "Reset sample data" above is the reset a
            demo visitor actually wants. */}
        {!demoLocked && (
        <Card padding="lg" className="md:col-span-12">
          <div className="flex items-start justify-between gap-4 flex-wrap">
            <div>
              <SectionLabel as="h2" icon={<AlertTriangle />}>{t.settings.resetTitle}</SectionLabel>
              <p className="mt-2 text-[13px] max-w-2xl" style={{ color: 'var(--text-2)' }}>
                {t.settings.resetDesc}
              </p>
            </div>
            <DeltaChip tone="negative">!</DeltaChip>
          </div>

          {resetState === 'idle' && (
            <Button
              variant="danger"
              size="md"
              className="mt-5"
              leadingIcon={<Trash2 />}
              onClick={() => setResetState('confirm')}
            >
              {t.settings.resetButton}
            </Button>
          )}

          {resetState === 'confirm' && (
            <div className="mt-5 flex flex-col gap-3 max-w-2xl">
              <div
                className="flex items-start gap-2 text-[12px] rounded-[8px] p-3"
                style={{ background: 'var(--negative-bg)', color: 'var(--negative)' }}
              >
                <AlertTriangle size={14} className="mt-0.5 shrink-0" />
                <span>{t.settings.resetWarning}</span>
              </div>
              {!demoMode && (
                <p className="text-[12px]" style={{ color: 'var(--text-3)' }}>
                  {t.settings.backupNote}
                </p>
              )}
              <div className="flex gap-2">
                <Button variant="danger" size="md" leadingIcon={<Trash2 />} onClick={handleReset}>
                  {t.settings.resetConfirm}
                </Button>
                <Button variant="ghost" size="md" onClick={() => setResetState('idle')}>
                  {t.settings.resetCancel}
                </Button>
              </div>
            </div>
          )}

          {resetState === 'done' && (
            <div
              className="mt-5 flex items-center gap-2 text-[13px] font-medium rounded-[8px] p-4 max-w-2xl"
              style={{ background: 'var(--positive-bg)', color: 'var(--positive)' }}
            >
              <CheckCircle2 size={16} />
              {t.settings.resetDone}
            </div>
          )}
        </Card>
        )}

        {/* ──── About (span 12) ──── */}
        <Card padding="lg" className="md:col-span-12">
          <div className="flex items-start gap-4 flex-wrap justify-between">
            <div>
              <SectionLabel as="h2" icon={<Info />}>{t.settings.about}</SectionLabel>
              <p className="mt-2 text-[13px] max-w-2xl" style={{ color: 'var(--text-2)' }}>
                {t.settings.aboutDesc}
              </p>
            </div>
            <div className="flex gap-2 flex-wrap">
              <DeltaChip tone="muted">{t.settings.version}: {versionLabel}</DeltaChip>
              <DeltaChip tone="muted">{t.settings.storage}: SQLite · {formatBytes(blobBytes)}</DeltaChip>
              <DeltaChip tone="muted">{totalRecords(currentPayload)} {t.settings.summary.records}</DeltaChip>
            </div>
          </div>
        </Card>
      </div>

      {historyOpen && <HistoryManagerModal onClose={() => setHistoryOpen(false)} />}
    </div>
  );
}

// ───────────── small helpers ─────────────

/** Full-width group divider that clusters the bento cards into labelled sections. */
function GroupHeading({ children }: { children: ReactNode }) {
  return (
    <div className="md:col-span-12 mt-5 first:mt-0 mb-1 flex items-center gap-3">
      <span
        className="text-[12px] uppercase tracking-[0.16em] font-semibold whitespace-nowrap"
        style={{ color: 'var(--accent)' }}
      >
        {children}
      </span>
      <span className="flex-1 h-px" style={{ background: 'var(--rule)' }} aria-hidden />
    </div>
  );
}

function LangCard({
  active,
  onClick,
  flag,
  label,
}: {
  code: string;
  active: boolean;
  onClick: () => void;
  flag: string;
  label: string;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-pressed={active}
      className="flex items-center gap-3 px-4 py-3 rounded-[8px] border transition-colors text-left"
      style={{
        background: active ? 'var(--accent-bg)' : 'var(--surface-3)',
        borderColor: active ? 'color-mix(in srgb, var(--accent) 50%, transparent)' : 'var(--border)',
      }}
    >
      <span
        className="grid place-items-center w-9 h-9 rounded-[8px] font-bold text-[11px] tracking-wider"
        style={{
          background: active ? 'var(--accent)' : 'var(--bg-elev)',
          color: active ? 'var(--bg-page)' : 'var(--text-2)',
        }}
      >
        {flag}
      </span>
      <span style={{ color: 'var(--text-1)' }} className="text-[13px] font-medium">
        {label}
      </span>
    </button>
  );
}

export function RangeRow({
  label,
  value,
  onChange,
  min,
  max,
  step,
  suffix,
  badge,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  min: number;
  max: number;
  step: number;
  suffix: string;
  badge?: ReactNode;
}) {
  const inputId = useId();
  const { lang } = useFinance();
  const [draft, setDraft] = useState(value.toString());
  // Re-sync the editable draft when the committed value changes from outside.
  // eslint-disable-next-line react-hooks/set-state-in-effect
  useEffect(() => { setDraft(value.toString()); }, [value]);
  const commitDraft = () => {
    const n = parseLocaleNumber(draft, lang);
    // Clamp to the same [0, max] range as the slider, so the number input can't
    // commit a value the slider would then snap away from. An unchanged value
    // is not saved again: a save marks the setting as the user's own.
    const next = Number.isFinite(n) && n >= 0 ? Math.min(n, max) : value;
    if (next !== value) onChange(next);
    else setDraft(value.toString());
  };
  const sliderValue = Math.min(Math.max(value, min), max);
  return (
    <div>
      <div className="flex items-baseline justify-between mb-2 gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <label
            htmlFor={inputId}
            className="text-[11px] font-semibold uppercase tracking-[0.12em] min-w-0 [overflow-wrap:anywhere]"
            style={{ color: 'var(--text-3)' }}
          >
            {label}
          </label>
          {badge}
        </div>
        <div className="flex items-baseline gap-1">
          <input
            id={inputId}
            type="number"
            value={draft}
            step={step}
            min={0}
            max={max}
            onChange={e => setDraft(e.target.value)}
            onBlur={commitDraft}
            onKeyDown={e => { if (e.key === 'Enter') e.currentTarget.blur(); }}
            className="w-20 text-right text-[18px] font-semibold tabular-nums bg-transparent outline-none rounded px-1 hover:bg-[var(--surface-3)] focus:bg-[var(--surface-3)] transition-colors"
            style={{ color: 'var(--text-1)' }}
          />
          <span className="text-[12px]" style={{ color: 'var(--text-3)' }}>{suffix}</span>
        </div>
      </div>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={sliderValue}
        onChange={e => onChange(parseFloat(e.target.value))}
        className="w-full"
        style={{ accentColor: 'var(--accent)' }}
      />
    </div>
  );
}

const SECTION_ICONS: Record<string, ReactNode> = {
  incomeWork: <Briefcase size={13} />,
  budget: <Receipt size={13} />,
  assetsDebt: <PiggyBank size={13} />,
  included: <Check size={13} />,
};

// Categorised breakdown of an export payload. Drives both the export card
// (incoming only) and the import preview (`compareTo` = current data → shows a
// "current → incoming" delta on every collection).
function PayloadSummary({
  payload,
  compareTo,
  selectedSections,
  onToggleSection,
}: {
  payload: Partial<ExportPayload>;
  compareTo?: Partial<ExportPayload>;
  /** When provided (import preview), each section header becomes a restore toggle. */
  selectedSections?: Set<ImportSectionKey>;
  onToggleSection?: (key: ImportSectionKey) => void;
}) {
  const { t } = useFinanceSettings();
  const sum = t.settings.summary;
  const itemLabels = sum.items as Record<string, string>;
  const sectionLabels = sum.sections as Record<string, string>;

  const currentCounts: Record<string, number> = {};
  if (compareTo) {
    for (const sec of summarizeExport(compareTo)) {
      for (const it of sec.items) if (it.kind === 'count') currentCounts[it.key] = it.count ?? 0;
    }
  }

  return (
    <div className="mt-3 grid grid-cols-1 sm:grid-cols-2 gap-x-6 gap-y-4">
      {summarizeExport(payload).map(sec => {
        const key = sec.key as ImportSectionKey;
        const selectable = !!onToggleSection;
        const on = !selectable || (selectedSections?.has(key) ?? true);
        const header = (
          <>
            {selectable && (
              <input
                type="checkbox"
                checked={on}
                onChange={() => onToggleSection(key)}
                className="h-3.5 w-3.5 accent-[var(--accent)]"
                aria-label={sectionLabels[sec.key]}
              />
            )}
            {SECTION_ICONS[sec.key]}
            {sectionLabels[sec.key]}
          </>
        );
        return (
          <div key={sec.key} style={{ opacity: on ? 1 : 0.45 }}>
            {selectable ? (
              <label className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] mb-2 cursor-pointer" style={{ color: 'var(--text-3)' }}>
                {header}
              </label>
            ) : (
              <div className="flex items-center gap-1.5 text-[10px] font-semibold uppercase tracking-[0.12em] mb-2" style={{ color: 'var(--text-3)' }}>
                {header}
              </div>
            )}
            <div className="space-y-1">
              {sec.items.map(it => (
                <SummaryRow
                  key={it.key}
                  item={it}
                  label={itemLabels[it.key]}
                  current={currentCounts[it.key]}
                  compare={!!compareTo}
                />
              ))}
            </div>
          </div>
        );
      })}
    </div>
  );
}

function SummaryRow({
  item,
  label,
  current,
  compare,
}: {
  item: SummaryItem;
  label: string;
  current?: number;
  compare: boolean;
}) {
  const count = item.count ?? 0;
  const isEmpty = item.kind === 'count' && count === 0 && !(compare && (current ?? 0) > 0);
  return (
    <div
      className="flex items-center justify-between gap-2 text-[12px]"
      style={{ color: isEmpty ? 'var(--text-3)' : 'var(--text-1)' }}
    >
      <span className="truncate">{label}</span>
      {item.kind === 'flag' ? (
        item.present ? (
          <Check size={13} style={{ color: 'var(--positive)' }} />
        ) : (
          <Minus size={13} style={{ color: 'var(--text-3)' }} />
        )
      ) : compare ? (
        <span className="flex items-center gap-1 tabular-nums shrink-0">
          {(current ?? 0) !== count && (
            <>
              <span style={{ color: 'var(--text-3)' }}>{current ?? 0}</span>
              <ArrowRight size={11} style={{ color: 'var(--text-3)' }} />
            </>
          )}
          <span className="font-semibold" style={{ color: count > 0 ? 'var(--accent)' : 'var(--text-3)' }}>
            {count}
          </span>
        </span>
      ) : (
        <span
          className="font-semibold tabular-nums shrink-0"
          style={{ color: count > 0 ? 'var(--text-1)' : 'var(--text-3)' }}
        >
          {count}
        </span>
      )}
    </div>
  );
}
