import crypto from 'node:crypto';
import type {
  PlatformMode,
  PlatformModeHistoryEntry,
  PlatformSettings,
  WatchAccessDecision,
} from '../types/anime.ts';
import {
  buildDailyEpisodeAllowanceKey,
  buildReferralShareUrl,
  buildReferralUnlockDocId,
  DAILY_FREE_EPISODE_LIMIT,
  DEFAULT_PLATFORM_SETTINGS,
  evaluatePlatformWatchAccess,
  generateReferralCodeCandidate,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
  isPremiumSubscriptionActive,
  isValidReferralCodeFormat,
  normalizeReferralCode,
} from './dailyAllowanceLogic.ts';
import {
  checkUserIsAdminRest,
  fsCommitAtomicWrites,
  fsGetDoc,
  fsListCollection,
  fsQueryByField,
  type AtomicWriteSpec,
  type VerifiedFirebaseUser,
} from './firebaseServerRest.ts';
import { mintPlaybackToken } from './playbackTokenServer.ts';

export const REFERRAL_COOKIE_NAME = 'tt_ref';
const REFERRAL_COOKIE_MAX_AGE_SECONDS = 7 * 24 * 60 * 60; // 7 days
const NEW_ACCOUNT_MAX_AGE_MS = 25 * 60 * 1000; // 25 minutes registration grace window

// Per-UID async mutex to guarantee atomic concurrency safety for watch allowance & referral redemption
const uidLockChains = new Map<string, Promise<unknown>>();

export async function withUidLock<T>(uid: string, fn: () => Promise<T>): Promise<T> {
  const key = String(uid || 'anon').trim() || 'anon';
  const previous = uidLockChains.get(key) || Promise.resolve();
  let releaseNext!: () => void;
  const currentGate = new Promise<void>((resolve) => {
    releaseNext = resolve;
  });
  const chained = previous.then(() => currentGate);
  uidLockChains.set(key, chained);

  await previous;
  try {
    return await fn();
  } finally {
    releaseNext();
    if (uidLockChains.get(key) === chained) {
      uidLockChains.delete(key);
    }
  }
}

// In-memory daily episode cache to harden single-instance burst requests alongside Firestore persistence
const serverDailyAllowanceCache = new Map<string, Set<string>>();

function getAllowanceCacheKey(uid: string, dayKey: string): string {
  return `${uid}::${dayKey}`;
}

function getMergedCachedEpisodes(uid: string, dayKey: string, remoteKeys: string[]): string[] {
  const cacheKey = getAllowanceCacheKey(uid, dayKey);
  const existing = serverDailyAllowanceCache.get(cacheKey);
  const merged = new Set<string>(remoteKeys.map((k) => String(k || '').trim().toLowerCase()).filter(Boolean));
  if (existing) {
    for (const k of existing) merged.add(k);
  }
  serverDailyAllowanceCache.set(cacheKey, merged);
  if (serverDailyAllowanceCache.size > 4000) {
    const firstKey = serverDailyAllowanceCache.keys().next().value;
    if (firstKey) serverDailyAllowanceCache.delete(firstKey);
  }
  return Array.from(merged);
}

function rememberCachedEpisodes(uid: string, dayKey: string, keys: string[]): void {
  const cacheKey = getAllowanceCacheKey(uid, dayKey);
  const set = serverDailyAllowanceCache.get(cacheKey) || new Set<string>();
  for (const k of keys) {
    const clean = String(k || '').trim().toLowerCase();
    if (clean) set.add(clean);
  }
  serverDailyAllowanceCache.set(cacheKey, set);
}

// ------------------------------------------------------------------
// Cookie & Origin Helpers
// ------------------------------------------------------------------

export function parseCookieHeader(cookieHeader: string | string[] | undefined): Record<string, string> {
  const raw = Array.isArray(cookieHeader) ? cookieHeader.join('; ') : String(cookieHeader || '');
  const result: Record<string, string> = {};
  if (!raw) return result;
  for (const part of raw.split(';')) {
    const eqIdx = part.indexOf('=');
    if (eqIdx <= 0) continue;
    const key = part.slice(0, eqIdx).trim();
    const val = part.slice(eqIdx + 1).trim();
    if (key) {
      try {
        result[key] = decodeURIComponent(val);
      } catch {
        result[key] = val;
      }
    }
  }
  return result;
}

export function buildReferralCookieHeader(referralCode: string, isSecure: boolean): string {
  const clean = normalizeReferralCode(referralCode);
  const parts = [
    `${REFERRAL_COOKIE_NAME}=${encodeURIComponent(clean)}`,
    'Path=/',
    'HttpOnly',
    `Max-Age=${REFERRAL_COOKIE_MAX_AGE_SECONDS}`,
  ];
  if (isSecure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function buildClearReferralCookieHeader(isSecure: boolean): string {
  const parts = [`${REFERRAL_COOKIE_NAME}=`, 'Path=/', 'HttpOnly', 'Max-Age=0'];
  if (isSecure) {
    parts.push('Secure', 'SameSite=None', 'Partitioned');
  } else {
    parts.push('SameSite=Lax');
  }
  return parts.join('; ');
}

export function isRequestSecure(headers: Record<string, string | string[] | undefined>): boolean {
  const proto = String(headers['x-forwarded-proto'] || '').toLowerCase();
  if (proto.includes('https')) return true;
  const origin = String(headers.origin || '').toLowerCase();
  if (origin.startsWith('https://')) return true;
  const host = String(headers['x-forwarded-host'] || headers.host || '').toLowerCase();
  return Boolean(host && !host.includes('localhost') && !host.startsWith('127.0.0.1'));
}

export function resolveRequestOriginFromHeaders(
  headers: Record<string, string | string[] | undefined>
): string {
  const originHeader = String(headers.origin || '').trim();
  if (/^https?:\/\//i.test(originHeader)) {
    return originHeader.replace(/\/+$/, '');
  }
  const host = String(headers['x-forwarded-host'] || headers.host || '').trim();
  const proto = isRequestSecure(headers) ? 'https' : 'http';
  if (host) {
    return `${proto}://${host}`.replace(/\/+$/, '');
  }
  return 'http://localhost:3000';
}

export function isSameOriginMutation(
  headers: Record<string, string | string[] | undefined>
): boolean {
  const origin = String(headers.origin || '').trim();
  if (!origin) return true;
  const host = String(headers['x-forwarded-host'] || headers.host || '').trim().toLowerCase();
  if (!host) return true;
  try {
    const parsedOrigin = new URL(origin);
    return parsedOrigin.host.toLowerCase() === host;
  } catch {
    return false;
  }
}

// ------------------------------------------------------------------
// Global Platform Settings & Mode Switching
// ------------------------------------------------------------------

export function normalizePlatformSettingsDoc(
  data: Record<string, unknown> | null,
  exists: boolean
): PlatformSettings {
  if (!exists || !data) {
    return { ...DEFAULT_PLATFORM_SETTINGS, initialized: false };
  }
  const platformMode: PlatformMode =
    data.platformMode === 'PREMIUM_MODE' ? 'PREMIUM_MODE' : 'REFERRAL_MODE';
  const dailyFreeLimit = Math.max(
    1,
    Math.min(100, Math.floor(Number(data.dailyFreeLimit) || DAILY_FREE_EPISODE_LIMIT))
  );
  const referralCampaignVersion = Math.max(
    1,
    Math.floor(Number(data.referralCampaignVersion) || 1)
  );
  return {
    platformMode,
    dailyFreeLimit,
    referralRewardsEnabled: platformMode === 'REFERRAL_MODE',
    referralCampaignVersion,
    updatedBy: String(data.updatedBy || 'system'),
    updatedAt: Number(data.updatedAt) || 0,
    initialized: true,
  };
}

export async function getGlobalPlatformSettingsServer(idToken?: string): Promise<PlatformSettings> {
  try {
    const docRes = await fsGetDoc('platformSettings/global', idToken);
    return normalizePlatformSettingsDoc(docRes.data, docRes.exists);
  } catch {
    return { ...DEFAULT_PLATFORM_SETTINGS, initialized: false };
  }
}

export async function getPlatformModeHistoryServer(
  verifiedAdmin: VerifiedFirebaseUser
): Promise<PlatformModeHistoryEntry[]> {
  const rows = await fsListCollection({
    collectionId: 'platformModeHistory',
    idToken: verifiedAdmin.idToken,
    pageSize: 50,
  });

  const parsed: PlatformModeHistoryEntry[] = rows.map(({ id, data }) => ({
    id: String(data.id || id),
    previousMode: data.previousMode === 'PREMIUM_MODE' ? 'PREMIUM_MODE' : 'REFERRAL_MODE',
    newMode: data.newMode === 'PREMIUM_MODE' ? 'PREMIUM_MODE' : 'REFERRAL_MODE',
    previousVersion: Number(data.previousVersion) || 1,
    newVersion: Number(data.newVersion) || 1,
    adminUid: String(data.adminUid || ''),
    adminEmail: String(data.adminEmail || ''),
    changedAt: Number(data.changedAt) || 0,
  }));

  parsed.sort((a, b) => b.changedAt - a.changedAt);
  return parsed;
}

export async function switchGlobalPlatformModeServer(params: {
  verifiedAdmin: VerifiedFirebaseUser;
  nextMode: PlatformMode;
  dailyFreeLimit?: number;
}): Promise<{
  ok: boolean;
  status: number;
  settings?: PlatformSettings;
  historyEntry?: PlatformModeHistoryEntry;
  error?: string;
}> {
  const isAdmin = await checkUserIsAdminRest(params.verifiedAdmin);
  if (!isAdmin) {
    return { ok: false, status: 403, error: 'Admin privileges required.' };
  }

  const nextMode: PlatformMode =
    params.nextMode === 'PREMIUM_MODE' ? 'PREMIUM_MODE' : 'REFERRAL_MODE';

  const currentDoc = await fsGetDoc('platformSettings/global', params.verifiedAdmin.idToken);
  const current = normalizePlatformSettingsDoc(currentDoc.data, currentDoc.exists);

  const nextDailyLimit = Math.max(
    1,
    Math.min(
      100,
      Math.floor(
        params.dailyFreeLimit !== undefined
          ? Number(params.dailyFreeLimit)
          : current.dailyFreeLimit || DAILY_FREE_EPISODE_LIMIT
      )
    )
  );

  // Increment campaign version on every switch (and on initial explicit switch) so prior unlocks are invalidated immediately
  const nextVersion = current.referralCampaignVersion + 1;
  const historyId = `mode_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;

  const writes: AtomicWriteSpec[] = [
    {
      docPath: 'platformSettings/global',
      fields: {
        platformMode: nextMode,
        dailyFreeLimit: nextDailyLimit,
        referralRewardsEnabled: nextMode === 'REFERRAL_MODE',
        referralCampaignVersion: nextVersion,
        updatedBy: params.verifiedAdmin.uid,
      },
      serverTimestampFields: ['updatedAt'],
      precondition: currentDoc.exists ? { exists: true } : { exists: false },
    },
    {
      docPath: `platformModeHistory/${historyId}`,
      fields: {
        id: historyId,
        previousMode: current.platformMode,
        newMode: nextMode,
        previousVersion: current.referralCampaignVersion,
        newVersion: nextVersion,
        adminUid: params.verifiedAdmin.uid,
        adminEmail: params.verifiedAdmin.email || 'admin@twintails.app',
      },
      serverTimestampFields: ['changedAt'],
      precondition: { exists: false },
    },
  ];

  const commitRes = await fsCommitAtomicWrites(params.verifiedAdmin.idToken, writes);
  if (!commitRes.ok) {
    return {
      ok: false,
      status: commitRes.status === 403 ? 403 : 500,
      error: commitRes.error || 'Failed to persist platform mode change.',
    };
  }

  const nowMs = Date.now();
  return {
    ok: true,
    status: 200,
    settings: {
      platformMode: nextMode,
      dailyFreeLimit: nextDailyLimit,
      referralRewardsEnabled: nextMode === 'REFERRAL_MODE',
      referralCampaignVersion: nextVersion,
      updatedBy: params.verifiedAdmin.uid,
      updatedAt: nowMs,
      initialized: true,
    },
    historyEntry: {
      id: historyId,
      previousMode: current.platformMode,
      newMode: nextMode,
      previousVersion: current.referralCampaignVersion,
      newVersion: nextVersion,
      adminUid: params.verifiedAdmin.uid,
      adminEmail: params.verifiedAdmin.email || 'admin@twintails.app',
      changedAt: nowMs,
    },
  };
}

// ------------------------------------------------------------------
// Referral Code Ensure & Atomic Referral Redemption
// ------------------------------------------------------------------

export async function ensureUserReferralCodeServer(
  verifiedUser: VerifiedFirebaseUser,
  origin: string
): Promise<{
  ok: boolean;
  referralCode: string;
  referralLink: string;
  error?: string;
}> {
  return withUidLock(`refcode:${verifiedUser.uid}`, async () => {
    const userDoc = await fsGetDoc(`users/${verifiedUser.uid}`, verifiedUser.idToken);
    const existingCode = normalizeReferralCode(
      userDoc.exists && userDoc.data ? String(userDoc.data.referralCode || '') : ''
    );
    if (isValidReferralCodeFormat(existingCode)) {
      return {
        ok: true,
        referralCode: existingCode,
        referralLink: buildReferralShareUrl(origin, existingCode),
      };
    }

    for (let attempt = 0; attempt < 6; attempt += 1) {
      const candidate = generateReferralCodeCandidate();
      const writes: AtomicWriteSpec[] = [
        {
          docPath: `referralCodes/${candidate}`,
          fields: {
            code: candidate,
            ownerUid: verifiedUser.uid,
          },
          serverTimestampFields: ['createdAt'],
          precondition: { exists: false },
        },
      ];

      if (userDoc.exists) {
        writes.push({
          docPath: `users/${verifiedUser.uid}`,
          fields: {
            referralCode: candidate,
          },
          updateMaskFields: ['referralCode'],
          serverTimestampFields: ['updatedAt'],
          precondition: { exists: true },
        });
      } else {
        writes.push({
          docPath: `users/${verifiedUser.uid}`,
          fields: {
            uid: verifiedUser.uid,
            displayName: (verifiedUser.displayName || 'Otaku Viewer').slice(0, 60),
            email: verifiedUser.email || `${verifiedUser.uid}@users.twintails.app`,
            photoURL: verifiedUser.photoUrl || '',
            bio: 'Anime enthusiast on TwinTails',
            preferredQuality: 'auto',
            autoPlayNext: true,
            accountStatus: 'active',
            referralCode: candidate,
          },
          serverTimestampFields: ['createdAt', 'updatedAt'],
          precondition: { exists: false },
        });
      }

      const commitRes = await fsCommitAtomicWrites(verifiedUser.idToken, writes);
      if (commitRes.ok) {
        return {
          ok: true,
          referralCode: candidate,
          referralLink: buildReferralShareUrl(origin, candidate),
        };
      }
      // If 409/412 collision on referralCodes/{candidate}, retry with another candidate
      if (commitRes.status !== 409 && commitRes.status !== 412 && commitRes.status !== 400) {
        return {
          ok: false,
          referralCode: '',
          referralLink: origin,
          error: commitRes.error || 'Could not assign referral code.',
        };
      }
    }

    return {
      ok: false,
      referralCode: '',
      referralLink: origin,
      error: 'Unable to reserve a unique referral code. Please retry.',
    };
  });
}

export interface RedeemReferralResult {
  ok: boolean;
  redeemed: boolean;
  rewardGranted: boolean;
  reason:
    | 'UNLOCKED_BOTH'
    | 'RECORDED_NO_REWARD_PREMIUM_MODE'
    | 'NO_REFERRAL_CODE'
    | 'INVALID_CODE'
    | 'SELF_REFERRAL'
    | 'ALREADY_REDEEMED'
    | 'EXISTING_ACCOUNT'
    | 'GOOGLE_AUTH_REQUIRED'
    | 'CODE_NOT_FOUND'
    | 'COMMIT_FAILED';
  platformMode?: PlatformMode;
  unlockedDayKey?: string;
  campaignVersion?: number;
  message: string;
}

export function isEligibleNewGoogleAccount(params: {
  verifiedUser: VerifiedFirebaseUser;
  userProfileData: Record<string, unknown> | null;
  hasExistingDailyAllowanceToday: boolean;
  nowMs?: number;
}): { eligible: boolean; reason?: 'GOOGLE_AUTH_REQUIRED' | 'EXISTING_ACCOUNT' } {
  if (!params.verifiedUser.isGoogleProvider || !params.verifiedUser.emailVerified) {
    return { eligible: false, reason: 'GOOGLE_AUTH_REQUIRED' };
  }

  if (params.userProfileData?.referredBy) {
    return { eligible: false, reason: 'EXISTING_ACCOUNT' };
  }

  if (params.hasExistingDailyAllowanceToday) {
    return { eligible: false, reason: 'EXISTING_ACCOUNT' };
  }

  const nowMs = params.nowMs ?? Date.now();
  const createdAtMs = Number(params.verifiedUser.createdAtMs) || 0;
  const lastLoginAtMs = Number(params.verifiedUser.lastLoginAtMs) || 0;

  if (createdAtMs > 0) {
    const accountAgeMs = nowMs - createdAtMs;
    const loginDeltaMs = lastLoginAtMs > 0 ? Math.abs(lastLoginAtMs - createdAtMs) : 0;
    // Account must be freshly created (within 25 minutes OR first-ever login session within 5 minutes of creation)
    if (accountAgeMs > NEW_ACCOUNT_MAX_AGE_MS && loginDeltaMs > 5 * 60 * 1000) {
      return { eligible: false, reason: 'EXISTING_ACCOUNT' };
    }
    // Also reject accounts older than 24h even if lastLoginAtMs wasn't refreshed
    if (accountAgeMs > 24 * 60 * 60 * 1000) {
      return { eligible: false, reason: 'EXISTING_ACCOUNT' };
    }
  }

  return { eligible: true };
}

export async function redeemReferralServer(params: {
  verifiedUser: VerifiedFirebaseUser;
  referralCode: string;
  nowMs?: number;
}): Promise<RedeemReferralResult> {
  const cleanCode = normalizeReferralCode(params.referralCode);
  if (!cleanCode) {
    return {
      ok: true,
      redeemed: false,
      rewardGranted: false,
      reason: 'NO_REFERRAL_CODE',
      message: 'No pending referral code to redeem.',
    };
  }
  if (!isValidReferralCodeFormat(cleanCode)) {
    return {
      ok: false,
      redeemed: false,
      rewardGranted: false,
      reason: 'INVALID_CODE',
      message: 'Invalid referral code format.',
    };
  }

  return withUidLock(`redeem:${params.verifiedUser.uid}`, async () => {
    const nowMs = params.nowMs ?? Date.now();
    const todayKey = getLagosViewingDayKey(nowMs);

    const [
      existingRedemption,
      codeDoc,
      userDoc,
      todayAllowanceDoc,
      platformSettings,
    ] = await Promise.all([
      fsGetDoc(`referralRedemptions/${params.verifiedUser.uid}`, params.verifiedUser.idToken),
      fsGetDoc(`referralCodes/${cleanCode}`, params.verifiedUser.idToken),
      fsGetDoc(`users/${params.verifiedUser.uid}`, params.verifiedUser.idToken),
      fsGetDoc(
        `users/${params.verifiedUser.uid}/dailyAllowance/${todayKey}`,
        params.verifiedUser.idToken
      ),
      getGlobalPlatformSettingsServer(params.verifiedUser.idToken),
    ]);

    if (existingRedemption.exists) {
      return {
        ok: true,
        redeemed: false,
        rewardGranted: Boolean(existingRedemption.data?.rewardGranted),
        reason: 'ALREADY_REDEEMED',
        platformMode: platformSettings.platformMode,
        unlockedDayKey: String(existingRedemption.data?.unlockedDayKey || todayKey),
        campaignVersion: Number(existingRedemption.data?.campaignVersion) || platformSettings.referralCampaignVersion,
        message: 'Referral already processed for this account.',
      };
    }

    if (!codeDoc.exists || !codeDoc.data?.ownerUid) {
      return {
        ok: false,
        redeemed: false,
        rewardGranted: false,
        reason: 'CODE_NOT_FOUND',
        message: 'Referral code was not found.',
      };
    }

    const referrerUid = String(codeDoc.data.ownerUid);
    if (referrerUid === params.verifiedUser.uid) {
      return {
        ok: false,
        redeemed: false,
        rewardGranted: false,
        reason: 'SELF_REFERRAL',
        message: 'You cannot redeem your own referral link.',
      };
    }

    const eligibility = isEligibleNewGoogleAccount({
      verifiedUser: params.verifiedUser,
      userProfileData: userDoc.data,
      hasExistingDailyAllowanceToday:
        todayAllowanceDoc.exists && Number(todayAllowanceDoc.data?.usedCount || 0) > 0,
      nowMs,
    });

    if (!eligibility.eligible) {
      return {
        ok: false,
        redeemed: false,
        rewardGranted: false,
        reason: eligibility.reason || 'EXISTING_ACCOUNT',
        message:
          eligibility.reason === 'GOOGLE_AUTH_REQUIRED'
            ? 'Referral rewards require signing up with a verified Google account.'
            : 'Referral rewards only apply to genuinely new accounts on first signup.',
      };
    }

    const grantReward = platformSettings.platformMode === 'REFERRAL_MODE';
    const campaignVersion = platformSettings.referralCampaignVersion;

    const writes: AtomicWriteSpec[] = [
      {
        docPath: `referralRedemptions/${params.verifiedUser.uid}`,
        fields: {
          inviteeUid: params.verifiedUser.uid,
          referrerUid,
          referralCode: cleanCode,
          rewardGranted: grantReward,
          platformMode: platformSettings.platformMode,
          unlockedDayKey: todayKey,
          campaignVersion,
        },
        serverTimestampFields: ['createdAt'],
        precondition: { exists: false },
      },
    ];

    // Attach immutable referredBy onto user profile if profile already exists without it
    if (userDoc.exists && !userDoc.data?.referredBy) {
      writes.push({
        docPath: `users/${params.verifiedUser.uid}`,
        fields: {
          referredBy: referrerUid,
        },
        updateMaskFields: ['referredBy'],
        serverTimestampFields: ['updatedAt'],
        precondition: { exists: true },
      });
    }

    if (grantReward) {
      const inviteeUnlockId = buildReferralUnlockDocId(
        params.verifiedUser.uid,
        todayKey,
        campaignVersion
      );
      const referrerUnlockId = buildReferralUnlockDocId(
        referrerUid,
        todayKey,
        campaignVersion
      );

      writes.push(
        {
          docPath: `referralUnlocks/${inviteeUnlockId}`,
          fields: {
            id: inviteeUnlockId,
            uid: params.verifiedUser.uid,
            dayKey: todayKey,
            campaignVersion,
            redemptionId: params.verifiedUser.uid,
            role: 'invitee',
          },
          serverTimestampFields: ['createdAt'],
          precondition: { exists: false },
        },
        {
          docPath: `referralUnlocks/${referrerUnlockId}`,
          fields: {
            id: referrerUnlockId,
            uid: referrerUid,
            dayKey: todayKey,
            campaignVersion,
            redemptionId: params.verifiedUser.uid,
            role: 'referrer',
          },
          serverTimestampFields: ['createdAt'],
        }
      );
    }

    const commitRes = await fsCommitAtomicWrites(params.verifiedUser.idToken, writes);
    if (!commitRes.ok) {
      return {
        ok: false,
        redeemed: false,
        rewardGranted: false,
        reason: 'COMMIT_FAILED',
        message: commitRes.error || 'Unable to complete referral redemption right now.',
      };
    }

    if (grantReward) {
      return {
        ok: true,
        redeemed: true,
        rewardGranted: true,
        reason: 'UNLOCKED_BOTH',
        platformMode: platformSettings.platformMode,
        unlockedDayKey: todayKey,
        campaignVersion,
        message: 'Welcome to TwinTails! Unlimited episodes have been unlocked for today for both you and your inviter.',
      };
    }

    return {
      ok: true,
      redeemed: true,
      rewardGranted: false,
      reason: 'RECORDED_NO_REWARD_PREMIUM_MODE',
      platformMode: platformSettings.platformMode,
      unlockedDayKey: todayKey,
      campaignVersion,
      message: 'Welcome to TwinTails! Your referral was recorded. Daily free limit is 10 episodes while Premium Mode is active.',
    };
  });
}

// ------------------------------------------------------------------
// Authoritative Server-Side Watch Access Check
// ------------------------------------------------------------------

export async function checkWatchAccessServer(params: {
  verifiedUser: VerifiedFirebaseUser;
  animeSlug: string;
  episodeId: string;
  origin: string;
  consume?: boolean;
  nowMs?: number;
}): Promise<WatchAccessDecision> {
  return withUidLock(`watch:${params.verifiedUser.uid}`, async () => {
    const nowMs = params.nowMs ?? Date.now();
    const todayKey = getLagosViewingDayKey(nowMs);
    const nextResetMs = getNextLagosResetTimestamp(nowMs);
    const targetEpisodeKey = buildDailyEpisodeAllowanceKey(params.animeSlug, params.episodeId);

    // Fetch live platform settings first so we know exact active campaignVersion
    const platformSettings = await getGlobalPlatformSettingsServer(params.verifiedUser.idToken);
    const unlockDocId = buildReferralUnlockDocId(
      params.verifiedUser.uid,
      todayKey,
      platformSettings.referralCampaignVersion
    );

    const [
      isAdmin,
      verifiedStudentDoc,
      premiumApps,
      allowanceDoc,
      referralUnlockDoc,
      userDoc,
    ] = await Promise.all([
      checkUserIsAdminRest(params.verifiedUser),
      fsGetDoc(`verifiedStudents/${params.verifiedUser.uid}`, params.verifiedUser.idToken).catch(
        () => ({ exists: false, data: null, status: 500 })
      ),
      fsQueryByField({
        collectionId: 'premiumApplications',
        fieldPath: 'uid',
        value: params.verifiedUser.uid,
        idToken: params.verifiedUser.idToken,
        limit: 15,
      }).catch(() => []),
      fsGetDoc(
        `users/${params.verifiedUser.uid}/dailyAllowance/${todayKey}`,
        params.verifiedUser.idToken
      ).catch(() => ({ exists: false, data: null, status: 500 })),
      fsGetDoc(`referralUnlocks/${unlockDocId}`, params.verifiedUser.idToken).catch(() => ({
        exists: false,
        data: null,
        status: 500,
      })),
      fsGetDoc(`users/${params.verifiedUser.uid}`, params.verifiedUser.idToken).catch(() => ({
        exists: false,
        data: null,
        status: 500,
      })),
    ]);

    const isVerifiedStudent = Boolean(verifiedStudentDoc.exists);
    const isActivePremium = isPremiumSubscriptionActive(
      premiumApps.map((row) => ({
        paymentStatus: String(row.data.paymentStatus || ''),
        expiresAt: typeof row.data.expiresAt === 'number' ? row.data.expiresAt : undefined,
      })),
      nowMs
    );

    const remoteStartedKeys = Array.isArray(allowanceDoc.data?.startedEpisodeKeys)
      ? (allowanceDoc.data?.startedEpisodeKeys as unknown[]).map((k) => String(k || '').trim())
      : [];
    const mergedStartedKeys = getMergedCachedEpisodes(
      params.verifiedUser.uid,
      todayKey,
      remoteStartedKeys
    );

    let referralCode = normalizeReferralCode(
      userDoc.exists && userDoc.data ? String(userDoc.data.referralCode || '') : ''
    );
    let referralLink = isValidReferralCodeFormat(referralCode)
      ? buildReferralShareUrl(params.origin, referralCode)
      : undefined;

    // Lazily assign a unique referral code if the user needs one (especially when blocked in REFERRAL_MODE)
    if (!isValidReferralCodeFormat(referralCode)) {
      const ensured = await ensureUserReferralCodeServer(params.verifiedUser, params.origin);
      if (ensured.ok && ensured.referralCode) {
        referralCode = ensured.referralCode;
        referralLink = ensured.referralLink;
      }
    }

    const referralUnlockedDate =
      referralUnlockDoc.exists && referralUnlockDoc.data?.dayKey
        ? String(referralUnlockDoc.data.dayKey)
        : null;
    const referralUnlockModeVersion =
      referralUnlockDoc.exists && typeof referralUnlockDoc.data?.campaignVersion === 'number'
        ? Number(referralUnlockDoc.data.campaignVersion)
        : null;

    const evaluation = evaluatePlatformWatchAccess({
      isAdmin,
      isVerifiedStudent,
      isActivePremium,
      platformSettings,
      todayKey,
      nextResetMs,
      startedEpisodeKeysToday: mergedStartedKeys,
      targetEpisodeKey,
      referralUnlockedDate,
      referralUnlockModeVersion,
      referralCode: referralCode || undefined,
      referralLink,
    });

    // Atomically persist newly consumed unique episode slot
    if (
      params.consume !== false &&
      evaluation.decision.allowed &&
      evaluation.newlyConsumed &&
      targetEpisodeKey
    ) {
      rememberCachedEpisodes(
        params.verifiedUser.uid,
        todayKey,
        evaluation.updatedStartedEpisodeKeys
      );

      await fsCommitAtomicWrites(params.verifiedUser.idToken, [
        {
          docPath: `users/${params.verifiedUser.uid}/dailyAllowance/${todayKey}`,
          fields: {
            userId: params.verifiedUser.uid,
            dayKey: todayKey,
            startedEpisodeKeys: evaluation.updatedStartedEpisodeKeys,
            usedCount: evaluation.updatedStartedEpisodeKeys.length,
          },
          serverTimestampFields: ['updatedAt'],
        },
      ]);
    }

    if (evaluation.decision.allowed) {
      const playbackToken = mintPlaybackToken({
        sub: params.verifiedUser.uid,
        episodeKey: targetEpisodeKey || '*',
        scope: 'user',
        ttlSeconds: 7200,
        nowMs,
      });
      return {
        ...evaluation.decision,
        playbackToken,
      };
    }

    return evaluation.decision;
  });
}

export function mintGuestPreviewAccess(params: {
  animeSlug: string;
  episodeId: string;
  platformSettings: PlatformSettings;
  nowMs?: number;
}): WatchAccessDecision {
  const nowMs = params.nowMs ?? Date.now();
  const todayKey = getLagosViewingDayKey(nowMs);
  const nextResetMs = getNextLagosResetTimestamp(nowMs);
  const targetEpisodeKey = buildDailyEpisodeAllowanceKey(params.animeSlug, params.episodeId);
  const playbackToken = mintPlaybackToken({
    sub: 'guest',
    episodeKey: targetEpisodeKey || '*',
    scope: 'guest',
    ttlSeconds: 600,
    nowMs,
  });

  return {
    allowed: true,
    accessType: 'FREE',
    reason: 'FREE_ACCESS',
    platformMode: params.platformSettings.platformMode,
    referralCampaignVersion: params.platformSettings.referralCampaignVersion,
    dayKey: todayKey,
    nextResetMs,
    episodesWatched: 0,
    dailyLimit: params.platformSettings.dailyFreeLimit,
    remainingCount: params.platformSettings.dailyFreeLimit,
    startedEpisodeKeys: [],
    referralUnlockedToday: false,
    isAdmin: false,
    isVerifiedStudent: false,
    isActivePremium: false,
    playbackToken,
  };
}
