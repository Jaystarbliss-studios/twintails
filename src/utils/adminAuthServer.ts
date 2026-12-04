import {
  checkUserIsAdminRest,
  loadFirebaseRuntimeConfig,
  verifyFirebaseIdToken,
  type VerifiedFirebaseUser,
} from './firebaseServerRest.ts';

export function loadFirebaseWebApiKey(): string {
  return loadFirebaseRuntimeConfig().apiKey;
}

export async function verifyAdminBearerToken(
  authHeader: string | null | undefined
): Promise<{ ok: boolean; email?: string; user?: VerifiedFirebaseUser; error?: string }> {
  const auth = await verifyFirebaseIdToken(authHeader);
  if (!auth.ok || !auth.user) {
    return { ok: false, error: auth.error || 'Admin authentication required.' };
  }
  if (!auth.user.emailVerified) {
    return { ok: false, error: 'Verified admin account required.' };
  }
  const isAdmin = await checkUserIsAdminRest(auth.user);
  if (!isAdmin) {
    return { ok: false, error: 'Admin privileges required.' };
  }
  return { ok: true, email: auth.user.email, user: auth.user };
}

