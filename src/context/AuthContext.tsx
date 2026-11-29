import React, { createContext, useCallback, useContext, useEffect, useState } from 'react';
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
import { doc, onSnapshot } from 'firebase/firestore';
import { auth, db, isPrimaryAdminEmail, normalizeEmail } from '../lib/firebase';
import { ensureUserProfile, updateUserProfileData } from '../lib/firestoreService';
import type { UserProfile, VideoQuality } from '../types/anime';

interface AuthContextValue {
  firebaseUser: User | null;
  profile: UserProfile | null;
  loading: boolean;
  isAdmin: boolean;
  loginWithEmail: (email: string, password: string) => Promise<void>;
  registerWithEmail: (email: string, password: string, displayName: string) => Promise<void>;
  loginWithGoogle: () => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  sendVerificationEmail: () => Promise<void>;
  logout: () => Promise<void>;
  updateAccountProfile: (updates: {
    displayName?: string;
    photoURL?: string;
    bio?: string;
    preferredQuality?: VideoQuality;
    autoPlayNext?: boolean;
  }) => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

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
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    let unsubAdminDoc: (() => void) | null = null;
    let unsubAdminEmailDoc: (() => void) | null = null;

    const cleanupAdminListeners = () => {
      if (unsubAdminDoc) {
        unsubAdminDoc();
        unsubAdminDoc = null;
      }
      if (unsubAdminEmailDoc) {
        unsubAdminEmailDoc();
        unsubAdminEmailDoc = null;
      }
    };

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      cleanupAdminListeners();
      setFirebaseUser(user);
      if (user) {
        unsubAdminDoc = onSnapshot(
          doc(db, 'admins', user.uid),
          (snap) => setHasAdminDoc(snap.exists()),
          () => setHasAdminDoc(false)
        );

        if (user.email && user.emailVerified) {
          const emailKey = normalizeEmail(user.email);
          unsubAdminEmailDoc = onSnapshot(
            doc(db, 'adminEmails', emailKey),
            (snap) => setHasAdminEmailDoc(snap.exists()),
            () => setHasAdminEmailDoc(false)
          );
        } else {
          setHasAdminEmailDoc(false);
        }

        try {
          const loaded = await ensureUserProfile(user);
          setProfile(loaded);
        } catch (err) {
          console.error('Failed to load user profile:', err);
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
        }
      } else {
        setProfile(null);
        setHasAdminDoc(false);
        setHasAdminEmailDoc(false);
      }
      setLoading(false);
    });

    return () => {
      cleanupAdminListeners();
      unsubscribe();
    };
  }, []);

  const loginWithEmail = useCallback(async (email: string, password: string) => {
    const cred = await signInWithEmailAndPassword(auth, email.trim(), password);
    const loaded = await ensureUserProfile(cred.user);
    setProfile(loaded);
  }, []);

  const registerWithEmail = useCallback(async (email: string, password: string, displayName: string) => {
    const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
    await updateProfile(cred.user, { displayName: displayName.trim() });
    const loaded = await ensureUserProfile(cred.user, displayName.trim());
    setProfile(loaded);
  }, []);

  const loginWithGoogle = useCallback(async () => {
    const provider = new GoogleAuthProvider();
    const cred = await signInWithPopup(auth, provider);
    const loaded = await ensureUserProfile(cred.user);
    setProfile(loaded);
  }, []);

  const resetPassword = useCallback(async (email: string) => {
    await sendPasswordResetEmail(auth, email.trim());
  }, []);

  const sendVerificationEmail = useCallback(async () => {
    if (!auth.currentUser) throw new Error('You must be signed in first.');
    await sendEmailVerification(auth.currentUser);
  }, []);

  const logout = useCallback(async () => {
    await signOut(auth);
    setProfile(null);
    setHasAdminDoc(false);
    setHasAdminEmailDoc(false);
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

  return (
    <AuthContext.Provider
      value={{
        firebaseUser,
        profile,
        loading,
        isAdmin,
        loginWithEmail,
        registerWithEmail,
        loginWithGoogle,
        resetPassword,
        sendVerificationEmail,
        logout,
        updateAccountProfile,
      }}
    >
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider');
  return ctx;
}
