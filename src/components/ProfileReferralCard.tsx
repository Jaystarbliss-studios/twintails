import React, { useState } from 'react';
import { Check, Copy, Crown, Share2, Sparkles, Users } from 'lucide-react';
import type { PlatformSettings } from '../types/anime';
import {
  buildWhatsAppReferralShareUrl,
  DAILY_FREE_EPISODE_LIMIT,
} from '../utils/dailyAllowanceLogic';

interface ProfileReferralCardProps {
  referralCode: string;
  referralLink: string;
  referralUnlockedToday: boolean;
  referralSuccessCount: number;
  platformSettings: PlatformSettings;
  isAdmin: boolean;
  isVerifiedStudent: boolean;
  isActivePremium: boolean;
  onUpgradeClick: () => void;
}

export function ProfileReferralCard({
  referralCode,
  referralLink,
  referralUnlockedToday,
  referralSuccessCount,
  platformSettings,
  isAdmin,
  isVerifiedStudent,
  isActivePremium,
  onUpgradeClick,
}: ProfileReferralCardProps) {
  const [copied, setCopied] = useState(false);

  const isGrowthMode = platformSettings.platformMode === 'REFERRAL_MODE';
  const hasUnlimitedEntitlement = isAdmin || isVerifiedStudent || isActivePremium;

  const handleCopy = async () => {
    if (!referralLink) return;
    try {
      await navigator.clipboard.writeText(referralLink);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2400);
    } catch {
      const textarea = document.createElement('textarea');
      textarea.value = referralLink;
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

  const entitlementSummary = isAdmin
    ? 'Administrator · Unlimited Daily Episodes'
    : isVerifiedStudent
    ? 'Jaystarbliss Studios Student · Unlimited Daily Episodes'
    : isActivePremium
    ? 'Active TwinTails Premium · Unlimited Daily Episodes'
    : referralUnlockedToday
    ? 'Referral Unlocked Today · Unlimited until 12:00 AM WAT'
    : `Regular Allowance · ${platformSettings.dailyFreeLimit || DAILY_FREE_EPISODE_LIMIT} unique episodes/day (resets 12:00 AM WAT)`;

  return (
    <section
      aria-label="Referral rewards and daily allowance"
      className="rounded-2xl border border-white/[0.08] bg-[#11131C] p-6 space-y-5"
    >
      <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 border-b border-white/[0.06] pb-4">
        <div className="space-y-1">
          <div className="inline-flex items-center gap-2 text-xs font-mono uppercase tracking-wider text-madder-300">
            {isGrowthMode ? <Sparkles className="w-4 h-4" /> : <Crown className="w-4 h-4" />}
            <span>
              {isGrowthMode
                ? 'Growth / Referral Mode Active'
                : 'Premium / Monetization Mode Active'}
            </span>
          </div>
          <h2 className="font-display text-xl font-bold text-white">
            Referral Link &amp; Daily Viewing Access
          </h2>
          <p className="text-xs sm:text-sm text-slate-400 max-w-2xl leading-relaxed">
            {isGrowthMode
              ? 'Invite 1 friend who creates a brand-new Google account on TwinTails using your link — both of you instantly unlock unlimited anime episodes for the rest of today (until midnight WAT).'
              : 'TwinTails is currently in Premium Mode, so referral viewing unlocks are paused. Your personal referral code and past referral record remain saved.'}
          </p>
        </div>

        <div className="flex items-center gap-6 shrink-0">
          <div>
            <p className="text-[11px] uppercase tracking-wider text-slate-400">
              Successful Referrals
            </p>
            <p className="font-display text-2xl font-bold text-white mt-0.5 tabular-nums flex items-center gap-1.5">
              <Users className="w-4 h-4 text-madder-400" />
              <span>{referralSuccessCount}</span>
            </p>
          </div>
          {referralCode && (
            <div>
              <p className="text-[11px] uppercase tracking-wider text-slate-400">Your Code</p>
              <p className="font-mono text-lg font-bold tracking-widest text-madder-300 mt-0.5">
                {referralCode}
              </p>
            </div>
          )}
        </div>
      </div>

      {/* Today's Access Status Row */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border border-white/[0.08] bg-[#0A0C12] px-4 py-3">
        <div className="space-y-0.5">
          <p className="text-[11px] font-mono uppercase tracking-wider text-slate-400">
            Today&rsquo;s Viewing Status
          </p>
          <p
            className={`text-xs sm:text-sm font-semibold ${
              hasUnlimitedEntitlement || referralUnlockedToday
                ? 'text-emerald-300'
                : 'text-slate-100'
            }`}
          >
            {entitlementSummary}
          </p>
        </div>

        {!hasUnlimitedEntitlement && !isGrowthMode && (
          <button
            type="button"
            onClick={onUpgradeClick}
            className="inline-flex items-center justify-center gap-2 rounded-lg bg-madder-600 hover:bg-madder-500 border-0 px-3.5 py-2 text-xs font-semibold text-white transition-colors cursor-pointer whitespace-nowrap shrink-0"
          >
            <Crown className="w-3.5 h-3.5" />
            <span>Upgrade to Premium</span>
          </button>
        )}
      </div>

      {/* Referral Link Box + Share Actions */}
      <div className="flex flex-col lg:flex-row items-stretch lg:items-center gap-3">
        <input
          type="text"
          readOnly
          value={referralLink || 'Generating your referral link…'}
          aria-label="Your personal referral link"
          onFocus={(e) => e.currentTarget.select()}
          className="flex-1 rounded-xl border border-white/10 bg-[#0A0C12] px-3.5 py-2.5 text-xs font-mono text-slate-200 focus:border-madder-500 focus:outline-none"
        />
        <div className="flex flex-wrap items-center gap-2.5 shrink-0">
          <button
            type="button"
            disabled={!referralLink}
            onClick={handleCopy}
            className="inline-flex items-center justify-center gap-2 rounded-xl bg-madder-600 hover:bg-madder-500 border-0 px-4 py-2.5 text-xs font-semibold text-white transition-colors disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            {copied ? <Check className="w-3.5 h-3.5" /> : <Copy className="w-3.5 h-3.5" />}
            <span>{copied ? 'Link Copied' : 'Copy Referral Link'}</span>
          </button>

          {referralLink && (
            <a
              href={buildWhatsAppReferralShareUrl(referralLink)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-flex items-center justify-center gap-2 rounded-xl border border-emerald-500/35 bg-emerald-500/12 hover:bg-emerald-500/20 px-4 py-2.5 text-xs font-semibold text-emerald-200 transition-colors no-underline whitespace-nowrap shrink-0"
            >
              <Share2 className="w-3.5 h-3.5" />
              <span>Share on WhatsApp</span>
            </a>
          )}
        </div>
      </div>
    </section>
  );
}
