import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PlatformSettings } from '../types/anime';
import {
  buildDailyEpisodeAllowanceKey,
  buildReferralShareUrl,
  buildWhatsAppReferralShareUrl,
  DAILY_FREE_EPISODE_LIMIT,
  DEFAULT_PLATFORM_SETTINGS,
  evaluatePlatformWatchAccess,
  getLagosViewingDayKey,
  getNextLagosResetTimestamp,
  isPremiumSubscriptionActive,
  isReferralUnlockValidForToday,
  isValidReferralCodeFormat,
  normalizeReferralCode,
} from './dailyAllowanceLogic';
import { mintPlaybackToken, verifyPlaybackToken } from './playbackTokenServer';
import {
  buildClearReferralCookieHeader,
  buildReferralCookieHeader,
  isEligibleNewGoogleAccount,
  isSameOriginMutation,
  parseCookieHeader,
  resolveRequestOriginFromHeaders,
  withUidLock,
} from './platformAccessServer';
import type { VerifiedFirebaseUser } from './firebaseServerRest';

const GROWTH_SETTINGS: PlatformSettings = {
  ...DEFAULT_PLATFORM_SETTINGS,
  platformMode: 'REFERRAL_MODE',
  referralRewardsEnabled: true,
  referralCampaignVersion: 1,
  dailyFreeLimit: 10,
};

const PREMIUM_SETTINGS: PlatformSettings = {
  ...DEFAULT_PLATFORM_SETTINGS,
  platformMode: 'PREMIUM_MODE',
  referralRewardsEnabled: false,
  referralCampaignVersion: 2,
  dailyFreeLimit: 10,
};

const NEXT_RESET_MS = getNextLagosResetTimestamp(Date.UTC(2026, 11, 4, 12, 0, 0));

function makeEpisodes(count: number, slug = 'jujutsu-kaisen'): string[] {
  return Array.from({ length: count }, (_, idx) =>
    buildDailyEpisodeAllowanceKey(slug, `ep-${idx + 1}`)
  );
}

function makeVerifiedUser(overrides: Partial<VerifiedFirebaseUser>): VerifiedFirebaseUser {
  return {
    uid: 'user-default',
    email: 'user@gmail.com',
    displayName: 'Test User',
    photoUrl: '',
    emailVerified: true,
    providers: ['google.com'],
    isGoogleProvider: true,
    createdAtMs: Date.now(),
    lastLoginAtMs: Date.now(),
    idToken: 'test-token',
    ...overrides,
  };
}

describe('Growth / Referral Mode (REFERRAL_MODE) access control', () => {
  const todayKey = '2026-12-04';

  it('allows episodes 1 through 10 and blocks the 11th distinct episode with REFERRAL_REQUIRED', () => {
    let started: string[] = [];

    for (let i = 1; i <= DAILY_FREE_EPISODE_LIMIT; i += 1) {
      const target = buildDailyEpisodeAllowanceKey('naruto', `ep-${i}`);
      const res = evaluatePlatformWatchAccess({
        platformSettings: GROWTH_SETTINGS,
        todayKey,
        nextResetMs: NEXT_RESET_MS,
        startedEpisodeKeysToday: started,
        targetEpisodeKey: target,
        isAdmin: false,
        isVerifiedStudent: false,
        isActivePremium: false,
      });
      assert.equal(res.decision.allowed, true);
      assert.equal(res.decision.reason, 'FREE_ACCESS');
      assert.equal(res.newlyConsumed, true);
      assert.equal(res.decision.remainingCount, DAILY_FREE_EPISODE_LIMIT - i);
      started = res.updatedStartedEpisodeKeys;
    }

    // Replaying an already-counted episode at 10/10 MUST remain allowed without double-counting
    const replay = evaluatePlatformWatchAccess({
      platformSettings: GROWTH_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: started,
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('naruto', 'ep-3'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
    });
    assert.equal(replay.decision.allowed, true);
    assert.equal(replay.decision.reason, 'PREVIOUSLY_COUNTED_EPISODE');
    assert.equal(replay.newlyConsumed, false);
    assert.equal(replay.decision.episodesWatched, 10);
    assert.equal(replay.decision.remainingCount, 0);

    // 11th unique episode MUST be blocked with REFERRAL_REQUIRED
    const blocked = evaluatePlatformWatchAccess({
      platformSettings: GROWTH_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: started,
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('naruto', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
    });
    assert.equal(blocked.decision.allowed, false);
    assert.equal(blocked.decision.reason, 'REFERRAL_REQUIRED');
    assert.equal(blocked.decision.episodesWatched, 10);
    assert.equal(blocked.decision.remainingCount, 0);
  });

  it('unlocks unlimited episodes for both referrer and invitee on the same calendar day', () => {
    const userAEp11 = evaluatePlatformWatchAccess({
      platformSettings: GROWTH_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: todayKey,
      referralUnlockModeVersion: GROWTH_SETTINGS.referralCampaignVersion,
    });
    assert.equal(userAEp11.decision.allowed, true);
    assert.equal(userAEp11.decision.reason, 'REFERRAL_ACCESS');
    assert.equal(userAEp11.decision.accessType, 'UNLIMITED');

    const userBEp15 = evaluatePlatformWatchAccess({
      platformSettings: GROWTH_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(14),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-15'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: todayKey,
      referralUnlockModeVersion: GROWTH_SETTINGS.referralCampaignVersion,
    });
    assert.equal(userBEp15.decision.allowed, true);
    assert.equal(userBEp15.decision.reason, 'REFERRAL_ACCESS');
    assert.equal(userBEp15.decision.accessType, 'UNLIMITED');
  });

  it('expires referral unlock automatically after midnight Africa/Lagos rollover', () => {
    const dayBefore = getLagosViewingDayKey(Date.UTC(2026, 11, 3, 22, 59, 0)); // 2026-12-03 23:59 WAT
    const dayAfter = getLagosViewingDayKey(Date.UTC(2026, 11, 3, 23, 0, 1)); // 2026-12-04 00:00:01 WAT
    assert.equal(dayBefore, '2026-12-03');
    assert.equal(dayAfter, '2026-12-04');

    assert.equal(
      isReferralUnlockValidForToday({
        platformMode: GROWTH_SETTINGS.platformMode,
        referralCampaignVersion: GROWTH_SETTINGS.referralCampaignVersion,
        todayKey: dayAfter,
        referralUnlockedDate: dayBefore,
        referralUnlockModeVersion: GROWTH_SETTINGS.referralCampaignVersion,
      }),
      false
    );

    const nextDayEp11 = evaluatePlatformWatchAccess({
      platformSettings: GROWTH_SETTINGS,
      todayKey: dayAfter,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: dayBefore,
      referralUnlockModeVersion: GROWTH_SETTINGS.referralCampaignVersion,
    });
    assert.equal(nextDayEp11.decision.allowed, false);
    assert.equal(nextDayEp11.decision.reason, 'REFERRAL_REQUIRED');
  });

  it('enforces new Google-authenticated account eligibility for referral redemption', () => {
    const nowMs = Date.UTC(2026, 11, 4, 12, 0, 0);

    // Brand-new Google user (created 2 minutes ago) -> eligible
    const freshGoogle = isEligibleNewGoogleAccount({
      verifiedUser: makeVerifiedUser({
        uid: 'new-user',
        email: 'fresh@gmail.com',
        isGoogleProvider: true,
        emailVerified: true,
        createdAtMs: nowMs - 2 * 60 * 1000,
        lastLoginAtMs: nowMs - 1 * 60 * 1000,
      }),
      userProfileData: null,
      hasExistingDailyAllowanceToday: false,
      nowMs,
    });
    assert.equal(freshGoogle.eligible, true);

    // Non-Google account -> rejected
    const passwordUser = isEligibleNewGoogleAccount({
      verifiedUser: makeVerifiedUser({
        uid: 'pw-user',
        email: 'pw@example.com',
        providers: ['password'],
        isGoogleProvider: false,
        emailVerified: true,
        createdAtMs: nowMs - 60 * 1000,
        lastLoginAtMs: nowMs,
      }),
      userProfileData: null,
      hasExistingDailyAllowanceToday: false,
      nowMs,
    });
    assert.equal(passwordUser.eligible, false);
    assert.equal(passwordUser.reason, 'GOOGLE_AUTH_REQUIRED');

    // Existing Google account created 3 days ago -> rejected
    const existingGoogle = isEligibleNewGoogleAccount({
      verifiedUser: makeVerifiedUser({
        uid: 'old-user',
        email: 'old@gmail.com',
        isGoogleProvider: true,
        emailVerified: true,
        createdAtMs: nowMs - 3 * 24 * 60 * 60 * 1000,
        lastLoginAtMs: nowMs,
      }),
      userProfileData: null,
      hasExistingDailyAllowanceToday: false,
      nowMs,
    });
    assert.equal(existingGoogle.eligible, false);
    assert.equal(existingGoogle.reason, 'EXISTING_ACCOUNT');

    // Account that already has a referrer -> rejected
    const alreadyReferred = isEligibleNewGoogleAccount({
      verifiedUser: makeVerifiedUser({
        uid: 'reused-user',
        email: 'reused@gmail.com',
        isGoogleProvider: true,
        emailVerified: true,
        createdAtMs: nowMs - 60 * 1000,
        lastLoginAtMs: nowMs,
      }),
      userProfileData: { referredBy: 'other-referrer' },
      hasExistingDailyAllowanceToday: false,
      nowMs,
    });
    assert.equal(alreadyReferred.eligible, false);
    assert.equal(alreadyReferred.reason, 'EXISTING_ACCOUNT');

    // Account that already consumed watch allowance today -> rejected
    const alreadyWatched = isEligibleNewGoogleAccount({
      verifiedUser: makeVerifiedUser({
        uid: 'watched-user',
        email: 'watched@gmail.com',
        isGoogleProvider: true,
        emailVerified: true,
        createdAtMs: nowMs - 2 * 60 * 1000,
        lastLoginAtMs: nowMs,
      }),
      userProfileData: null,
      hasExistingDailyAllowanceToday: true,
      nowMs,
    });
    assert.equal(alreadyWatched.eligible, false);
    assert.equal(alreadyWatched.reason, 'EXISTING_ACCOUNT');
  });
});

describe('Premium / Monetization Mode (PREMIUM_MODE) access control', () => {
  const todayKey = '2026-12-04';

  it('allows episodes 1-10 and blocks episode 11 with PREMIUM_REQUIRED even if a referral unlock exists', () => {
    // Referral unlock MUST NOT grant access in PREMIUM_MODE
    assert.equal(
      isReferralUnlockValidForToday({
        platformMode: PREMIUM_SETTINGS.platformMode,
        referralCampaignVersion: PREMIUM_SETTINGS.referralCampaignVersion,
        todayKey,
        referralUnlockedDate: todayKey,
        referralUnlockModeVersion: PREMIUM_SETTINGS.referralCampaignVersion,
      }),
      false
    );

    const ep10 = evaluatePlatformWatchAccess({
      platformSettings: PREMIUM_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(9),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-10'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: todayKey,
      referralUnlockModeVersion: PREMIUM_SETTINGS.referralCampaignVersion,
    });
    assert.equal(ep10.decision.allowed, true);
    assert.equal(ep10.decision.reason, 'FREE_ACCESS');
    assert.equal(ep10.decision.remainingCount, 0);

    const ep11 = evaluatePlatformWatchAccess({
      platformSettings: PREMIUM_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: todayKey,
      referralUnlockModeVersion: PREMIUM_SETTINGS.referralCampaignVersion,
    });
    assert.equal(ep11.decision.allowed, false);
    assert.equal(ep11.decision.reason, 'PREMIUM_REQUIRED');
  });

  it('grants unlimited episodes to Active Premium, Approved Student, and Admin, and blocks expired Premium', () => {
    const now = Date.now();
    assert.equal(
      isPremiumSubscriptionActive([{ paymentStatus: 'active', expiresAt: now + 86_400_000 }], now),
      true
    );
    assert.equal(
      isPremiumSubscriptionActive([{ paymentStatus: 'active', expiresAt: now - 1000 }], now),
      false
    );
    assert.equal(
      isPremiumSubscriptionActive([{ paymentStatus: 'cancelled', expiresAt: now + 86_400_000 }], now),
      false
    );
    assert.equal(
      isPremiumSubscriptionActive([{ paymentStatus: 'application_submitted' }], now),
      false
    );

    const activePremiumRes = evaluatePlatformWatchAccess({
      platformSettings: PREMIUM_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: true,
    });
    assert.equal(activePremiumRes.decision.allowed, true);
    assert.equal(activePremiumRes.decision.reason, 'PREMIUM_ACCESS');

    const expiredPremiumRes = evaluatePlatformWatchAccess({
      platformSettings: PREMIUM_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
    });
    assert.equal(expiredPremiumRes.decision.allowed, false);
    assert.equal(expiredPremiumRes.decision.reason, 'PREMIUM_REQUIRED');

    const studentRes = evaluatePlatformWatchAccess({
      platformSettings: PREMIUM_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: true,
      isActivePremium: false,
    });
    assert.equal(studentRes.decision.allowed, true);
    assert.equal(studentRes.decision.reason, 'STUDENT_ACCESS');

    const adminRes = evaluatePlatformWatchAccess({
      platformSettings: PREMIUM_SETTINGS,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: true,
      isVerifiedStudent: false,
      isActivePremium: false,
    });
    assert.equal(adminRes.decision.allowed, true);
    assert.equal(adminRes.decision.reason, 'ADMIN_ACCESS');
  });
});

describe('Cross-mode campaign invalidation & stability', () => {
  const todayKey = '2026-12-04';

  it('invalidates pre-switch referral unlocks globally when switching Growth -> Premium -> Growth', () => {
    // Valid under campaign v1 in REFERRAL_MODE
    assert.equal(
      isReferralUnlockValidForToday({
        platformMode: GROWTH_SETTINGS.platformMode,
        referralCampaignVersion: 1,
        todayKey,
        referralUnlockedDate: todayKey,
        referralUnlockModeVersion: 1,
      }),
      true
    );

    // Step 1: Switch to PREMIUM_MODE (v2) -> immediately invalid
    assert.equal(
      isReferralUnlockValidForToday({
        platformMode: PREMIUM_SETTINGS.platformMode,
        referralCampaignVersion: 2,
        todayKey,
        referralUnlockedDate: todayKey,
        referralUnlockModeVersion: 1,
      }),
      false
    );

    // Step 2: Switch back to REFERRAL_MODE (v3) -> old v1 unlock remains permanently invalid!
    const growthV3: PlatformSettings = {
      ...GROWTH_SETTINGS,
      referralCampaignVersion: 3,
    };
    assert.equal(
      isReferralUnlockValidForToday({
        platformMode: growthV3.platformMode,
        referralCampaignVersion: 3,
        todayKey,
        referralUnlockedDate: todayKey,
        referralUnlockModeVersion: 1,
      }),
      false
    );

    const blockedAfterReopen = evaluatePlatformWatchAccess({
      platformSettings: growthV3,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: todayKey,
      referralUnlockModeVersion: 1,
    });
    assert.equal(blockedAfterReopen.decision.allowed, false);
    assert.equal(blockedAfterReopen.decision.reason, 'REFERRAL_REQUIRED');

    // Step 3: Fresh referral under campaign v3 unlocks immediately again
    const unlockedUnderV3 = evaluatePlatformWatchAccess({
      platformSettings: growthV3,
      todayKey,
      nextResetMs: NEXT_RESET_MS,
      startedEpisodeKeysToday: makeEpisodes(10),
      targetEpisodeKey: buildDailyEpisodeAllowanceKey('jujutsu-kaisen', 'ep-11'),
      isAdmin: false,
      isVerifiedStudent: false,
      isActivePremium: false,
      referralUnlockedDate: todayKey,
      referralUnlockModeVersion: 3,
    });
    assert.equal(unlockedUnderV3.decision.allowed, true);
    assert.equal(unlockedUnderV3.decision.reason, 'REFERRAL_ACCESS');
  });
});

describe('Security, signed playback tokens, cookies & concurrency', () => {
  it('mints and verifies HMAC-SHA256 playback tokens and rejects tampering, expiry, scope & episode mismatch', () => {
    const nowMs = Date.UTC(2026, 11, 4, 15, 0, 0);
    const epKey = buildDailyEpisodeAllowanceKey('frieren', 'ep-5');

    const userToken = mintPlaybackToken({
      sub: 'uid-123',
      episodeKey: epKey,
      scope: 'user',
      ttlSeconds: 300,
      nowMs,
    });

    // Valid verification
    const ok = verifyPlaybackToken(userToken, {
      expectedEpisodeKey: epKey,
      requireUserScope: true,
      nowMs: nowMs + 60_000,
    });
    assert.equal(ok.ok, true);
    assert.equal(ok.payload?.sub, 'uid-123');

    // Tampered token rejected
    const tampered = `${userToken.slice(0, -4)}AAAA`;
    assert.equal(verifyPlaybackToken(tampered, { nowMs }).ok, false);

    // Expired token rejected
    assert.equal(verifyPlaybackToken(userToken, { nowMs: nowMs + 301_000 }).ok, false);

    // Episode mismatch rejected
    assert.equal(
      verifyPlaybackToken(userToken, {
        expectedEpisodeKey: buildDailyEpisodeAllowanceKey('frieren', 'ep-11'),
        nowMs,
      }).ok,
      false
    );

    // Guest token rejected when requireUserScope is true (e.g. episode download)
    const guestToken = mintPlaybackToken({
      sub: 'guest',
      episodeKey: epKey,
      scope: 'guest',
      ttlSeconds: 300,
      nowMs,
    });
    assert.equal(verifyPlaybackToken(guestToken, { nowMs }).ok, true);
    assert.equal(
      verifyPlaybackToken(guestToken, { requireUserScope: true, nowMs }).ok,
      false
    );
  });

  it('builds dynamic referral links, WhatsApp URLs, HttpOnly cookies, and enforces same-origin checks', () => {
    assert.equal(isValidReferralCodeFormat(normalizeReferralCode('ab12cd34')), true);
    assert.equal(isValidReferralCodeFormat('BAD!'), false);

    const origin = resolveRequestOriginFromHeaders({
      'x-forwarded-proto': 'https',
      'x-forwarded-host': 'twintails.example.com',
    });
    assert.equal(origin, 'https://twintails.example.com');

    const link = buildReferralShareUrl(origin, 'ab12cd34');
    assert.equal(link, 'https://twintails.example.com/?ref=AB12CD34');

    const wa = buildWhatsAppReferralShareUrl(link);
    assert.ok(wa.startsWith('https://wa.me/?text='));
    assert.ok(wa.includes(encodeURIComponent(link)));

    const setCookie = buildReferralCookieHeader('AB12CD34', true);
    assert.ok(setCookie.includes('HttpOnly'));
    assert.ok(setCookie.includes('Secure'));
    assert.ok(setCookie.includes('SameSite=None'));
    assert.equal(parseCookieHeader('foo=bar; tt_ref=AB12CD34').tt_ref, 'AB12CD34');

    const clearCookie = buildClearReferralCookieHeader(false);
    assert.ok(clearCookie.includes('Max-Age=0'));

    assert.equal(
      isSameOriginMutation({
        origin: 'https://twintails.example.com',
        host: 'twintails.example.com',
      }),
      true
    );
    assert.equal(
      isSameOriginMutation({
        origin: 'https://evil-site.example.com',
        host: 'twintails.example.com',
      }),
      false
    );
  });

  it('serializes concurrent watch allowance requests via withUidLock to prevent 11th episode race bypass', async () => {
    const todayKey = '2026-12-04';
    // Simulate a user already at 9/10 episodes sending 3 simultaneous requests for ep-10, ep-11, ep-12
    let persistedEpisodes = makeEpisodes(9, 'one-piece');

    const attemptWatch = (epId: string) =>
      withUidLock('race-user-1', async () => {
        const snapshot = [...persistedEpisodes];
        await new Promise((r) => setTimeout(r, 10));
        const evaluation = evaluatePlatformWatchAccess({
          platformSettings: GROWTH_SETTINGS,
          todayKey,
          nextResetMs: NEXT_RESET_MS,
          startedEpisodeKeysToday: snapshot,
          targetEpisodeKey: buildDailyEpisodeAllowanceKey('one-piece', epId),
          isAdmin: false,
          isVerifiedStudent: false,
          isActivePremium: false,
        });
        if (evaluation.decision.allowed && evaluation.newlyConsumed) {
          persistedEpisodes = evaluation.updatedStartedEpisodeKeys;
        }
        return evaluation;
      });

    const results = await Promise.all([
      attemptWatch('ep-10'),
      attemptWatch('ep-11'),
      attemptWatch('ep-12'),
    ]);

    const allowedCount = results.filter((r) => r.decision.allowed).length;
    const blockedCount = results.filter(
      (r) => !r.decision.allowed && r.decision.reason === 'REFERRAL_REQUIRED'
    ).length;
    assert.equal(allowedCount, 1);
    assert.equal(blockedCount, 2);
    assert.equal(persistedEpisodes.length, 10);
  });
});
