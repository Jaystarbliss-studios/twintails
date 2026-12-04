import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { doc, getDoc, onSnapshot } from 'firebase/firestore';
import { auth, db, isPrimaryAdminEmail, normalizeEmail } from '../lib/firebase';
import {
  clearUserProfileCache,
  ensureUserProfile,
  subscribeMyPremiumApplications,
  subscribeMyReferralRedemptions,
  subscribeMyReferralUnlock,
  subscribePlatformSettings,
  updateUserProfileData,
} from '../lib/firestoreService';
import type {
  PlatformSettings,
  PremiumApplicationEntry,
  ReferralRedemptionEntry,
  ReferralUnlockEntry,
  StudentVerificationRequest,
  StudentVerificationStatus,
  UserProfile,
  VideoQuality,
} from '../types/anime';
import {
  buildReferralShareUrl,
  DEFAULT_PLATFORM_SETTINGS,
  getLagosViewingDayKey,
  isPremiumSubscriptionActive,
  isReferralUnlockValidForToday,
  isValidReferralCodeFormat,
  normalizeReferralCode,
} from '../utils/dailyAllowanceLogic';

export const PENDING_REFERRAL_STORAGE_KEY = 'twintails_pending_ref_code';

export type SignInGateReason =
  | 'video_5min'
  | 'manga_ch1'
  | 'novel_ch1'
  | 'offline_download';

export interface SignInGateState {
  open: boolean;
  reason: SignInGateReason;
  title?: string;
  message?: string;
  returnTo?: string;
}

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  loading: boolean;
  isAdmin: boolean;
  isVerifiedStudent: boolean;
  isActivePremium: boolean;
  platformSettings: PlatformSettings;
  referralCode: string;
  referralLink: string;
  referralUnlockedToday: boolean;
  referralSuccessCount: number;
  studentVerificationStatus: StudentVerificationStatus;
  studentVerificationRequest: StudentVerificationRequest | null;
  signInGate: SignInGateState;
  openSignInGate: (
    reason: SignInGateReason,
    options?: { title?: string; message?: string; returnTo?: string }
  ) => void;
  closeSignInGate: () => void;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  sendVerificationEmail: () => Promise<void>;
  logout: () => Promise<void>;
  triggerReferralRedemption: () => Promise<void>;
  updateAccountProfile: (updates: {
    displayName?: string;
    photoURL?: string;
    bio?: string;
    preferredQuality?: VideoQuality;
    autoPlayNext?: boolean;
  }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

const ROLE_CACHE_TTL_MS = 10 * 60 * 1000;

interface CachedRoleSnapshot {
  savedAt: number;
  hasAdminDoc: boolean;
  hasAdminEmailDoc: boolean;
  hasVerifiedStudentDoc: boolean;
  studentVerificationRequest: StudentVerificationRequest | null;
}

function getRoleCacheKey(uid: string): string {
  return `twintails_v2_roles_${uid}`;
}

function readRoleCache(uid: string): CachedRoleSnapshot | null {
  try {
    if (typeof sessionStorage === 'undefined') return null;
    const raw = sessionStorage.getItem(getRoleCacheKey(uid));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<CachedRoleSnapshot>;
    if (
      typeof parsed.savedAt === 'number' &&
      Date.now() - parsed.savedAt < ROLE_CACHE_TTL_MS
    ) {
      return {
        savedAt: parsed.savedAt,
        hasAdminDoc: Boolean(parsed.hasAdminDoc),
        hasAdminEmailDoc: Boolean(parsed.hasAdminEmailDoc),
        hasVerifiedStudentDoc: Boolean(parsed.hasVerifiedStudentDoc),
        studentVerificationRequest: parsed.studentVerificationRequest || null,
      };
    }
  } catch {
    // ignore storage errors
  }
  return null;
}

function writeRoleCache(uid: string, snapshot: Omit<CachedRoleSnapshot, 'savedAt'>): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    sessionStorage.setItem(
      getRoleCacheKey(uid),
      JSON.stringify({ savedAt: Date.now(), ...snapshot })
    );
  } catch {
    // ignore storage errors
  }
}

function clearRoleCache(uid?: string): void {
  try {
    if (typeof sessionStorage === 'undefined') return;
    if (uid) {
      sessionStorage.removeItem(getRoleCacheKey(uid));
    }
  } catch {
    // ignore
  }
}

function mapVerificationSnapshot(
  data: Record<string, unknown>,
  user: User
): StudentVerificationRequest {
  return {
    uid: String(data.uid || user.uid),
    email: String(data.email || user.email || ''),
    displayName: String(data.displayName || user.displayName || 'Member'),
    fullName: String(data.fullName || ''),
    studentIdOrCohort: String(data.studentIdOrCohort || ''),
    verificationNote: String(data.verificationNote || ''),
    status: (data.status as StudentVerificationRequest['status']) || 'pending',
    reviewedBy: typeof data.reviewedBy === 'string' ? data.reviewedBy : '',
    reviewNote: typeof data.reviewNote === 'string' ? data.reviewNote : '',
    submittedAt: Date.now(),
    updatedAt: Date.now(),
  };
}

export function formatFirebaseAuthError(err: unknown): { message: string; needsProviderEnable?: boolean } {
  const code =
    typeof err === 'object' && err !== null && 'code' in err ? String((err as { code: unknown }).code) : '';
  switch (code) {
    case 'auth/invalid-credential':
    case 'auth/wrong-password':
    case 'auth/user-not-found':
      return { message: 'Invalid email or password. Please check your credentials and try again.' };
    case 'auth/email-already-in-use':
      return { message: 'An account with this email already exists. Try signing in instead.' };
    case 'auth/weak-password':
      return { message: 'Password must be at least 6 characters long.' };
    case 'auth/too-many-requests':
      return { message: 'Too many attempts. Please wait a moment before trying again.' };
    case 'auth/popup-closed-by-user':
      return { message: 'Sign-in window was closed before completing authentication.' };
    case 'auth/operation-not-allowed':
      return {
        message:
          'Email/Password sign-in is not yet enabled in Firebase Console -> Authentication -> Sign-in method. Enable Email/Password there or sign in with Google.',
        needsProviderEnable: true,
      };
    case 'auth/unauthorized-domain':
      return {
        message:
          'This domain is not yet authorized for Firebase Authentication. Add this deployment domain in Firebase Console -> Authentication -> Settings -> Authorized domains.',
      };
    default:
      return {
        message: err instanceof Error ? err.message : 'Authentication failed. Please try again.',
      };
  }
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [hasAdminDoc, setHasAdminDoc] = useState(false);
  const [hasAdminEmailDoc, setHasAdminEmailDoc] = useState(false);
  const [hasVerifiedStudentDoc, setHasVerifiedStudentDoc] = useState(false);
  const [studentVerificationRequest, setStudentVerificationRequest] =
    useState<StudentVerificationRequest | null>(null);
  const [premiumApplications, setPremiumApplications] = useState<PremiumApplicationEntry[]>([]);
  const [platformSettings, setPlatformSettings] = useState<PlatformSettings>(
    DEFAULT_PLATFORM_SETTINGS
  );
  const [referralCode, setReferralCode] = useState('');
  const [todayReferralUnlock, setTodayReferralUnlock] = useState<ReferralUnlockEntry | null>(null);
  const [myReferrals, setMyReferrals] = useState<ReferralRedemptionEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [signInGate, setSignInGate] = useState<SignInGateState>({
    open: false,
    reason: 'video_5min',
  });

  // Live subscription to authoritative global platformSettings/global (immediate mode updates across all views)
  useEffect(() => {
    const unsub = subscribePlatformSettings(
      (nextSettings) => setPlatformSettings(nextSettings),
      () => {
        // Fallback to REST read if Firestore listener briefly disconnects
        fetch('/api/platform/mode', { cache: 'no-store' })
          .then((r) => (r.ok ? r.json() : null))
          .then((data) => {
            if (data && typeof data === 'object' && data.platformMode) {
              setPlatformSettings(data as PlatformSettings);
            }
          })
          .catch(() => {});
      }
    );
    return () => unsub();
  }, []);

  const ensureReferralCodeForUser = useCallback(async (user: User, existingCode?: string) => {
    const cleanExisting = normalizeReferralCode(existingCode || '');
    if (isValidReferralCodeFormat(cleanExisting)) {
      setReferralCode(cleanExisting);
      return cleanExisting;
    }
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/referral/ensure', {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
      });
      if (!res.ok) return '';
      const data = (await res.json()) as { referralCode?: string };
      const code = normalizeReferralCode(data.referralCode || '');
      if (isValidReferralCodeFormat(code)) {
        setReferralCode(code);
        setProfile((prev) => (prev ? { ...prev, referralCode: code } : prev));
        return code;
      }
    } catch {
      // ignore transient network errors
    }
    return '';
  }, []);

  const triggerReferralRedemptionForUser = useCallback(async (user: User) => {
    let fallbackCode = '';
    try {
      fallbackCode = normalizeReferralCode(
        sessionStorage.getItem(PENDING_REFERRAL_STORAGE_KEY) || ''
      );
    } catch {
      fallbackCode = '';
    }
    try {
      const idToken = await user.getIdToken();
      const res = await fetch('/api/referral/redeem', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          Authorization: `Bearer ${idToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(
          isValidReferralCodeFormat(fallbackCode) ? { referralCode: fallbackCode } : {}
        ),
      });
      try {
        sessionStorage.removeItem(PENDING_REFERRAL_STORAGE_KEY);
      } catch {
        // ignore
      }
      if (!res.ok) return;
      const data = (await res.json()) as {
        redeemed?: boolean;
        rewardGranted?: boolean;
        message?: string;
      };
      if (data.redeemed && data.rewardGranted) {
        window.dispatchEvent(
          new CustomEvent('twintails:toast', {
            detail: {
              type: 'success',
              message:
                data.message ||
                'Unlimited episodes unlocked for today via your referral invitation!',
            },
          })
        );
      }
    } catch {
      // ignore transient errors
    }
  }, []);

  const triggerReferralRedemption = useCallback(async () => {
    if (!auth.currentUser) return;
    await triggerReferralRedemptionForUser(auth.currentUser);
  }, [triggerReferralRedemptionForUser]);

  // Live subscriptions for user's Premium applications, active referral unlock for today & campaign version, and referral history
  useEffect(() => {
    if (!firebaseUser) {
      setPremiumApplications([]);
      setTodayReferralUnlock(null);
      setMyReferrals([]);
      setReferralCode('');
      return;
    }
    const todayKey = getLagosViewingDayKey(Date.now());
    const unsubPremium = subscribeMyPremiumApplications(
      firebaseUser.uid,
      (apps) => setPremiumApplications(apps),
      () => {}
    );
    const unsubUnlock = subscribeMyReferralUnlock(
      firebaseUser.uid,
      todayKey,
      platformSettings.referralCampaignVersion,
      (unlock) => setTodayReferralUnlock(unlock),
      () => setTodayReferralUnlock(null)
    );
    const unsubReferrals = subscribeMyReferralRedemptions(
      firebaseUser.uid,
      (list) => setMyReferrals(list),
      () => {}
    );
    return () => {
      unsubPremium();
      unsubUnlock();
      unsubReferrals();
    };
  }, [firebaseUser, platformSettings.referralCampaignVersion]);

  const openSignInGate = useCallback(
    (
      reason: SignInGateReason,
      options?: { title?: string; message?: string; returnTo?: string }
    ) => {
      const currentUrl =
        options?.returnTo ||
        (typeof window !== 'undefined'
          ? `${window.location.pathname || '/'}${window.location.search || ''}`
          : '/');
      setSignInGate({
        open: true,
        reason,
        title: options?.title,
        message: options?.message,
        returnTo: currentUrl,
      });
    },
    []
  );

  const closeSignInGate = useCallback(() => {
    setSignInGate((prev) => ({ ...prev, open: false }));
  }, []);

  useEffect(() => {
    let unsubPendingStudentRequest: (() => void) | null = null;
    let activeUser: User | null = null;
    let disposed = false;

    const cleanupPendingListener = () => {
      if (unsubPendingStudentRequest) {
        unsubPendingStudentRequest();
        unsubPendingStudentRequest = null;
      }
    };

    const attachPendingListenerIfNeeded = (
      user: User,
      request: StudentVerificationRequest | null,
      snapshotBase: {
        hasAdminDoc: boolean;
        hasAdminEmailDoc: boolean;
        hasVerifiedStudentDoc: boolean;
      }
    ) => {
      cleanupPendingListener();
      if (request?.status !== 'pending') return;
      unsubPendingStudentRequest = onSnapshot(
        doc(db, 'studentVerifications', user.uid),
        (snap) => {
          if (disposed) return;
          if (!snap.exists()) {
            setStudentVerificationRequest(null);
            writeRoleCache(user.uid, { ...snapshotBase, studentVerificationRequest: null });
            cleanupPendingListener();
            return;
          }
          const nextReq = mapVerificationSnapshot(snap.data(), user);
          setStudentVerificationRequest(nextReq);
          const nextVerified = snapshotBase.hasVerifiedStudentDoc || nextReq.status === 'approved';
          if (nextVerified !== snapshotBase.hasVerifiedStudentDoc) {
            setHasVerifiedStudentDoc(nextVerified);
          }
          writeRoleCache(user.uid, {
            ...snapshotBase,
            hasVerifiedStudentDoc: nextVerified,
            studentVerificationRequest: nextReq,
          });
          if (nextReq.status !== 'pending') {
            cleanupPendingListener();
          }
        },
        () => {
          // ignore transient offline error
        }
      );
    };

    const loadRoleStatuses = async (user: User, bypassCache = false) => {
      const cached = !bypassCache ? readRoleCache(user.uid) : null;
      if (cached) {
        setHasAdminDoc(cached.hasAdminDoc);
        setHasAdminEmailDoc(cached.hasAdminEmailDoc);
        setHasVerifiedStudentDoc(cached.hasVerifiedStudentDoc);
        setStudentVerificationRequest(cached.studentVerificationRequest);
        attachPendingListenerIfNeeded(user, cached.studentVerificationRequest, {
          hasAdminDoc: cached.hasAdminDoc,
          hasAdminEmailDoc: cached.hasAdminEmailDoc,
          hasVerifiedStudentDoc: cached.hasVerifiedStudentDoc,
        });
        return;
      }

      const emailKey = user.email && user.emailVerified ? normalizeEmail(user.email) : '';
      const [adminRes, studentBadgeRes, studentReqRes, adminEmailRes] = await Promise.allSettled([
        getDoc(doc(db, 'admins', user.uid)),
        getDoc(doc(db, 'verifiedStudents', user.uid)),
        getDoc(doc(db, 'studentVerifications', user.uid)),
        emailKey ? getDoc(doc(db, 'adminEmails', emailKey)) : Promise.resolve(null),
      ]);

      if (disposed) return;

      const nextAdminDoc =
        adminRes.status === 'fulfilled' && adminRes.value ? adminRes.value.exists() : false;
      const nextVerifiedDoc =
        studentBadgeRes.status === 'fulfilled' && studentBadgeRes.value
          ? studentBadgeRes.value.exists()
          : false;
      const nextAdminEmailDoc =
        adminEmailRes.status === 'fulfilled' && adminEmailRes.value
          ? adminEmailRes.value.exists()
          : false;
      const nextReq =
        studentReqRes.status === 'fulfilled' && studentReqRes.value && studentReqRes.value.exists()
          ? mapVerificationSnapshot(studentReqRes.value.data(), user)
          : null;

      setHasAdminDoc(nextAdminDoc);
      setHasVerifiedStudentDoc(nextVerifiedDoc);
      setHasAdminEmailDoc(nextAdminEmailDoc);
      setStudentVerificationRequest(nextReq);

      const snapshotBase = {
        hasAdminDoc: nextAdminDoc,
        hasAdminEmailDoc: nextAdminEmailDoc,
        hasVerifiedStudentDoc: nextVerifiedDoc,
      };
      writeRoleCache(user.uid, {
        ...snapshotBase,
        studentVerificationRequest: nextReq,
      });
      attachPendingListenerIfNeeded(user, nextReq, snapshotBase);
    };

    const onStudentVerificationUpdated = () => {
      if (!activeUser) return;
      clearRoleCache(activeUser.uid);
      void loadRoleStatuses(activeUser, true);
    };
    window.addEventListener('twintails:student-verification-updated', onStudentVerificationUpdated);

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      cleanupPendingListener();
      activeUser = user;
      setFirebaseUser(user);
      if (user) {
        setSignInGate((prev) => (prev.open ? { ...prev, open: false } : prev));
        void loadRoleStatuses(user);

        try {
          const loaded = await ensureUserProfile(user);
          if (!disposed) {
            setProfile(loaded);
            void ensureReferralCodeForUser(user, loaded.referralCode);
          }
        } catch {
          if (!disposed) {
            setProfile({
              uid: user.uid,
              displayName: user.displayName || user.email?.split('@')[0] || 'Member',
              email: user.email || '',
              photoURL: user.photoURL || '',
              bio: '',
              preferredQuality: '1080p',
              autoPlayNext: true,
              createdAt: Date.now(),
              updatedAt: Date.now(),
            });
            void ensureReferralCodeForUser(user);
          }
        }
      } else {
        setProfile(null);
        setHasAdminDoc(false);
        setHasAdminEmailDoc(false);
        setHasVerifiedStudentDoc(false);
        setStudentVerificationRequest(null);
        setPremiumApplications([]);
        setTodayReferralUnlock(null);
        setMyReferrals([]);
        setReferralCode('');
      }
      if (!disposed) setLoading(false);
    });

    return () => {
      disposed = true;
      window.removeEventListener('twintails:student-verification-updated', onStudentVerificationUpdated);
      cleanupPendingListener();
      unsubscribe();
    };
  }, [ensureReferralCodeForUser]);

  const loginWithEmail = useCallback(
    async (email: string, password: string) => {
      const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
      const loaded = await ensureUserProfile(cred.user);
      setProfile(loaded);
      void ensureReferralCodeForUser(cred.user, loaded.referralCode);
    },
    [ensureReferralCodeForUser]
  );

  const registerWithEmail = useCallback(
    async (email: string, password: string, displayName: string) => {
      const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
      await updateProfile(cred.user, { displayName: displayName.trim() });
      const loaded = await ensureUserProfile(cred.user, displayName.trim());
      setProfile(loaded);
      void ensureReferralCodeForUser(cred.user, loaded.referralCode);
    },
    [ensureReferralCodeForUser]
  );

  const loginWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const cred = await signInWithPopup(auth, provider);
    const loaded = await ensureUserProfile(cred.user);
    setProfile(loaded);
    await ensureReferralCodeForUser(cred.user, loaded.referralCode);
    await triggerReferralRedemptionForUser(cred.user);
  }, [ensureReferralCodeForUser, triggerReferralRedemptionForUser]);

  const resetPassword = useCallback(async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const sendVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) throw new Error('You must be signed in first.');
    await sendEmailVerification(auth.currentUser);
  }, []);

  const logout = useCallback(async () => {
    const uid = auth.currentUser?.uid;
    clearRoleCache(uid);
    clearUserProfileCache(uid);
    await signOut(auth);
    setProfile(null);
    setHasAdminDoc(false);
    setHasAdminEmailDoc(false);
    setHasVerifiedStudentDoc(false);
    setStudentVerificationRequest(null);
    setPremiumApplications([]);
    setTodayReferralUnlock(null);
    setMyReferrals([]);
    setReferralCode('');
  }, []);

  const updateAccountProfile = useCallback(
    async (updates: {
      displayName?: string;
      photoURL?: string;
      bio?: string;
      preferredQuality?: VideoQuality;
      autoPlayNext?: boolean;
    }) => {
      if (!firebaseUser) throw new Error('You must be signed in to update your profile.');

      if (updates.displayName || updates.photoURL !== undefined) {
        await updateProfile(firebaseUser, {
          displayName: updates.displayName ?? firebaseUser.displayName ?? undefined,
          // Firebase Auth photoURL has a shorter limit than Firestore for data URLs; only set HTTP URLs on Auth
          photoURL:
            updates.photoURL && !updates.photoURL.startsWith('data:')
              ? updates.photoURL
              : firebaseUser.photoURL ?? undefined,
        });
      }

      await updateUserProfileData(firebaseUser.uid, updates);
      setProfile((prev) =>
        prev
          ? {
              ...prev,
              ...updates,
              updatedAt: Date.now(),
            }
          : prev
      );
    },
    [firebaseUser]
  );

  const isAdmin = Boolean(
    firebaseUser &&
      ((isPrimaryAdminEmail(firebaseUser.email) && firebaseUser.emailVerified) ||
        hasAdminDoc ||
        (firebaseUser.emailVerified && hasAdminEmailDoc))
  );

  const isVerifiedStudent = Boolean(
    firebaseUser &&
      (hasVerifiedStudentDoc || studentVerificationRequest?.status === 'approved')
  );

  const isActivePremium = useMemo(
    () => Boolean(firebaseUser && isPremiumSubscriptionActive(premiumApplications)),
    [firebaseUser, premiumApplications]
  );

  const referralUnlockedToday = useMemo(() => {
    if (!firebaseUser || !todayReferralUnlock) return false;
    return isReferralUnlockValidForToday({
      platformMode: platformSettings.platformMode,
      referralCampaignVersion: platformSettings.referralCampaignVersion,
      todayKey: getLagosViewingDayKey(Date.now()),
      referralUnlockedDate: todayReferralUnlock.dayKey,
      referralUnlockModeVersion: todayReferralUnlock.campaignVersion,
    });
  }, [firebaseUser, todayReferralUnlock, platformSettings.platformMode, platformSettings.referralCampaignVersion]);

  const effectiveReferralCode = referralCode || profile?.referralCode || '';
  const referralLink = useMemo(() => {
    if (typeof window === 'undefined' || !effectiveReferralCode) return '';
    return buildReferralShareUrl(window.location.origin, effectiveReferralCode);
  }, [effectiveReferralCode]);

  const referralSuccessCount = myReferrals.length;

  const studentVerificationStatus: StudentVerificationStatus = isVerifiedStudent
    ? 'approved'
    : studentVerificationRequest?.status || 'none';

  const value = useMemo<AuthContextValue>(
    () => ({
      firebaseUser,
      profile,
      loading,
      isAdmin,
      isVerifiedStudent,
      isActivePremium,
      platformSettings,
      referralCode: effectiveReferralCode,
      referralLink,
      referralUnlockedToday,
      referralSuccessCount,
      studentVerificationStatus,
      studentVerificationRequest,
      signInGate,
      openSignInGate,
      closeSignInGate,
      loginWithEmail,
      registerWithEmail,
      loginWithGoogle,
      resetPassword,
      sendVerificationEmail,
      logout,
      triggerReferralRedemption,
      updateAccountProfile,
    }),
    [
      firebaseUser,
      profile,
      loading,
      isAdmin,
      isVerifiedStudent,
      isActivePremium,
      platformSettings,
      effectiveReferralCode,
      referralLink,
      referralUnlockedToday,
      referralSuccessCount,
      studentVerificationStatus,
      studentVerificationRequest,
      signInGate,
      openSignInGate,
      closeSignInGate,
      loginWithEmail,
      registerWithEmail,
      loginWithGoogle,
      resetPassword,
      sendVerificationEmail,
      logout,
      triggerReferralRedemption,
      updateAccountProfile,
    ]
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
