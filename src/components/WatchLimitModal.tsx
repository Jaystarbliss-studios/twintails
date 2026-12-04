import React, { useState } from 'react';
import {
  Check,
  Copy,
  Crown,
  GraduationCap,
  RefreshCw,
  Share2,
  Sparkles,
} from 'lucide-react';
import type { WatchAccessDecision } from '../types/anime';
import {
  buildWhatsAppReferralShareUrl,
  DAILY_FREE_EPISODE_LIMIT,
  formatTimeUntilReset,
} from '../utils/dailyAllowanceLogic';

interface WatchLimitModalProps {
  decision: WatchAccessDecision;
  fallbackReferralLink?: string;
  backdropImage?: string;
  linkedNovelSlug?: string;
  rechecking?: boolean;
  onRecheck: () => void;
  onNavigate: (path: string) => void;
}

export function WatchLimitModal({
  decision,
  fallbackReferralLink,
  backdropImage,
  linkedNovelSlug,
  rechecking = false,
  onRecheck,
  onNavigate,
}: WatchLimitModalProps) {
  const [copied, setCopied] = useState(false);

  const isGrowthMode = decision.reason === 'REFERRAL_REQUIRED';
  const effectiveReferralLink = decision.referralLink || fallbackReferralLink || '';
  const dailyLimit = decision.dailyLimit || DAILY_FREE_EPISODE_LIMIT;
  const resetCountdown = formatTimeUntilReset(Date.now(), decision.nextResetMs);

  const handleCopyLink = async () => {
    if (!effectiveReferralLink) return;
    try {
      await navigator.clipboard.writeText(effectiveReferralLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = effectiveReferralLink;
      textarea.style.position = 'fixed';
      textarea.style.opacity = '0';
      document.body.appendChild(textarea);
      textarea.select();
      document.execCommand('copy');
      document.body.removeChild(textarea);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    }
  };

  const whatsappUrl = effectiveReferralLink
    ? buildWhatsAppReferralShareUrl(effectiveReferralLink)
    : '';

  return (
    <div
      data-player-interactive="true"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
      className="relative w-full h-full flex flex-col items-center justify-center bg-[#07070B] p-5 sm:p-8 text-center overflow-y-auto"
    >
      {backdropImage && (
        <img
          src={backdropImage}
          alt=""
          referrerPolicy="no-referrer"
          className="absolute inset-0 w-full h-full object-cover opacity-15 blur-md pointer-events-none"
        />
      )}
      <div className="absolute inset-0 bg-gradient-to-b from-[#07070B]/70 via-[#07070B]/85 to-[#07070B]/95 pointer-events-none" />

      <div className="relative z-10 w-full max-w-xl rounded-2xl border border-white/10 bg-[#11131C]/95 p-5 sm:p-7 text-left shadow-2xl">
        {/* Kicker & Tabular Counter */}
        <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-white/[0.08]">
          <span className="inline-flex items-center gap-1.5 text-[11px] font-mono uppercase tracking-[0.14em] text-madder-400">
            {isGrowthMode ? (
              <Sparkles className="w-3.5 h-3.5 shrink-0" />
            ) : (
              <Crown className="w-3.5 h-3.5 shrink-0" />
            )}
            {isGrowthMode ? 'Growth Referral Unlock Available' : 'Daily Limit Reached'}
          </span>
          <span className="text-[11px] font-mono tabular-nums text-slate-400">
            {Math.min(decision.episodesWatched, dailyLimit)}/{dailyLimit} episodes · Resets 12:00 AM WAT ({resetCountdown})
          </span>
        </div>

        {/* Headline & Body */}
        <div className="mt-4 space-y-2.5">
          <h2 className="font-display text-xl sm:text-2xl font-bold tracking-tight text-white">
            {isGrowthMode
              ? "You've watched your 10 free episodes for today!"
              : `Daily Free Limit Reached (${dailyLimit}/${dailyLimit})`}
          </h2>
          <p className="text-xs sm:text-sm leading-relaxed text-slate-300">
            {isGrowthMode
              ? 'Invite 1 new friend to TwinTails using your link below. Once they sign up with Google, BOTH of you unlock unlimited episodes for the rest of today.'
              : "You've used your 10 free episodes for today. Upgrade to Premium for unlimited streaming, or apply as a verified student."}
          </p>
        </div>

        {isGrowthMode ? (
          <div className="mt-5 space-y-4">
            {/* Dynamic User Referral Link Box */}
            <div className="rounded-xl border border-white/10 bg-[#0A0B11] p-3">
              <div className="flex items-center justify-between gap-2 mb-1.5">
                <span className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
                  Your Personal Invite Link
                </span>
                {decision.referralCode && (
                  <span className="text-[11px] font-mono tabular-nums text-madder-300">
                    Code: {decision.referralCode}
                  </span>
                )}
              </div>
              <div className="flex flex-col sm:flex-row items-stretch sm:items-center gap-2">
                <input
                  type="text"
                  readOnly
                  value={effectiveReferralLink || 'Generating your referral link...'}
                  aria-label="Your referral link"
                  onFocus={(e) => e.currentTarget.select()}
                  className="flex-1 min-w-0 rounded-lg border border-white/10 bg-[#11131C] px-3 py-2 font-mono text-xs text-slate-100 focus:outline-none focus:border-madder-400"
                />
                <button
                  type="button"
                  disabled={!effectiveReferralLink}
                  onClick={handleCopyLink}
                  className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-madder-600 hover:bg-madder-500 disabled:opacity-50 px-3.5 py-2 text-xs font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer border-0"
                >
                  {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copied ? 'Link Copied' : 'Copy Referral Link'}</span>
                </button>
              </div>
            </div>

            {/* Growth Mode Actions */}
            <div className="flex flex-wrap items-center gap-2.5">
              {whatsappUrl && (
                <a
                  href={whatsappUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 hover:bg-emerald-500 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 no-underline"
                >
                  <Share2 className="w-4 h-4" />
                  <span>Share on WhatsApp</span>
                </a>
              )}
              <button
                type="button"
                onClick={() => onNavigate('/profile?section=membership')}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/[0.05] hover:bg-white/10 px-4 py-2.5 text-xs sm:text-sm font-medium text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <GraduationCap className="w-4 h-4 text-madder-400" />
                <span>Apply for Student Access</span>
              </button>
              <button
                type="button"
                onClick={onRecheck}
                disabled={rechecking}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-transparent hover:bg-white/[0.06] px-3 py-2.5 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rechecking ? 'animate-spin' : ''}`} />
                <span>{rechecking ? 'Checking...' : 'Check Unlock'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="mt-5 space-y-4">
            {/* Premium Mode Actions */}
            <div className="flex flex-wrap items-center gap-2.5">
              <button
                type="button"
                onClick={() => onNavigate('/profile?section=membership')}
                className="inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 border-0 px-4 py-2.5 text-xs sm:text-sm font-semibold text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <Crown className="w-4 h-4" />
                <span>Upgrade to Premium</span>
              </button>
              <button
                type="button"
                onClick={() => onNavigate('/profile?section=membership')}
                className="inline-flex items-center justify-center gap-2 rounded-lg border border-white/15 bg-white/[0.05] hover:bg-white/10 px-4 py-2.5 text-xs sm:text-sm font-medium text-slate-100 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              >
                <GraduationCap className="w-4 h-4 text-madder-400" />
                <span>Apply as a Student</span>
              </button>
              <button
                type="button"
                onClick={onRecheck}
                disabled={rechecking}
                className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-transparent hover:bg-white/[0.06] px-3 py-2.5 text-xs font-medium text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0 cursor-pointer disabled:opacity-50"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${rechecking ? 'animate-spin' : ''}`} />
                <span>{rechecking ? 'Checking...' : 'Refresh Status'}</span>
              </button>
            </div>
          </div>
        )}

        {/* Footer note */}
        <div className="mt-4 pt-3 border-t border-white/[0.08] flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
          <span>
            Episodes you already started today stay replayable. Resets at 12:00 AM WAT.
          </span>
          <button
            type="button"
            onClick={() => onNavigate(linkedNovelSlug ? `/novel/${linkedNovelSlug}` : '/manga')}
            className="text-madder-300 hover:text-madder-200 font-medium bg-transparent border-0 p-0 cursor-pointer whitespace-nowrap shrink-0"
          >
            {linkedNovelSlug ? 'Read Related Novel →' : 'Browse Manga & Novels →'}
          </button>
        </div>
      </div>
    </div>
  );
}
