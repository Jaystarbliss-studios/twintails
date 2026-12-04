import fs from 'fs';
import path from 'path';

export const PRIMARY_ADMIN_EMAIL = 'johnrufai242@gmail.com';

export interface FirebaseRuntimeConfig {
  projectId: string;
  apiKey: string;
  firestoreDatabaseId: string;
}

let cachedConfig: FirebaseRuntimeConfig | null = null;

export function loadFirebaseRuntimeConfig(): FirebaseRuntimeConfig {
  if (cachedConfig) return cachedConfig;

  let fileCfg: Partial<FirebaseRuntimeConfig> = {};
  try {
    const cfgPath = path.resolve(process.cwd(), 'firebase-applet-config.json');
    if (fs.existsSync(cfgPath)) {
      fileCfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<FirebaseRuntimeConfig>;
    }
  } catch {
    // ignore file read errors
  }

  cachedConfig = {
    projectId: (process.env.VITE_FIREBASE_PROJECT_ID || fileCfg.projectId || '').trim(),
    apiKey: (process.env.VITE_FIREBASE_API_KEY || fileCfg.apiKey || '').trim(),
    firestoreDatabaseId: (
      process.env.VITE_FIREBASE_FIRESTORE_DATABASE_ID ||
      fileCfg.firestoreDatabaseId ||
      '(default)'
    ).trim(),
  };
  return cachedConfig;
}

export interface VerifiedFirebaseUser {
  uid: string;
  email: string;
  emailVerified: boolean;
  displayName: string;
  photoUrl: string;
  createdAtMs: number;
  lastLoginAtMs: number;
  providers: string[];
  isGoogleProvider: boolean;
  idToken: string;
}

export async function verifyFirebaseIdToken(
  authHeaderOrToken: string | null | undefined
): Promise<{ ok: boolean; user?: VerifiedFirebaseUser; error?: string }> {
  const raw = String(authHeaderOrToken || '').trim();
  if (!raw) {
    return { ok: false, error: 'Authentication required.' };
  }
  const bearerMatch = raw.match(/^Bearer\s+(.+)$/i);
  const idToken = (bearerMatch ? bearerMatch[1] : raw).trim();
  if (!idToken) {
    return { ok: false, error: 'Authentication token missing.' };
  }

  const { apiKey } = loadFirebaseRuntimeConfig();
  if (!apiKey) {
    return { ok: false, error: 'Firebase authentication service is not configured.' };
  }

  try {
    const res = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(6000),
      }
    );

    if (!res.ok) {
      return { ok: false, error: 'Invalid or expired authentication session.' };
    }

    const data = (await res.json()) as {
      users?: Array<{
        localId?: string;
        email?: string;
        emailVerified?: boolean;
        displayName?: string;
        photoUrl?: string;
        createdAt?: string;
        lastLoginAt?: string;
        providerUserInfo?: Array<{ providerId?: string }>;
      }>;
    };

    const user = data.users?.[0];
    if (!user?.localId) {
      return { ok: false, error: 'Unable to resolve authenticated user.' };
    }

    const providers = Array.isArray(user.providerUserInfo)
      ? user.providerUserInfo.map((p) => String(p.providerId || '').toLowerCase()).filter(Boolean)
      : [];

    return {
      ok: true,
      user: {
        uid: String(user.localId),
        email: String(user.email || '').trim().toLowerCase(),
        emailVerified: Boolean(user.emailVerified),
        displayName: String(user.displayName || '').trim(),
        photoUrl: String(user.photoUrl || '').trim(),
        createdAtMs: Number(user.createdAt) || 0,
        lastLoginAtMs: Number(user.lastLoginAt) || 0,
        providers,
        isGoogleProvider: providers.includes('google.com'),
        idToken,
      },
    };
  } catch {
    return { ok: false, error: 'Authentication verification failed.' };
  }
}

// ------------------------------------------------------------------
// Firestore REST API Helpers (Starter-Tier & Rules-Compliant)
// ------------------------------------------------------------------

function getFirestoreBaseUrl(): string {
  const { projectId, firestoreDatabaseId } = loadFirebaseRuntimeConfig();
  return `https://firestore.googleapis.com/v1/projects/${encodeURIComponent(
    projectId
  )}/databases/${encodeURIComponent(firestoreDatabaseId)}`;
}

export function buildFirestoreDocumentName(docPath: string): string {
  const { projectId, firestoreDatabaseId } = loadFirebaseRuntimeConfig();
  const cleanPath = docPath.replace(/^\/+/, '');
  return `projects/${projectId}/databases/${firestoreDatabaseId}/documents/${cleanPath}`;
}

export type FirestoreRestValue =
  | { stringValue: string }
  | { integerValue: string }
  | { doubleValue: number }
  | { booleanValue: boolean }
  | { nullValue: null }
  | { timestampValue: string }
  | { arrayValue: { values?: FirestoreRestValue[] } }
  | { mapValue: { fields?: Record<string, FirestoreRestValue> } };

export function encodeFirestoreValue(val: unknown): FirestoreRestValue {
  if (val === null || val === undefined) {
    return { nullValue: null };
  }
  if (val instanceof Date) {
    return { timestampValue: val.toISOString() };
  }
  if (typeof val === 'boolean') {
    return { booleanValue: val };
  }
  if (typeof val === 'number') {
    if (Number.isInteger(val)) {
      return { integerValue: String(val) };
    }
    return { doubleValue: val };
  }
  if (typeof val === 'string') {
    return { stringValue: val };
  }
  if (Array.isArray(val)) {
    return { arrayValue: { values: val.map((item) => encodeFirestoreValue(item)) } };
  }
  if (typeof val === 'object') {
    const fields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(val as Record<string, unknown>)) {
      if (v !== undefined) {
        fields[k] = encodeFirestoreValue(v);
      }
    }
    return { mapValue: { fields } };
  }
  return { stringValue: String(val) };
}

export function decodeFirestoreValue(val: Record<string, unknown> | undefined): unknown {
  if (!val || typeof val !== 'object') return undefined;
  if ('stringValue' in val) return String(val.stringValue);
  if ('booleanValue' in val) return Boolean(val.booleanValue);
  if ('integerValue' in val) return Number(val.integerValue);
  if ('doubleValue' in val) return Number(val.doubleValue);
  if ('nullValue' in val) return null;
  if ('timestampValue' in val) {
    const ms = Date.parse(String(val.timestampValue));
    return Number.isFinite(ms) ? ms : 0;
  }
  if ('arrayValue' in val) {
    const arr = (val.arrayValue as { values?: Array<Record<string, unknown>> })?.values || [];
    return arr.map((item) => decodeFirestoreValue(item));
  }
  if ('mapValue' in val) {
    const fields =
      (val.mapValue as { fields?: Record<string, Record<string, unknown>> })?.fields || {};
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(fields)) {
      out[k] = decodeFirestoreValue(v);
    }
    return out;
  }
  return undefined;
}

export function decodeFirestoreDocument(docJson: {
  name?: string;
  fields?: Record<string, Record<string, unknown>>;
}): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  const fields = docJson.fields || {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

export interface FirestoreDocResult {
  exists: boolean;
  data: Record<string, unknown> | null;
  status: number;
}

export async function fsGetDoc(
  docPath: string,
  idToken?: string
): Promise<FirestoreDocResult> {
  const url = `${getFirestoreBaseUrl()}/documents/${docPath
    .replace(/^\/+/, '')
    .split('/')
    .map((s) => encodeURIComponent(s))
    .join('/')}`;
  const headers: Record<string, string> = {};
  if (idToken) {
    headers.Authorization = `Bearer ${idToken}`;
  }
  const res = await fetch(url, {
    method: 'GET',
    headers,
    signal: AbortSignal.timeout(7000),
  });
  if (res.status === 404) {
    return { exists: false, data: null, status: 404 };
  }
  if (!res.ok) {
    return { exists: false, data: null, status: res.status };
  }
  const json = (await res.json()) as {
    name?: string;
    fields?: Record<string, Record<string, unknown>>;
  };
  return {
    exists: true,
    data: decodeFirestoreDocument(json),
    status: 200,
  };
}

export async function fsQueryByField(params: {
  collectionId: string;
  fieldPath: string;
  value: unknown;
  idToken: string;
  limit?: number;
}): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const url = `${getFirestoreBaseUrl()}/documents:runQuery`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${params.idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      structuredQuery: {
        from: [{ collectionId: params.collectionId }],
        where: {
          fieldFilter: {
            field: { fieldPath: params.fieldPath },
            op: 'EQUAL',
            value: encodeFirestoreValue(params.value),
          },
        },
        limit: params.limit ?? 25,
      },
    }),
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    return [];
  }
  const rows = (await res.json()) as Array<{
    document?: { name?: string; fields?: Record<string, Record<string, unknown>> };
  }>;
  const out: Array<{ id: string; data: Record<string, unknown> }> = [];
  for (const row of rows) {
    if (row.document?.name) {
      const id = row.document.name.split('/').pop() || '';
      out.push({ id, data: decodeFirestoreDocument(row.document) });
    }
  }
  return out;
}

export async function fsListCollection(params: {
  collectionId: string;
  idToken: string;
  pageSize?: number;
}): Promise<Array<{ id: string; data: Record<string, unknown> }>> {
  const url = `${getFirestoreBaseUrl()}/documents/${encodeURIComponent(
    params.collectionId
  )}?pageSize=${Math.max(1, Math.min(100, params.pageSize ?? 50))}`;
  const res = await fetch(url, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${params.idToken}`,
    },
    signal: AbortSignal.timeout(7000),
  });
  if (!res.ok) {
    return [];
  }
  const json = (await res.json()) as {
    documents?: Array<{ name?: string; fields?: Record<string, Record<string, unknown>> }>;
  };
  return (json.documents || []).map((d) => ({
    id: (d.name || '').split('/').pop() || '',
    data: decodeFirestoreDocument(d),
  }));
}

export interface AtomicWriteSpec {
  docPath: string;
  fields: Record<string, unknown>;
  serverTimestampFields?: string[];
  updateMaskFields?: string[];
  precondition?: { exists: boolean };
}

export async function fsCommitAtomicWrites(
  idToken: string,
  specs: AtomicWriteSpec[]
): Promise<{ ok: boolean; status: number; error?: string }> {
  const writes = specs.map((spec) => {
    const encodedFields: Record<string, FirestoreRestValue> = {};
    for (const [k, v] of Object.entries(spec.fields)) {
      if (v !== undefined) {
        encodedFields[k] = encodeFirestoreValue(v);
      }
    }

    const writeObj: Record<string, unknown> = {
      update: {
        name: buildFirestoreDocumentName(spec.docPath),
        fields: encodedFields,
      },
    };

    if (spec.updateMaskFields && spec.updateMaskFields.length > 0) {
      writeObj.updateMask = { fieldPaths: spec.updateMaskFields };
    }

    if (spec.precondition) {
      writeObj.currentDocument = spec.precondition;
    }

    if (spec.serverTimestampFields && spec.serverTimestampFields.length > 0) {
      writeObj.updateTransforms = spec.serverTimestampFields.map((fieldPath) => ({
        fieldPath,
        setToServerValue: 'REQUEST_TIME',
      }));
    }

    return writeObj;
  });

  const url = `${getFirestoreBaseUrl()}/documents:commit`;
  const res = await fetch(url, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${idToken}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ writes }),
    signal: AbortSignal.timeout(8000),
  });

  if (res.ok) {
    return { ok: true, status: 200 };
  }

  let errMsg = `Firestore commit failed (${res.status})`;
  try {
    const errJson = (await res.json()) as { error?: { message?: string; status?: string } };
    if (errJson?.error?.message) {
      errMsg = errJson.error.message;
    }
  } catch {
    // ignore parse failure
  }
  return { ok: false, status: res.status, error: errMsg };
}

export async function checkUserIsAdminRest(user: VerifiedFirebaseUser): Promise<boolean> {
  if (user.emailVerified && user.email === PRIMARY_ADMIN_EMAIL) {
    return true;
  }
  const [adminUidDoc, adminEmailDoc] = await Promise.all([
    fsGetDoc(`admins/${user.uid}`, user.idToken).catch(() => ({ exists: false, data: null, status: 500 })),
    user.emailVerified && user.email
      ? fsGetDoc(`adminEmails/${user.email}`, user.idToken).catch(() => ({
          exists: false,
          data: null,
          status: 500,
        }))
      : Promise.resolve({ exists: false, data: null, status: 404 }),
  ]);
  return Boolean(adminUidDoc.exists || adminEmailDoc.exists);
}
