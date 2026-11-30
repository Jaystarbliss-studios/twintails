import {
  Timestamp,
  collection,
  deleteDoc,
  doc,
  getDoc,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Unsubscribe,
} from 'firebase/firestore';
import type { User } from 'firebase/auth';
import {
  OperationType,
  db,
  handleFirestoreError,
  isFirestoreOfflineError,
  isPrimaryAdminEmail,
  normalizeEmail,
} from './firebase';
import type {
  Anime,
  AnimeReview,
  EpisodeStreamSources,
  UserProfile,
  VideoQuality,
  WatchHistoryEntry,
  WatchlistEntry,
  WatchlistStatus,
} from '../types/anime';

function toMillis(ts: unknown): number {
  if (ts instanceof Timestamp) return ts.toMillis();
  if (typeof ts === 'number') return ts;
  return Date.now();
}

function clampString(val: string, max: number): string {
  return val.trim().slice(0, max);
}

// ------------------------------------------------------------------
// User Profile & Public Profile
// ------------------------------------------------------------------

const inFlightEnsureProfile = new Map<string, Promise<UserProfile>>();

function mapUserProfileDoc(data: Record<string, unknown>, fallbackUid: string): UserProfile {
  return {
    uid: typeof data.uid === 'string' && data.uid ? data.uid : fallbackUid,
    displayName:
      typeof data.displayName === 'string' && data.displayName ? data.displayName : 'TwinTails Member',
    email: typeof data.email === 'string' ? data.email : '',
    photoURL: typeof data.photoURL === 'string' ? data.photoURL : '',
    bio: typeof data.bio === 'string' ? data.bio : '',
    preferredQuality: (data.preferredQuality as VideoQuality) || '1080p',
    autoPlayNext: typeof data.autoPlayNext === 'boolean' ? data.autoPlayNext : true,
    accountStatus: (data.accountStatus as 'active' | 'suspended') || 'active',
    createdAt: toMillis(data.createdAt),
    updatedAt: toMillis(data.updatedAt),
  };
}

export function ensureUserProfile(user: User, fallbackName?: string): Promise<UserProfile> {
  const existingPromise = inFlightEnsureProfile.get(user.uid);
  if (existingPromise) {
    return existingPromise;
  }

  const run = (async (): Promise<UserProfile> => {
    const userRef = doc(db, 'users', user.uid);
    const publicRef = doc(db, 'publicProfiles', user.uid);

    const emailLocalPart = user.email?.split('@')[0]?.trim();
    const displayName =
      clampString(user.displayName || fallbackName || emailLocalPart || 'TwinTails Member', 60) ||
      'TwinTails Member';
    const rawEmail = clampString(user.email || '', 160);
    const email = rawEmail.length >= 3 ? rawEmail : clampString(`${user.uid}@twintails.local`, 160);
    const photoURL = (user.photoURL || '').slice(0, 60000);

    try {
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        return mapUserProfileDoc(snap.data(), user.uid);
      }

      try {
        await setDoc(userRef, {
          uid: user.uid,
          displayName,
          email,
          photoURL,
          bio: '',
          preferredQuality: '1080p',
          autoPlayNext: true,
          accountStatus: 'active',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } catch (writeError) {
        // If another tab or concurrent listener created the profile milliseconds earlier, read it instead of failing
        const retrySnap = await getDoc(userRef).catch(() => null);
        if (retrySnap && retrySnap.exists()) {
          return mapUserProfileDoc(retrySnap.data(), user.uid);
        }
        throw writeError;
      }

      try {
        const publicSnap = await getDoc(publicRef);
        if (!publicSnap.exists()) {
          await setDoc(publicRef, {
            uid: user.uid,
            displayName,
            photoURL,
            updatedAt: serverTimestamp(),
          });
        }
      } catch (publicError) {
        console.warn('Public profile sync deferred:', publicError);
      }

      const now = Date.now();
      return {
        uid: user.uid,
        displayName,
        email,
        photoURL,
        bio: '',
        preferredQuality: '1080p',
        autoPlayNext: true,
        accountStatus: 'active',
        createdAt: now,
        updatedAt: now,
      };
    } catch (error) {
      if (isFirestoreOfflineError(error)) {
        const now = Date.now();
        return {
          uid: user.uid,
          displayName,
          email,
          photoURL,
          bio: '',
          preferredQuality: '1080p',
          autoPlayNext: true,
          accountStatus: 'active',
          createdAt: now,
          updatedAt: now,
        };
      }
      handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
    }
  })();

  inFlightEnsureProfile.set(user.uid, run);
  return run.finally(() => {
    if (inFlightEnsureProfile.get(user.uid) === run) {
      inFlightEnsureProfile.delete(user.uid);
    }
  });
}

export async function updateUserProfileData(
  uid: string,
  updates: Partial<Pick<UserProfile, 'displayName' | 'photoURL' | 'bio' | 'preferredQuality' | 'autoPlayNext'>>
): Promise<void> {
  const userRef = doc(db, 'users', uid);
  const publicRef = doc(db, 'publicProfiles', uid);
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };
  if (typeof updates.displayName === 'string') {
    payload.displayName = clampString(updates.displayName, 60) || 'Member';
  }
  if (typeof updates.photoURL === 'string') {
    payload.photoURL = updates.photoURL.slice(0, 60000);
  }
  if (typeof updates.bio === 'string') {
    payload.bio = updates.bio.trim().slice(0, 300);
  }
  if (updates.preferredQuality) {
    payload.preferredQuality = updates.preferredQuality;
  }
  if (typeof updates.autoPlayNext === 'boolean') {
    payload.autoPlayNext = updates.autoPlayNext;
  }

  try {
    await updateDoc(userRef, payload);
    if (typeof updates.displayName === 'string' || typeof updates.photoURL === 'string') {
      const snap = await getDoc(userRef);
      if (snap.exists()) {
        const d = snap.data();
        await setDoc(
          publicRef,
          {
            uid,
            displayName: d.displayName,
            photoURL: d.photoURL || '',
            updatedAt: serverTimestamp(),
          },
          { merge: true }
        );
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${uid}`);
  }
}

// ------------------------------------------------------------------
// Watchlist (with Custom Collections)
// ------------------------------------------------------------------

export function subscribeWatchlist(
  uid: string,
  onData: (entries: WatchlistEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'users', uid, 'watchlist'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items: WatchlistEntry[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          userId: data.userId,
          animeId: data.animeId,
          status: data.status as WatchlistStatus,
          isFavorite: Boolean(data.isFavorite),
          customCollection: typeof data.customCollection === 'string' ? data.customCollection : '',
          addedAt: toMillis(data.addedAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/watchlist`);
    }
  );
}

export async function upsertWatchlistEntry(
  uid: string,
  animeId: string,
  status: WatchlistStatus,
  isFavorite: boolean,
  customCollection?: string
): Promise<void> {
  const ref = doc(db, 'users', uid, 'watchlist', animeId);
  try {
    const snap = await getDoc(ref);
    const cleanCollection =
      typeof customCollection === 'string' ? clampString(customCollection, 60) : undefined;
    if (snap.exists()) {
      const patch: Record<string, unknown> = {
        status,
        isFavorite,
        updatedAt: serverTimestamp(),
      };
      if (cleanCollection !== undefined) {
        patch.customCollection = cleanCollection;
      }
      await updateDoc(ref, patch);
    } else {
      await setDoc(ref, {
        userId: uid,
        animeId,
        status,
        isFavorite,
        customCollection: cleanCollection ?? '',
        addedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${uid}/watchlist/${animeId}`);
  }
}

export async function removeWatchlistEntry(uid: string, animeId: string): Promise<void> {
  const ref = doc(db, 'users', uid, 'watchlist', animeId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `users/${uid}/watchlist/${animeId}`);
  }
}

// ------------------------------------------------------------------
// Watch History
// ------------------------------------------------------------------

export function subscribeWatchHistory(
  uid: string,
  onData: (entries: WatchHistoryEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'users', uid, 'watchHistory'), where('userId', '==', uid));
  return onSnapshot(
    q,
    (snap) => {
      const items: WatchHistoryEntry[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          userId: data.userId,
          animeId: data.animeId,
          episodeId: data.episodeId,
          episodeNumber: Number(data.episodeNumber),
          episodeTitle: String(data.episodeTitle),
          positionSeconds: Number(data.positionSeconds),
          durationSeconds: Number(data.durationSeconds),
          completed: Boolean(data.completed),
          lastWatchedAt: toMillis(data.lastWatchedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `users/${uid}/watchHistory`);
    }
  );
}

export async function saveWatchProgress(entry: Omit<WatchHistoryEntry, 'lastWatchedAt'>): Promise<void> {
  const episodeKey = `${entry.animeId}__${entry.episodeId}`;
  const ref = doc(db, 'users', entry.userId, 'watchHistory', episodeKey);
  const safeTitle = clampString(entry.episodeTitle || 'Episode', 160);
  const safePos = Math.max(0, Math.min(86400, Math.round(entry.positionSeconds)));
  const safeDur = Math.max(0, Math.min(86400, Math.round(entry.durationSeconds)));
  const safeEpNum = Math.max(1, Math.min(2000, Math.round(entry.episodeNumber)));

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        episodeNumber: safeEpNum,
        episodeTitle: safeTitle,
        positionSeconds: safePos,
        durationSeconds: safeDur,
        completed: Boolean(entry.completed),
        lastWatchedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        userId: entry.userId,
        animeId: entry.animeId,
        episodeId: entry.episodeId,
        episodeNumber: safeEpNum,
        episodeTitle: safeTitle,
        positionSeconds: safePos,
        durationSeconds: safeDur,
        completed: Boolean(entry.completed),
        lastWatchedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `users/${entry.userId}/watchHistory/${episodeKey}`);
  }
}

// ------------------------------------------------------------------
// Community Ratings & Reviews
// ------------------------------------------------------------------

export function subscribeAnimeReviews(
  animeId: string,
  onData: (reviews: AnimeReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'reviews'), where('animeId', '==', animeId));
  return onSnapshot(
    q,
    (snap) => {
      const items: AnimeReview[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          animeId: data.animeId,
          userId: data.userId,
          authorName: data.authorName,
          authorPhoto: data.authorPhoto || '',
          rating: Number(data.rating),
          title: data.title,
          body: data.body,
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'reviews');
    }
  );
}

export function subscribeUserReviews(
  userId: string,
  onData: (reviews: AnimeReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const q = query(collection(db, 'reviews'), where('userId', '==', userId));
  return onSnapshot(
    q,
    (snap) => {
      const items: AnimeReview[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          animeId: data.animeId,
          userId: data.userId,
          authorName: data.authorName,
          authorPhoto: data.authorPhoto || '',
          rating: Number(data.rating),
          title: data.title,
          body: data.body,
          createdAt: toMillis(data.createdAt),
          updatedAt: toMillis(data.updatedAt),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'reviews');
    }
  );
}

export function subscribeAllReviews(
  onData: (reviews: AnimeReview[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'reviews'),
    (snap) => {
      const items: AnimeReview[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            animeId: data.animeId,
            userId: data.userId,
            authorName: data.authorName,
            authorPhoto: data.authorPhoto || '',
            rating: Number(data.rating),
            title: data.title,
            body: data.body,
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.updatedAt - a.updatedAt);
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'reviews');
    }
  );
}

export async function upsertAnimeReview(params: {
  animeId: string;
  userId: string;
  authorName: string;
  authorPhoto: string;
  rating: number;
  title: string;
  body: string;
}): Promise<void> {
  const reviewId = `${params.animeId}__${params.userId}`;
  const ref = doc(db, 'reviews', reviewId);
  const safeRating = Math.max(1, Math.min(10, Math.round(params.rating)));
  const safeTitle = clampString(params.title, 120);
  const safeBody = clampString(params.body, 2000);
  const safeAuthor = clampString(params.authorName || 'Member', 60);
  const safePhoto = (params.authorPhoto || '').slice(0, 60000);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      await updateDoc(ref, {
        rating: safeRating,
        title: safeTitle,
        body: safeBody,
        authorName: safeAuthor,
        authorPhoto: safePhoto,
        updatedAt: serverTimestamp(),
      });
    } else {
      await setDoc(ref, {
        animeId: params.animeId,
        userId: params.userId,
        authorName: safeAuthor,
        authorPhoto: safePhoto,
        rating: safeRating,
        title: safeTitle,
        body: safeBody,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `reviews/${reviewId}`);
  }
}

export async function deleteAnimeReview(animeId: string, userId: string): Promise<void> {
  const reviewId = `${animeId}__${userId}`;
  const ref = doc(db, 'reviews', reviewId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

export async function deleteReviewById(reviewId: string): Promise<void> {
  const ref = doc(db, 'reviews', reviewId);
  try {
    await deleteDoc(ref);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `reviews/${reviewId}`);
  }
}

// ------------------------------------------------------------------
// Admin Authorized Video Sources
// ------------------------------------------------------------------

export function subscribeVideoSources(
  onData: (sourcesMap: Record<string, EpisodeStreamSources>) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'videoSources'),
    (snap) => {
      const map: Record<string, EpisodeStreamSources> = {};
      for (const d of snap.docs) {
        const data = d.data();
        map[d.id] = {
          sourceType: data.sourceType,
          url1080p: data.url1080p || '',
          url720p: data.url720p || '',
          url480p: data.url480p || '',
          embedUrl: data.embedUrl || '',
          dubUrl1080p: data.dubUrl1080p || '',
          dubUrl720p: data.dubUrl720p || '',
          dubUrl480p: data.dubUrl480p || '',
          dubEmbedUrl: data.dubEmbedUrl || '',
          licenseNote: data.licenseNote || '',
        };
      }
      onData(map);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'videoSources');
    }
  );
}

export async function saveAuthorizedVideoSource(params: {
  animeId: string;
  episodeId: string;
  updatedBy: string;
  source: EpisodeStreamSources;
}): Promise<void> {
  const sourceId = `${params.animeId}__${params.episodeId}`;
  const ref = doc(db, 'videoSources', sourceId);
  try {
    const snap = await getDoc(ref);
    const payload = {
      sourceType: params.source.sourceType,
      url1080p: clampString(params.source.url1080p, 500),
      url720p: clampString(params.source.url720p, 500),
      url480p: clampString(params.source.url480p, 500),
      embedUrl: clampString(params.source.embedUrl, 500),
      dubUrl1080p: clampString(params.source.dubUrl1080p || '', 500),
      dubUrl720p: clampString(params.source.dubUrl720p || '', 500),
      dubUrl480p: clampString(params.source.dubUrl480p || '', 500),
      dubEmbedUrl: clampString(params.source.dubEmbedUrl || '', 500),
      licenseNote: clampString(params.source.licenseNote, 240),
      updatedBy: params.updatedBy,
      updatedAt: serverTimestamp(),
    };
    if (snap.exists()) {
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        animeId: params.animeId,
        episodeId: params.episodeId,
        ...payload,
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `videoSources/${sourceId}`);
  }
}

// ------------------------------------------------------------------
// Admin Live Anime Catalog & Genre Settings
// ------------------------------------------------------------------

export function subscribeAnimeCatalogOverrides(
  onData: (items: Anime[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'animeCatalog'),
    (snap) => {
      const items: Anime[] = snap.docs.map((d) => {
        const data = d.data();
        return {
          id: String(data.id || d.id),
          slug: String(data.slug || d.id),
          title: String(data.title || 'Untitled Anime'),
          alternativeTitle: String(data.alternativeTitle || ''),
          synopsis: String(data.synopsis || ''),
          genres: Array.isArray(data.genres) ? data.genres.map(String) : ['Action'],
          releaseYear: Number(data.releaseYear) || 2026,
          studio: String(data.studio || 'TwinTails Studio'),
          director: String(data.director || ''),
          communityRating: Number(data.communityRating) || 8.5,
          ratingCount: Number(data.ratingCount) || 100,
          popularityScore: Number(data.popularityScore) || 80,
          totalSeasons: Number(data.totalSeasons) || 1,
          episodeCount: Number(data.episodeCount) || 0,
          type: (data.type as Anime['type']) || 'TV Series',
          airingStatus: (data.airingStatus as Anime['airingStatus']) || 'Currently Airing',
          contentRating: String(data.contentRating || 'TV-14'),
          posterImage: String(data.posterImage || ''),
          coverImage: String(data.coverImage || ''),
          anilistId: typeof data.anilistId === 'number' ? data.anilistId : undefined,
          linkedMangaSlug: typeof data.linkedMangaSlug === 'string' && data.linkedMangaSlug ? data.linkedMangaSlug : undefined,
          broadcastDay: (data.broadcastDay || undefined) as Anime['broadcastDay'],
          broadcastTime: String(data.broadcastTime || ''),
          collections: Array.isArray(data.collections)
            ? (data.collections as Anime['collections'])
            : [],
          seasons: Array.isArray(data.seasons) ? (data.seasons as Anime['seasons']) : [],
          similarIds: Array.isArray(data.similarIds) ? data.similarIds.map(String) : [],
          hasSub: data.hasSub !== false,
          hasDub: Boolean(data.hasDub),
          isFeatured: Boolean(data.isFeatured),
          isNewRelease: Boolean(data.isNewRelease),
          isTrending: Boolean(data.isTrending),
          isHD: data.isHD !== false,
          watchCount: Number(data.watchCount) || 0,
          deleted: Boolean(data.deleted),
        };
      });
      onData(items);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'animeCatalog');
    }
  );
}

export async function saveAnimeCatalogItem(anime: Anime, updatedBy: string): Promise<void> {
  const safeId =
    anime.id.replace(/[^a-zA-Z0-9_-]/g, '-').replace(/^-+|-+$/g, '').slice(0, 128) ||
    `anime-${Date.now()}`;
  const safeSlug =
    (anime.slug || safeId)
      .replace(/[^a-zA-Z0-9_-]/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 128) || safeId;
  const ref = doc(db, 'animeCatalog', safeId);

  const computedEpisodeCount =
    anime.seasons.reduce((acc, s) => acc + s.episodes.length, 0) || anime.episodeCount || 0;

  const payload: Record<string, unknown> = {
    id: safeId,
    slug: safeSlug,
    title: clampString(anime.title, 160) || 'Untitled Anime',
    alternativeTitle: clampString(anime.alternativeTitle || '', 160),
    synopsis: clampString(anime.synopsis || '', 2000),
    genres: anime.genres.slice(0, 12),
    releaseYear: Math.max(1950, Math.min(2100, Math.round(anime.releaseYear || 2026))),
    studio: clampString(anime.studio || 'Independent Studio', 120),
    director: clampString(anime.director || 'Staff', 120),
    communityRating: Math.max(0, Math.min(10, Number(anime.communityRating) || 8.5)),
    ratingCount: Math.max(0, Math.round(anime.ratingCount || 100)),
    popularityScore: Math.max(0, Math.min(100, Number(anime.popularityScore) || 85)),
    totalSeasons: Math.max(1, Math.min(50, anime.seasons.length || anime.totalSeasons || 1)),
    episodeCount: Math.max(0, Math.min(2000, computedEpisodeCount)),
    type: anime.type || 'TV Series',
    airingStatus: anime.airingStatus || 'Currently Airing',
    contentRating: clampString(anime.contentRating || 'TV-14', 24),
    posterImage: (anime.posterImage || '').slice(0, 300000),
    coverImage: (anime.coverImage || '').slice(0, 300000),
    broadcastDay: clampString(anime.broadcastDay || '', 20),
    broadcastTime: clampString(anime.broadcastTime || '', 32),
    collections: anime.collections.slice(0, 16),
    seasons: anime.seasons.slice(0, 50),
    similarIds: anime.similarIds.slice(0, 20),
    hasSub: anime.hasSub !== false,
    hasDub: Boolean(anime.hasDub),
    isFeatured: Boolean(anime.isFeatured),
    isNewRelease: Boolean(anime.isNewRelease),
    isTrending: Boolean(anime.isTrending),
    isHD: anime.isHD !== false,
    watchCount: Math.max(0, Math.round(anime.watchCount || 0)),
    deleted: Boolean(anime.deleted),
    updatedBy,
    updatedAt: serverTimestamp(),
  };

  if (typeof anime.anilistId === 'number' && Number.isInteger(anime.anilistId)) {
    payload.anilistId = anime.anilistId;
  }
  if (typeof anime.linkedMangaSlug === 'string' && anime.linkedMangaSlug.trim()) {
    payload.linkedMangaSlug = clampString(anime.linkedMangaSlug, 128);
  }

  try {
    await setDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `animeCatalog/${safeId}`);
  }
}

export function subscribeSiteCatalogSettings(
  onData: (genres: string[] | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const ref = doc(db, 'siteSettings', 'catalog');
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data();
      onData(Array.isArray(data.genres) ? data.genres.map(String) : null);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.GET, 'siteSettings/catalog');
    }
  );
}

export async function saveSiteGenres(genres: string[], updatedBy: string): Promise<void> {
  const clean = Array.from(
    new Set(
      genres
        .map((g) => clampString(g, 40))
        .filter((g) => g.length > 0 && g.toLowerCase() !== 'all')
    )
  ).slice(0, 40);

  if (clean.length === 0) return;

  const ref = doc(db, 'siteSettings', 'catalog');
  try {
    await setDoc(ref, {
      genres: clean,
      updatedBy,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'siteSettings/catalog');
  }
}

// ------------------------------------------------------------------
// Admin User & Role Management
// ------------------------------------------------------------------

export function subscribeAllUsers(
  onData: (users: UserProfile[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'users'),
    (snap) => {
      const list: UserProfile[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            uid: data.uid || d.id,
            displayName: data.displayName || 'Member',
            email: data.email || '',
            photoURL: data.photoURL || '',
            bio: data.bio || '',
            preferredQuality: (data.preferredQuality as VideoQuality) || '1080p',
            autoPlayNext: typeof data.autoPlayNext === 'boolean' ? data.autoPlayNext : true,
            accountStatus: (data.accountStatus as 'active' | 'suspended') || 'active',
            createdAt: toMillis(data.createdAt),
            updatedAt: toMillis(data.updatedAt),
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'users');
    }
  );
}

export async function updateUserAccountStatus(
  targetUid: string,
  status: 'active' | 'suspended'
): Promise<void> {
  const ref = doc(db, 'users', targetUid);
  try {
    await updateDoc(ref, {
      accountStatus: status,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `users/${targetUid}`);
  }
}

export interface AdminEmailEntry {
  email: string;
  grantedBy: string;
  grantedByEmail: string;
  createdAt: number;
}

const ADMIN_EMAIL_REGEX = /^[a-z0-9._%+\-]+@[a-z0-9.\-]+\.[a-z]{2,}$/;

export function subscribeAdminRegistry(
  onData: (adminUids: Set<string>) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'admins'),
    (snap) => {
      onData(new Set(snap.docs.map((d) => d.id)));
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'admins');
    }
  );
}

export function subscribeAdminEmails(
  onData: (entries: AdminEmailEntry[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  return onSnapshot(
    collection(db, 'adminEmails'),
    (snap) => {
      const list: AdminEmailEntry[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            email: normalizeEmail(String(data.email || d.id)),
            grantedBy: String(data.grantedBy || ''),
            grantedByEmail: String(data.grantedByEmail || ''),
            createdAt: toMillis(data.createdAt),
          };
        })
        .sort((a, b) => b.createdAt - a.createdAt);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, 'adminEmails');
    }
  );
}

export async function grantAdminByEmail(params: {
  email: string;
  grantedBy: string;
  grantedByEmail: string;
  targetUid?: string;
}): Promise<string> {
  const normalized = normalizeEmail(params.email);
  if (!ADMIN_EMAIL_REGEX.test(normalized) || normalized.length > 160) {
    throw new Error('Please enter a valid email address.');
  }
  if (isPrimaryAdminEmail(normalized)) {
    return normalized;
  }

  const emailRef = doc(db, 'adminEmails', normalized);
  try {
    await setDoc(emailRef, {
      email: normalized,
      grantedBy: params.grantedBy,
      grantedByEmail: clampString(params.grantedByEmail || '', 160),
      createdAt: serverTimestamp(),
    });
    if (params.targetUid) {
      await setDoc(doc(db, 'admins', params.targetUid), {
        uid: params.targetUid,
        email: normalized,
        grantedBy: params.grantedBy,
        createdAt: serverTimestamp(),
      });
    }
    return normalized;
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `adminEmails/${normalized}`);
  }
}

export async function revokeAdminByEmail(params: {
  email: string;
  targetUid?: string;
}): Promise<void> {
  const normalized = normalizeEmail(params.email);
  if (isPrimaryAdminEmail(normalized)) {
    throw new Error('The primary administrator email cannot be revoked.');
  }

  try {
    if (ADMIN_EMAIL_REGEX.test(normalized)) {
      await deleteDoc(doc(db, 'adminEmails', normalized));
    }
    if (params.targetUid) {
      await deleteDoc(doc(db, 'admins', params.targetUid));
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `adminEmails/${normalized}`);
  }
}

export async function setAdminRole(params: {
  targetUid: string;
  email: string;
  grantedBy: string;
  grantedByEmail?: string;
  makeAdmin: boolean;
}): Promise<void> {
  const normalized = normalizeEmail(params.email || '');
  if (!params.makeAdmin && isPrimaryAdminEmail(normalized)) {
    throw new Error('The primary administrator email cannot be revoked.');
  }
  const ref = doc(db, 'admins', params.targetUid);
  try {
    if (params.makeAdmin) {
      await setDoc(ref, {
        uid: params.targetUid,
        email: clampString(normalized || params.email, 160),
        grantedBy: params.grantedBy,
        createdAt: serverTimestamp(),
      });
      if (ADMIN_EMAIL_REGEX.test(normalized) && !isPrimaryAdminEmail(normalized)) {
        await setDoc(doc(db, 'adminEmails', normalized), {
          email: normalized,
          grantedBy: params.grantedBy,
          grantedByEmail: clampString(params.grantedByEmail || '', 160),
          createdAt: serverTimestamp(),
        });
      }
    } else {
      await deleteDoc(ref);
      if (ADMIN_EMAIL_REGEX.test(normalized)) {
        await deleteDoc(doc(db, 'adminEmails', normalized));
      }
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `admins/${params.targetUid}`);
  }
}

// ------------------------------------------------------------------
// Watch Party Persistence (Signed-In Sessions)
// ------------------------------------------------------------------

export interface FirestoreWatchPartyRoom {
  roomCode: string;
  hostUid: string;
  hostName: string;
  animeSlug: string;
  episodeId: string;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  hostOnlyControls: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FirestoreWatchPartyMessage {
  id: string;
  roomCode: string;
  senderUid: string;
  senderName: string;
  senderPhoto: string;
  text: string;
  createdAt: number;
}

export async function getWatchPartyFromFirestore(
  roomCode: string
): Promise<FirestoreWatchPartyRoom | null> {
  const safeCode = roomCode.trim().toUpperCase().slice(0, 16);
  if (!safeCode) return null;
  const ref = doc(db, 'watchParties', safeCode);
  try {
    const snap = await getDoc(ref);
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      roomCode: String(data.roomCode || safeCode),
      hostUid: String(data.hostUid || ''),
      hostName: String(data.hostName || 'Host'),
      animeSlug: String(data.animeSlug || ''),
      episodeId: String(data.episodeId || ''),
      isPlaying: Boolean(data.isPlaying),
      positionSeconds: Number(data.positionSeconds) || 0,
      playbackRate: Number(data.playbackRate) || 1,
      hostOnlyControls: Boolean(data.hostOnlyControls),
      createdAt: toMillis(data.createdAt),
      updatedAt: toMillis(data.updatedAt),
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, `watchParties/${safeCode}`);
  }
}

export function subscribeWatchPartyRoom(
  roomCode: string,
  onData: (room: FirestoreWatchPartyRoom | null) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const safeCode = roomCode.trim().toUpperCase().slice(0, 16);
  const ref = doc(db, 'watchParties', safeCode);
  return onSnapshot(
    ref,
    (snap) => {
      if (!snap.exists()) {
        onData(null);
        return;
      }
      const data = snap.data();
      onData({
        roomCode: String(data.roomCode || safeCode),
        hostUid: String(data.hostUid || ''),
        hostName: String(data.hostName || 'Host'),
        animeSlug: String(data.animeSlug || ''),
        episodeId: String(data.episodeId || ''),
        isPlaying: Boolean(data.isPlaying),
        positionSeconds: Number(data.positionSeconds) || 0,
        playbackRate: Number(data.playbackRate) || 1,
        hostOnlyControls: Boolean(data.hostOnlyControls),
        createdAt: toMillis(data.createdAt),
        updatedAt: toMillis(data.updatedAt),
      });
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.GET, `watchParties/${safeCode}`);
    }
  );
}

export function subscribeWatchPartyMessages(
  roomCode: string,
  onData: (messages: FirestoreWatchPartyMessage[]) => void,
  onError?: (err: unknown) => void
): Unsubscribe {
  const safeCode = roomCode.trim().toUpperCase().slice(0, 16);
  const q = query(
    collection(db, 'watchParties', safeCode, 'messages'),
    where('roomCode', '==', safeCode)
  );
  return onSnapshot(
    q,
    (snap) => {
      const list: FirestoreWatchPartyMessage[] = snap.docs
        .map((d) => {
          const data = d.data();
          return {
            id: d.id,
            roomCode: String(data.roomCode || safeCode),
            senderUid: String(data.senderUid || ''),
            senderName: String(data.senderName || 'Member'),
            senderPhoto: String(data.senderPhoto || ''),
            text: String(data.text || ''),
            createdAt: toMillis(data.createdAt),
          };
        })
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-150);
      onData(list);
    },
    (error) => {
      if (onError) onError(error);
      else handleFirestoreError(error, OperationType.LIST, `watchParties/${safeCode}/messages`);
    }
  );
}

export async function syncWatchPartyRoomToFirestore(params: {
  roomCode: string;
  hostUid: string;
  hostName: string;
  animeSlug: string;
  episodeId: string;
  isPlaying: boolean;
  positionSeconds: number;
  playbackRate: number;
  hostOnlyControls?: boolean;
}): Promise<void> {
  const safeCode = params.roomCode.trim().toUpperCase().slice(0, 16);
  const ref = doc(db, 'watchParties', safeCode);
  try {
    const snap = await getDoc(ref);
    const safePos = Math.max(0, Math.min(86400, Number(params.positionSeconds) || 0));
    const safeRate = Math.min(4, Math.max(0.25, Number(params.playbackRate) || 1));

    if (snap.exists()) {
      const existingData = snap.data();
      const payload: Record<string, unknown> = {
        animeSlug: clampString(params.animeSlug, 128),
        episodeId: clampString(params.episodeId, 128),
        isPlaying: Boolean(params.isPlaying),
        positionSeconds: safePos,
        playbackRate: safeRate,
        updatedAt: serverTimestamp(),
      };
      if (
        typeof params.hostOnlyControls === 'boolean' &&
        existingData.hostUid === params.hostUid
      ) {
        payload.hostOnlyControls = params.hostOnlyControls;
      }
      await updateDoc(ref, payload);
    } else {
      await setDoc(ref, {
        roomCode: safeCode,
        hostUid: params.hostUid,
        hostName: clampString(params.hostName || 'Host', 60),
        animeSlug: clampString(params.animeSlug, 128),
        episodeId: clampString(params.episodeId, 128),
        isPlaying: Boolean(params.isPlaying),
        positionSeconds: safePos,
        playbackRate: safeRate,
        hostOnlyControls: Boolean(params.hostOnlyControls ?? true),
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `watchParties/${safeCode}`);
  }
}

export async function postWatchPartyMessageToFirestore(params: {
  roomCode: string;
  messageId: string;
  senderUid: string;
  senderName: string;
  senderPhoto: string;
  text: string;
}): Promise<void> {
  const safeCode = params.roomCode.trim().toUpperCase().slice(0, 16);
  const safeId = params.messageId.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 128) || `${Date.now()}`;
  const ref = doc(db, 'watchParties', safeCode, 'messages', safeId);
  const cleanText = clampString(params.text, 400);
  if (!cleanText) return;

  try {
    await setDoc(ref, {
      roomCode: safeCode,
      senderUid: params.senderUid,
      senderName: clampString(params.senderName || 'Member', 60),
      senderPhoto: (params.senderPhoto || '').slice(0, 60000),
      text: cleanText,
      createdAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `watchParties/${safeCode}/messages/${safeId}`);
  }
}
