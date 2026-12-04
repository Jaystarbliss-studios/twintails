import type { PlatformMode, PlatformSettings, WatchAccessDecision } from '../types/anime.ts';

export const DAILY_FREE_EPISODE_LIMIT = 10;

export const DEFAULT_PLATFORM_SETTINGS: PlatformSettings = {
  platformMode: 'REFERRAL_MODE',
  dailyFreeLimit: DAILY_FREE_EPISODE_LIMIT,
  referralRewardsEnabled: true,
  referralCampaignVersion: 1,
  updatedBy: 'system',
  updatedAt: 0,
  initialized: false,
};

/**
 * Africa/Lagos (West Africa Time, WAT) is permanently UTC+1 (no DST).
 * Adding 1 hour to any UTC timestamp maps [00:00:00.000 WAT .. 23:59:59.999 WAT]
 * onto a single deterministic YYYY-MM-DD calendar day key (midnight WAT reset).
 */
const WAT_UTC_OFFSET_MS = 1 * 60 * 60 * 1000;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function getLagosViewingDayKey(timestampMs: number = Date.now()): string {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const lagosTime = new Date(safeMs + WAT_UTC_OFFSET_MS);
  return lagosTime.toISOString().slice(0, 10);
}

/**
 * Computes the exact UTC epoch millisecond timestamp of the next 00:00:00 Africa/Lagos (midnight WAT) reset.
 */
export function getNextLagosResetTimestamp(timestampMs: number = Date.now()): number {
  const safeMs = Number.isFinite(timestampMs) ? timestampMs : Date.now();
  const lagosMs = safeMs + WAT_UTC_OFFSET_MS;
  const lagosDate = new Date(lagosMs);
  const startOfLagosDayUtc = Date.UTC(
    lagosDate.getUTCFullYear(),
    lagosDate.getUTCMonth(),
    lagosDate.getUTCDate(),
    0,
    0,
    0,
    0
  );
  const nextLagosMidnightShifted = startOfLagosDayUtc + ONE_DAY_MS;
  return nextLagosMidnightShifted - WAT_UTC_OFFSET_MS;
}

/**
 * Formats a human-readable countdown until the next midnight WAT reset (e.g. "6h 42m").
 */
export function formatTimeUntilReset(
  nowMs: number = Date.now(),
  nextResetMs: number = getNextLagosResetTimestamp(nowMs)
): string {
  const diffMs = Math.max(0, nextResetMs - nowMs);
  const totalMinutes = Math.ceil(diffMs / (60 * 1000));
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours <= 0) {
    return `${Math.max(1, minutes)}m`;
  }
  return `${hours}h ${String(minutes).padStart(2, '0')}m`;
}

/**
 * Canonical episode key so reopening, refreshing, pausing, or switching audio on the same episode
 * on the same calendar day never double-counts.
 */
export function buildDailyEpisodeAllowanceKey(animeSlug: string, episodeId: string): string {
  return `${String(animeSlug || '').trim().toLowerCase()}__${String(episodeId || '').trim().toLowerCase()}`;
}

export const REFERRAL_CODE_REGEX = /^[A-Z0-9]{8}$/;
const REFERRAL_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

export function normalizeReferralCode(raw: string | null | undefined): string {
  return String(raw || '')
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
}

export function isValidReferralCodeFormat(code: string | null | undefined): boolean {
  return REFERRAL_CODE_REGEX.test(String(code || '').trim().toUpperCase());
}

export function generateReferralCodeCandidate(): string {
  let out = '';
  const cryptoObj = typeof globalThis !== 'undefined' ? globalThis.crypto : undefined;
  if (cryptoObj && typeof cryptoObj.getRandomValues === 'function') {
    const bytes = new Uint8Array(8);
    cryptoObj.getRandomValues(bytes);
    for (let i = 0; i < 8; i += 1) {
      out += REFERRAL_ALPHABET[bytes[i] % REFERRAL_ALPHABET.length];
    }
    return out;
  }
  for (let i = 0; i < 8; i += 1) {
    out += REFERRAL_ALPHABET[Math.floor(Math.random() * REFERRAL_ALPHABET.length)];
  }
  return out;
}

export function buildReferralUnlockDocId(
  uid: string,
  dayKey: string,
  campaignVersion: number
): string {
  return `${String(uid || '').trim()}__${String(dayKey || '').trim()}__v${Math.max(
    1,
    Math.floor(Number(campaignVersion) || 1)
  )}`;
}

export function buildReferralShareUrl(origin: string, referralCode: string): string {
  const cleanOrigin = String(origin || '')
    .trim()
    .replace(/\/+$/, '');
  const cleanCode = normalizeReferralCode(referralCode);
  if (!cleanOrigin || !isValidReferralCodeFormat(cleanCode)) {
    return cleanOrigin || '/';
  }
  return `${cleanOrigin}/?ref=${encodeURIComponent(cleanCode)}`;
}

export const DEFAULT_WHATSAPP_REFERRAL_MESSAGE =
  "Hey! I've been watching some interesting episodes on TwinTails. Join me using my invitation link and enjoy unlimited episodes for today after signing up with Google!";

export function buildWhatsAppReferralShareUrl(referralLink: string): string {
  const text = `${DEFAULT_WHATSAPP_REFERRAL_MESSAGE} ${referralLink}`.trim();
  return `https://wa.me/?text=${encodeURIComponent(text)}`;
}

export function isPremiumSubscriptionActive(
  applications: ReadonlyArray<{
    paymentStatus?: string;
    expiresAt?: number | null;
  }>,
  nowMs: number = Date.now()
): boolean {
  if (!Array.isArray(applications) || applications.length === 0) return false;
  return applications.some((app) => {
    if (app.paymentStatus !== 'active') return false;
    if (typeof app.expiresAt === 'number' && Number.isFinite(app.expiresAt) && app.expiresAt > 0) {
      return app.expiresAt > nowMs;
    }
    return true;
  });
}

export function isReferralUnlockValidForToday(params: {
  platformMode: PlatformMode;
  referralCampaignVersion: number;
  todayKey: string;
  referralUnlockedDate?: string | null;
  referralUnlockModeVersion?: number | null;
}): boolean {
  if (params.platformMode !== 'REFERRAL_MODE') return false;
  if (!params.referralUnlockedDate || params.referralUnlockedDate !== params.todayKey) {
    return false;
  }
  return (
    typeof params.referralUnlockModeVersion === 'number' &&
    params.referralUnlockModeVersion === params.referralCampaignVersion
  );
}

export interface PlatformWatchAccessInput {
  isAdmin: boolean;
  isVerifiedStudent: boolean;
  isActivePremium: boolean;
  platformSettings: Pick<
    PlatformSettings,
    'platformMode' | 'dailyFreeLimit' | 'referralCampaignVersion'
  >;
  todayKey: string;
  nextResetMs: number;
  startedEpisodeKeysToday: string[];
  targetEpisodeKey: string;
  referralUnlockedDate?: string | null;
  referralUnlockModeVersion?: number | null;
  referralCode?: string;
  referralLink?: string;
}

export interface PlatformWatchAccessEvaluation {
  decision: WatchAccessDecision;
  newlyConsumed: boolean;
  updatedStartedEpisodeKeys: string[];
}

/**
 * Authoritative 8-step access engine matching Growth/Referral Mode and Premium/Monetization Mode:
 * 1. Unlimited entitlements (Admin -> Verified Student -> Active Premium) in BOTH modes.
 * 2. Episode uniqueness: already-counted episodes today never consume another slot and stay replayable even at 10/10.
 * 3. Daily free allowance: < dailyFreeLimit allows and consumes 1 unique slot.
 * 4. Active mode gate:
 *    - REFERRAL_MODE: checks referralUnlockedDate === today && referralUnlockModeVersion === campaignVersion.
 *    - PREMIUM_MODE: blocks with PREMIUM_REQUIRED.
 */
export function evaluatePlatformWatchAccess(
  input: PlatformWatchAccessInput
): PlatformWatchAccessEvaluation {
  const dailyLimit = Math.max(
    1,
    Math.floor(Number(input.platformSettings.dailyFreeLimit) || DAILY_FREE_EPISODE_LIMIT)
  );
  const campaignVersion = Math.max(
    1,
    Math.floor(Number(input.platformSettings.referralCampaignVersion) || 1)
  );
  const platformMode: PlatformMode =
    input.platformSettings.platformMode === 'PREMIUM_MODE' ? 'PREMIUM_MODE' : 'REFERRAL_MODE';

  const uniqueStarted = Array.from(
    new Set(
      (input.startedEpisodeKeysToday || [])
        .map((k) => String(k || '').trim().toLowerCase())
        .filter(Boolean)
    )
  );
  const normalizedTarget = String(input.targetEpisodeKey || '').trim().toLowerCase();

  const referralUnlockedToday = isReferralUnlockValidForToday({
    platformMode,
    referralCampaignVersion: campaignVersion,
    todayKey: input.todayKey,
    referralUnlockedDate: input.referralUnlockedDate,
    referralUnlockModeVersion: input.referralUnlockModeVersion,
  });

  const baseMeta = {
    platformMode,
    referralCampaignVersion: campaignVersion,
    dayKey: input.todayKey,
    nextResetMs: input.nextResetMs,
    dailyLimit,
    referralCode: input.referralCode,
    referralLink: input.referralLink,
    referralUnlockedToday,
    isAdmin: input.isAdmin,
    isVerifiedStudent: input.isVerifiedStudent,
    isActivePremium: input.isActivePremium,
  };

  // STEP 5: Unlimited entitlements (Admin -> Approved Student -> Active Premium)
  if (input.isAdmin || input.isVerifiedStudent || input.isActivePremium) {
    const reason = input.isAdmin
      ? 'ADMIN_ACCESS'
      : input.isVerifiedStudent
        ? 'STUDENT_ACCESS'
        : 'PREMIUM_ACCESS';
    return {
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      decision: {
        ...baseMeta,
        allowed: true,
        accessType: 'UNLIMITED',
        reason,
        episodesWatched: uniqueStarted.length,
        remainingCount: dailyLimit,
        startedEpisodeKeys: uniqueStarted,
      },
    };
  }

  // STEP 6: Already-counted unique episode today (always replayable without consuming another slot)
  if (normalizedTarget && uniqueStarted.includes(normalizedTarget)) {
    const usedCount = uniqueStarted.length;
    return {
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      decision: {
        ...baseMeta,
        allowed: true,
        accessType: referralUnlockedToday ? 'UNLIMITED' : 'FREE',
        reason: 'PREVIOUSLY_COUNTED_EPISODE',
        episodesWatched: usedCount,
        remainingCount: referralUnlockedToday ? dailyLimit : Math.max(0, dailyLimit - usedCount),
        startedEpisodeKeys: uniqueStarted,
      },
    };
  }

  // Referral unlock active today in REFERRAL_MODE grants unlimited access immediately
  if (referralUnlockedToday) {
    const updated = normalizedTarget ? [...uniqueStarted, normalizedTarget] : uniqueStarted;
    return {
      newlyConsumed: false,
      updatedStartedEpisodeKeys: updated,
      decision: {
        ...baseMeta,
        allowed: true,
        accessType: 'UNLIMITED',
        reason: 'REFERRAL_ACCESS',
        episodesWatched: updated.length,
        remainingCount: dailyLimit,
        startedEpisodeKeys: updated,
      },
    };
  }

  // STEP 7: Daily free allowance (< dailyLimit)
  if (uniqueStarted.length < dailyLimit) {
    const updated = normalizedTarget ? [...uniqueStarted, normalizedTarget] : uniqueStarted;
    const usedCount = updated.length;
    return {
      newlyConsumed: Boolean(normalizedTarget),
      updatedStartedEpisodeKeys: updated,
      decision: {
        ...baseMeta,
        allowed: true,
        accessType: 'FREE',
        reason: 'FREE_ACCESS',
        episodesWatched: usedCount,
        remainingCount: Math.max(0, dailyLimit - usedCount),
        startedEpisodeKeys: updated,
      },
    };
  }

  // STEP 8: Limit reached (10/10) -> apply active platform mode
  if (platformMode === 'REFERRAL_MODE') {
    return {
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      decision: {
        ...baseMeta,
        allowed: false,
        accessType: 'BLOCKED',
        reason: 'REFERRAL_REQUIRED',
        episodesWatched: uniqueStarted.length,
        remainingCount: 0,
        startedEpisodeKeys: uniqueStarted,
      },
    };
  }

  return {
    newlyConsumed: false,
    updatedStartedEpisodeKeys: uniqueStarted,
    decision: {
      ...baseMeta,
      allowed: false,
      accessType: 'BLOCKED',
      reason: 'PREMIUM_REQUIRED',
      episodesWatched: uniqueStarted.length,
      remainingCount: 0,
      startedEpisodeKeys: uniqueStarted,
    },
  };
}

export interface AllowanceEvaluationInput {
  startedEpisodeKeys: string[];
  targetEpisodeKey: string;
  isUnlimited: boolean;
  maxAllowance?: number;
}

export interface AllowanceEvaluationResult {
  allowed: boolean;
  isUnlimited: boolean;
  alreadyStartedToday: boolean;
  newlyConsumed: boolean;
  updatedStartedEpisodeKeys: string[];
  usedCount: number;
  remainingCount: number;
  maxAllowance: number;
  reason?: 'unlimited' | 'already_started' | 'consumed' | 'allowance_exhausted';
}

/**
 * Legacy-compatible pure helper retained for guest preview / offline evaluations.
 */
export function evaluateEpisodeAllowance({
  startedEpisodeKeys,
  targetEpisodeKey,
  isUnlimited,
  maxAllowance = DAILY_FREE_EPISODE_LIMIT,
}: AllowanceEvaluationInput): AllowanceEvaluationResult {
  const uniqueStarted = Array.from(
    new Set((startedEpisodeKeys || []).map((k) => String(k || '').trim()).filter(Boolean))
  );
  const normalizedTarget = String(targetEpisodeKey || '').trim();

  if (isUnlimited) {
    const updated =
      normalizedTarget && !uniqueStarted.includes(normalizedTarget)
        ? [...uniqueStarted, normalizedTarget]
        : uniqueStarted;
    return {
      allowed: true,
      isUnlimited: true,
      alreadyStartedToday: uniqueStarted.includes(normalizedTarget),
      newlyConsumed: false,
      updatedStartedEpisodeKeys: updated,
      usedCount: updated.length,
      remainingCount: maxAllowance,
      maxAllowance,
      reason: 'unlimited',
    };
  }

  if (normalizedTarget && uniqueStarted.includes(normalizedTarget)) {
    const usedCount = uniqueStarted.length;
    return {
      allowed: true,
      isUnlimited: false,
      alreadyStartedToday: true,
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      usedCount,
      remainingCount: Math.max(0, maxAllowance - usedCount),
      maxAllowance,
      reason: 'already_started',
    };
  }

  if (uniqueStarted.length >= maxAllowance) {
    return {
      allowed: false,
      isUnlimited: false,
      alreadyStartedToday: false,
      newlyConsumed: false,
      updatedStartedEpisodeKeys: uniqueStarted,
      usedCount: uniqueStarted.length,
      remainingCount: 0,
      maxAllowance,
      reason: 'allowance_exhausted',
    };
  }

  const updated = normalizedTarget ? [...uniqueStarted, normalizedTarget] : uniqueStarted;
  const usedCount = updated.length;
  return {
    allowed: true,
    isUnlimited: false,
    alreadyStartedToday: false,
    newlyConsumed: Boolean(normalizedTarget),
    updatedStartedEpisodeKeys: updated,
    usedCount,
    remainingCount: Math.max(0, maxAllowance - usedCount),
    maxAllowance,
    reason: 'consumed',
  };
}

export interface CountryPricingTier {
  countryCode: string;
  countryName: string;
  currency: string;
  amountMajor: number;
  amountMinor: number;
  amountFormatted: string;
  intervalLabel: string;
}

const COUNTRY_PRICING_MAP: Record<string, CountryPricingTier> = {
  NG: {
    countryCode: 'NG',
    countryName: 'Nigeria',
    currency: 'NGN',
    amountMajor: 500,
    amountMinor: 50000,
    amountFormatted: '₦500',
    intervalLabel: 'per month',
  },
  GH: {
    countryCode: 'GH',
    countryName: 'Ghana',
    currency: 'GHS',
    amountMajor: 25,
    amountMinor: 2500,
    amountFormatted: 'GH₵25',
    intervalLabel: 'per month',
  },
  KE: {
    countryCode: 'KE',
    countryName: 'Kenya',
    currency: 'KES',
    amountMajor: 250,
    amountMinor: 25000,
    amountFormatted: 'KSh 250',
    intervalLabel: 'per month',
  },
  ZA: {
    countryCode: 'ZA',
    countryName: 'South Africa',
    currency: 'ZAR',
    amountMajor: 35,
    amountMinor: 3500,
    amountFormatted: 'R35',
    intervalLabel: 'per month',
  },
  GB: {
    countryCode: 'GB',
    countryName: 'United Kingdom',
    currency: 'GBP',
    amountMajor: 1.59,
    amountMinor: 159,
    amountFormatted: '£1.59',
    intervalLabel: 'per month',
  },
  DE: {
    countryCode: 'DE',
    countryName: 'Germany (Eurozone)',
    currency: 'EUR',
    amountMajor: 1.79,
    amountMinor: 179,
    amountFormatted: '€1.79',
    intervalLabel: 'per month',
  },
  FR: {
    countryCode: 'FR',
    countryName: 'France (Eurozone)',
    currency: 'EUR',
    amountMajor: 1.79,
    amountMinor: 179,
    amountFormatted: '€1.79',
    intervalLabel: 'per month',
  },
  CA: {
    countryCode: 'CA',
    countryName: 'Canada',
    currency: 'CAD',
    amountMajor: 2.49,
    amountMinor: 249,
    amountFormatted: 'CA$2.49',
    intervalLabel: 'per month',
  },
  IN: {
    countryCode: 'IN',
    countryName: 'India',
    currency: 'INR',
    amountMajor: 149,
    amountMinor: 14900,
    amountFormatted: '₹149',
    intervalLabel: 'per month',
  },
  US: {
    countryCode: 'US',
    countryName: 'International (USD)',
    currency: 'USD',
    amountMajor: 1.99,
    amountMinor: 199,
    amountFormatted: '$1.99',
    intervalLabel: 'per month',
  },
};

export const SUPPORTED_PRICING_COUNTRIES: readonly CountryPricingTier[] = Object.values(
  COUNTRY_PRICING_MAP
);

/**
 * Resolves country-aware pricing for Premium Membership.
 * Nigeria ('NG') is strictly ₦500 NGN; other countries map to their Stripe-supported local currency.
 */
export function resolvePremiumPricingForCountry(countryCodeInput?: string | null): CountryPricingTier {
  const code = String(countryCodeInput || 'NG').trim().toUpperCase();
  return (
    COUNTRY_PRICING_MAP[code] || {
      ...COUNTRY_PRICING_MAP.US,
      countryCode: code || 'US',
    }
  );
}
