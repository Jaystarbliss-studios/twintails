import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowRight,
  Check,
  Crown,
  History,
  Loader2,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  X,
} from 'lucide-react';
import type { User } from 'firebase/auth';
import {
  subscribePlatformModeHistory,
  subscribePlatformSettings,
} from '../lib/firestoreService';
import type {
  PlatformMode,
  PlatformModeHistoryEntry,
  PlatformSettings,
} from '../types/anime';
import { DEFAULT_PLATFORM_SETTINGS } from '../utils/dailyAllowanceLogic';

interface AdminGrowthStageSectionProps {
  firebaseUser: User;
  onNotify: (type: 'success' | 'error' | 'info', message: string) => void;
}

function formatModeLabel(mode: PlatformMode): string {
  return mode === 'REFERRAL_MODE'
    ? 'Growth / Referral Mode'
    : 'Premium / Monetization Mode';
}

function formatModeBannerLabel(mode: PlatformMode): string {
  return mode === 'REFERRAL_MODE'
    ? 'GROWTH / REFERRAL MODE'
    : 'PREMIUM / MONETIZATION MODE';
}

function formatTimestamp(ms: number | undefined): string {
  if (!ms || !Number.isFinite(ms)) return 'Not yet changed';
  return new Date(ms).toLocaleString(undefined, {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function AdminGrowthStageSection({
  firebaseUser,
  onNotify,
}: AdminGrowthStageSectionProps) {
  const [settings, setSettings] = useState<PlatformSettings>(DEFAULT_PLATFORM_SETTINGS);
  const [history, setHistory] = useState<PlatformModeHistoryEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [pendingTargetMode, setPendingTargetMode] = useState<PlatformMode | null>(null);
  const [submittingSwitch, setSubmittingSwitch] = useState(false);
  const [switchError, setSwitchError] = useState<string | null>(null);

  const fetchServerState = useCallback(
    async (silent = false) => {
      if (silent) {
        setRefreshing(true);
      } else {
        setLoading(true);
      }
      setLoadError(null);
      try {
        const idToken = await firebaseUser.getIdToken();
        const res = await fetch('/api/admin/platform-mode', {
          headers: { Authorization: `Bearer ${idToken}` },
        });
        const data = (await res.json().catch(() => null)) as
          | {
              settings?: PlatformSettings;
              history?: PlatformModeHistoryEntry[];
              error?: string;
            }
          | null;
        if (!res.ok) {
          throw new Error(data?.error || 'Could not load platform growth stage settings.');
        }
        if (data?.settings) {
          setSettings(data.settings);
        }
        if (Array.isArray(data?.history)) {
          setHistory(data.history);
        }
      } catch (err) {
        setLoadError(
          err instanceof Error ? err.message : 'Unable to fetch platform stage from server.'
        );
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [firebaseUser]
  );

  useEffect(() => {
    void fetchServerState(false);

    const unsubSettings = subscribePlatformSettings(
      (liveSettings) => {
        setSettings(liveSettings);
        setLoading(false);
      },
      () => {
        // Non-fatal fallback; server API remains authoritative
      }
    );
    const unsubHistory = subscribePlatformModeHistory(
      (liveHistory) => {
        setHistory(liveHistory);
      },
      () => {
        // Non-fatal fallback
      }
    );

    return () => {
      unsubSettings();
      unsubHistory();
    };
  }, [fetchServerState]);

  const handleConfirmSwitch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pendingTargetMode || submittingSwitch) return;

    setSubmittingSwitch(true);
    setSwitchError(null);

    try {
      const idToken = await firebaseUser.getIdToken();
      const res = await fetch('/api/admin/platform-mode', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${idToken}`,
        },
        body: JSON.stringify({
          platformMode: pendingTargetMode,
        }),
      });
      const data = (await res.json().catch(() => null)) as
        | {
            settings?: PlatformSettings;
            history?: PlatformModeHistoryEntry[];
            error?: string;
          }
        | null;

      if (!res.ok) {
        throw new Error(data?.error || 'Failed to update global platform mode.');
      }

      if (data?.settings) {
        setSettings(data.settings);
      }
      if (Array.isArray(data?.history)) {
        setHistory(data.history);
      }
      const nextLabel = formatModeLabel(pendingTargetMode);
      setPendingTargetMode(null);
      onNotify(
        'success',
        `Platform switched to ${nextLabel}. Campaign version is now v${data?.settings?.referralCampaignVersion ?? settings.referralCampaignVersion + 1}.`
      );
      void fetchServerState(true);
    } catch (err) {
      setSwitchError(
        err instanceof Error ? err.message : 'Unable to switch platform mode right now.'
      );
    } finally {
      setSubmittingSwitch(false);
    }
  };

  const isReferralMode = settings.platformMode === 'REFERRAL_MODE';

  return (
    <section className="space-y-8">
      {/* Section Header */}
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-white/[0.08] pb-4">
        <div className="space-y-1">
          <h2 className="font-display text-2xl font-bold text-white tracking-tight">
            Platform Growth &amp; Monetization Stage
          </h2>
          <p className="text-xs sm:text-sm text-slate-400">
            Control TwinTails&rsquo; global access model for regular accounts across web and API playback endpoints.
          </p>
        </div>

        <button
          type="button"
          onClick={() => void fetchServerState(true)}
          disabled={refreshing}
          className="inline-flex items-center gap-2 rounded-lg border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] px-3.5 py-2 text-xs font-semibold text-slate-200 transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
        >
          <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          <span>{refreshing ? 'Syncing…' : 'Sync Live State'}</span>
        </button>
      </div>

      {loadError && (
        <div className="rounded-xl border border-rose-500/35 bg-rose-500/10 px-4 py-3 text-xs text-rose-200 flex items-center justify-between gap-3">
          <span>{loadError}</span>
          <button
            type="button"
            onClick={() => void fetchServerState(false)}
            className="text-xs font-semibold text-white underline underline-offset-4 bg-transparent border-0 p-0 cursor-pointer whitespace-nowrap shrink-0"
          >
            Retry
          </button>
        </div>
      )}

      {/* Prominent Active Mode Banner */}
      <div className="rounded-2xl border border-white/[0.1] bg-[#0E1019] p-6 space-y-5">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1.5">
            <p className="text-[11px] font-mono font-semibold uppercase tracking-widest text-slate-400">
              Global Streaming Access Policy
            </p>
            <div className="flex flex-wrap items-center gap-3">
              {loading ? (
                <span className="inline-flex items-center gap-2 text-lg font-display font-bold text-slate-300">
                  <Loader2 className="w-5 h-5 animate-spin text-madder-400" />
                  Loading platform mode…
                </span>
              ) : (
                <h3
                  className={`font-display text-xl sm:text-2xl font-bold tracking-tight ${
                    isReferralMode ? 'text-emerald-300' : 'text-amber-300'
                  }`}
                >
                  CURRENT MODE: {formatModeBannerLabel(settings.platformMode)}
                </h3>
              )}
            </div>
            <p className="text-xs text-slate-300 max-w-2xl leading-relaxed">
              {isReferralMode
                ? 'Regular signed-in accounts receive 10 unique episodes per day (midnight WAT reset) and can invite 1 genuinely new Google user to unlock unlimited streaming for the rest of the calendar day.'
                : 'Regular signed-in accounts receive 10 unique episodes per day (midnight WAT reset). Referral unlock rewards are paused globally; unlimited access requires Active Premium, Approved Student status, or Admin role.'}
            </p>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-x-6 gap-y-3 border-t lg:border-t-0 lg:border-l border-white/[0.08] pt-4 lg:pt-0 lg:pl-6 shrink-0">
            <div>
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Campaign Version</p>
              <p className="font-mono text-lg font-bold text-white mt-0.5 tabular-nums">
                v{settings.referralCampaignVersion}
              </p>
            </div>
            <div>
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Daily Regular Limit</p>
              <p className="font-mono text-lg font-bold text-white mt-0.5 tabular-nums">
                {settings.dailyFreeLimit} / day
              </p>
            </div>
            <div className="col-span-2 sm:col-span-1">
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Last Updated</p>
              <p className="font-mono text-xs font-medium text-slate-200 mt-1 tabular-nums">
                {formatTimestamp(settings.updatedAt)}
              </p>
              {settings.updatedBy && (
                <p className="text-[11px] text-slate-400 truncate max-w-[180px]" title={settings.updatedBy}>
                  by {settings.updatedBy}
                </p>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* Equal-Height Mode Selection Cards */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-stretch">
        {/* Card 1: Growth / Referral Mode */}
        <article
          className={`flex flex-col justify-between rounded-2xl border p-6 transition-colors ${
            isReferralMode
              ? 'border-emerald-500/45 bg-[#0D1415]'
              : 'border-white/[0.08] bg-[#11131C]'
          }`}
        >
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-emerald-300">
                  <Sparkles className="w-4 h-4" />
                  <span>Stage 1 · Acquisition</span>
                </div>
                <h3 className="font-display text-xl font-bold text-white">
                  Growth / Referral Mode
                </h3>
              </div>
              <span
                className={`text-xs font-mono font-semibold uppercase tracking-wider whitespace-nowrap shrink-0 ${
                  isReferralMode ? 'text-emerald-300' : 'text-slate-500'
                }`}
              >
                {isReferralMode ? 'Active' : 'Standby'}
              </span>
            </div>

            <dl className="divide-y divide-white/[0.06] text-xs">
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Regular Users</dt>
                <dd className="text-right font-medium text-white tabular-nums">
                  10 unique episodes / day (00:00 WAT)
                </dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Referral Unlock</dt>
                <dd className="text-right font-medium text-emerald-300">
                  Enabled · 1 new Google signup unlocks today for both users
                </dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Approved Students</dt>
                <dd className="text-right font-medium text-white">Unlimited (always unaffected)</dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Active Premium Members</dt>
                <dd className="text-right font-medium text-white">Unlimited (always unaffected)</dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Administrators</dt>
                <dd className="text-right font-medium text-white">Unlimited</dd>
              </div>
            </dl>
          </div>

          <div className="pt-6 mt-4 border-t border-white/[0.06]">
            {isReferralMode ? (
              <button
                type="button"
                disabled
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/15 px-4 py-3 text-sm font-semibold text-emerald-200 cursor-default whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" />
                <span>Currently Active Mode</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSwitchError(null);
                  setPendingTargetMode('REFERRAL_MODE');
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-500 border-0 px-4 py-3 text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Sparkles className="w-4 h-4" />
                <span>Switch to Growth / Referral Mode</span>
              </button>
            )}
          </div>
        </article>

        {/* Card 2: Premium / Monetization Mode */}
        <article
          className={`flex flex-col justify-between rounded-2xl border p-6 transition-colors ${
            !isReferralMode
              ? 'border-amber-500/45 bg-[#16120D]'
              : 'border-white/[0.08] bg-[#11131C]'
          }`}
        >
          <div className="space-y-5">
            <div className="flex items-start justify-between gap-3">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-amber-300">
                  <Crown className="w-4 h-4" />
                  <span>Stage 2 · Monetization</span>
                </div>
                <h3 className="font-display text-xl font-bold text-white">
                  Premium / Monetization Mode
                </h3>
              </div>
              <span
                className={`text-xs font-mono font-semibold uppercase tracking-wider whitespace-nowrap shrink-0 ${
                  !isReferralMode ? 'text-amber-300' : 'text-slate-500'
                }`}
              >
                {!isReferralMode ? 'Active' : 'Standby'}
              </span>
            </div>

            <dl className="divide-y divide-white/[0.06] text-xs">
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Regular Users</dt>
                <dd className="text-right font-medium text-white tabular-nums">
                  10 unique episodes / day (00:00 WAT)
                </dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Referral Unlock</dt>
                <dd className="text-right font-medium text-amber-300">
                  Disabled · Existing codes &amp; history preserved
                </dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Approved Students</dt>
                <dd className="text-right font-medium text-white">Unlimited (always unaffected)</dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Active Premium Members</dt>
                <dd className="text-right font-medium text-white">
                  Unlimited (required past 10 episodes/day)
                </dd>
              </div>
              <div className="py-2.5 flex items-baseline justify-between gap-4">
                <dt className="text-slate-400">Administrators</dt>
                <dd className="text-right font-medium text-white">Unlimited</dd>
              </div>
            </dl>
          </div>

          <div className="pt-6 mt-4 border-t border-white/[0.06]">
            {!isReferralMode ? (
              <button
                type="button"
                disabled
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl border border-amber-500/35 bg-amber-500/15 px-4 py-3 text-sm font-semibold text-amber-200 cursor-default whitespace-nowrap shrink-0"
              >
                <Check className="w-4 h-4" />
                <span>Currently Active Mode</span>
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setSwitchError(null);
                  setPendingTargetMode('PREMIUM_MODE');
                }}
                className="w-full inline-flex items-center justify-center gap-2 rounded-xl bg-madder-600 hover:bg-madder-500 border-0 px-4 py-3 text-sm font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
              >
                <Crown className="w-4 h-4" />
                <span>Switch to Premium / Monetization Mode</span>
              </button>
            )}
          </div>
        </article>
      </div>

      {/* Mode Change Audit History Table */}
      <div className="space-y-4 border-t border-white/[0.08] pt-6">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <History className="w-4 h-4 text-madder-400" />
            <h3 className="font-display text-lg font-bold text-white">
              Mode Change History
            </h3>
          </div>
          <span className="text-xs font-mono text-slate-400 tabular-nums">
            {history.length} {history.length === 1 ? 'entry' : 'entries'}
          </span>
        </div>

        {history.length === 0 ? (
          <div className="rounded-xl border border-white/[0.08] bg-[#0E1019] p-6 text-center">
            <p className="text-xs sm:text-sm text-slate-400">
              No mode switches have been recorded yet. Every global transition is logged here with campaign version and administrator identity.
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto rounded-xl border border-white/[0.08] bg-[#0B0C14]">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-white/[0.08] text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  <th className="py-3 px-4 font-semibold">Timestamp</th>
                  <th className="py-3 px-4 font-semibold">Mode Transition</th>
                  <th className="py-3 px-4 font-semibold">Campaign</th>
                  <th className="py-3 px-4 font-semibold">Changed By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.06]">
                {history.map((entry) => (
                  <tr key={entry.id} className="hover:bg-white/[0.02]">
                    <td className="py-3 px-4 font-mono text-slate-300 whitespace-nowrap tabular-nums">
                      {formatTimestamp(entry.changedAt)}
                    </td>
                    <td className="py-3 px-4 whitespace-nowrap">
                      <span className="inline-flex items-center gap-2 font-medium">
                        <span className="text-slate-400">
                          {formatModeLabel(entry.previousMode)}
                        </span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-500" />
                        <span
                          className={
                            entry.newMode === 'REFERRAL_MODE'
                              ? 'text-emerald-300 font-semibold'
                              : 'text-amber-300 font-semibold'
                          }
                        >
                          {formatModeLabel(entry.newMode)}
                        </span>
                      </span>
                    </td>
                    <td className="py-3 px-4 font-mono text-slate-200 whitespace-nowrap tabular-nums">
                      v{entry.previousVersion} → v{entry.newVersion}
                    </td>
                    <td className="py-3 px-4 text-slate-300 whitespace-nowrap">
                      {entry.adminEmail || entry.adminUid}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Confirmation Modal */}
      {pendingTargetMode && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="confirm-platform-mode-title"
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/80 backdrop-blur-sm p-4"
        >
          <form
            onSubmit={handleConfirmSwitch}
            className="w-full max-w-lg rounded-2xl border border-white/15 bg-[#10121C] p-6 space-y-5 shadow-2xl"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="space-y-1">
                <div className="inline-flex items-center gap-2 text-xs font-mono font-semibold uppercase tracking-wider text-amber-300">
                  <AlertTriangle className="w-4 h-4" />
                  <span>Confirm Global Mode Switch</span>
                </div>
                <h3
                  id="confirm-platform-mode-title"
                  className="font-display text-xl font-bold text-white"
                >
                  Switch to {formatModeLabel(pendingTargetMode)}?
                </h3>
              </div>
              <button
                type="button"
                aria-label="Close confirmation dialog"
                onClick={() => !submittingSwitch && setPendingTargetMode(null)}
                className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="rounded-xl border border-white/[0.08] bg-[#0A0C12] p-4 space-y-3 text-xs leading-relaxed text-slate-300">
              <p className="font-mono text-[11px] text-slate-400">
                Transition:{' '}
                <strong className="text-white">{formatModeLabel(settings.platformMode)}</strong> →{' '}
                <strong
                  className={
                    pendingTargetMode === 'REFERRAL_MODE' ? 'text-emerald-300' : 'text-amber-300'
                  }
                >
                  {formatModeLabel(pendingTargetMode)}
                </strong>{' '}
                (Campaign v{settings.referralCampaignVersion} → v{settings.referralCampaignVersion + 1})
              </p>

              {pendingTargetMode === 'PREMIUM_MODE' ? (
                <p>
                  <strong className="text-white">Impact on regular users:</strong> Referral viewing
                  rewards will be disabled immediately. All existing referral unlocks for today will
                  be invalidated globally, and regular users beyond 10 unique episodes/day will be
                  prompted to upgrade to Premium.
                </p>
              ) : (
                <p>
                  <strong className="text-white">Impact on regular users:</strong> Referral viewing
                  rewards will be re-enabled immediately. Because the campaign version increments,
                  any previously granted referral unlocks remain invalidated; users must complete a
                  fresh referral under this campaign to unlock unlimited viewing today.
                </p>
              )}

              <div className="flex items-start gap-2 pt-1 text-emerald-300">
                <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  Approved Jaystarbliss Studios Students, Active Premium Members, and Administrators
                  remain completely unaffected. All referral codes and audit history are preserved.
                </span>
              </div>
            </div>

            {switchError && (
              <p className="text-xs font-medium text-rose-300">{switchError}</p>
            )}

            <div className="flex flex-wrap items-center justify-end gap-3 pt-1">
              <button
                type="button"
                disabled={submittingSwitch}
                onClick={() => setPendingTargetMode(null)}
                className="rounded-xl border border-white/15 bg-white/[0.04] hover:bg-white/[0.08] px-4 py-2.5 text-xs font-semibold text-slate-200 transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submittingSwitch}
                className={`inline-flex items-center gap-2 rounded-xl border-0 px-4 py-2.5 text-xs font-bold text-white transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0 ${
                  pendingTargetMode === 'REFERRAL_MODE'
                    ? 'bg-emerald-600 hover:bg-emerald-500'
                    : 'bg-madder-600 hover:bg-madder-500'
                }`}
              >
                {submittingSwitch && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                <span>
                  {submittingSwitch ? 'Switching Mode…' : 'Confirm Mode Switch'}
                </span>
              </button>
            </div>
          </form>
        </div>
      )}
    </section>
  );
}
