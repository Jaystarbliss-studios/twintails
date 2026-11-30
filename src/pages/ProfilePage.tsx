import React, { useEffect, useMemo, useRef, useState } from 'react';
import { BookOpen, Camera, CheckCircle2, Loader2, LogOut, Save, Shield, Star } from 'lucide-react';
import { PRESET_AVATARS } from '../data/animeCatalog';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useManga } from '../context/MangaContext';
import { subscribeUserReviews } from '../lib/firestoreService';
import { isPrimaryAdminEmail } from '../lib/firebase';
import type { Anime, AnimeReview, VideoQuality } from '../types/anime';
import {
  formatDuration,
  getContinueWatchingItems,
  getPersonalizedRecommendations,
} from '../utils/catalogLogic';
import { ContinueWatchingRail } from '../components/ContinueWatchingRail';
import { HorizontalRail } from '../components/HorizontalRail';

interface ProfilePageProps {
  onNavigate: (path: string) => void;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  const bitmap = await createImageBitmap(file);
  const size = 160;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) throw new Error('Canvas unavailable');

  const minSide = Math.min(bitmap.width, bitmap.height);
  const sx = (bitmap.width - minSide) / 2;
  const sy = (bitmap.height - minSide) / 2;
  ctx.drawImage(bitmap, sx, sy, minSide, minSide, 0, 0, size, size);
  return canvas.toDataURL('image/jpeg', 0.8);
}

export function ProfilePage({ onNavigate }: ProfilePageProps) {
  const {
    firebaseUser,
    profile,
    loading,
    isAdmin,
    updateAccountProfile,
    resetPassword,
    sendVerificationEmail,
    logout,
  } = useAuth();
  const {
    catalog,
    allKnownAnime,
    watchlist,
    watchHistory,
    notify,
    fetchOrGetAnimeBySlug,
  } = useLibrary();
  const {
    allKnownManga,
    mangaLibrary,
    readingProgress,
    readingHistory,
    fetchOrGetMangaBySlug,
  } = useManga();
  const mangaMap = useMemo(() => new Map(allKnownManga.map((m) => [m.id, m])), [allKnownManga]);

  const fileInputRef = useRef<HTMLInputElement>(null);
  const [displayName, setDisplayName] = useState(profile?.displayName || '');
  const [bio, setBio] = useState(profile?.bio || '');
  const [photoURL, setPhotoURL] = useState(profile?.photoURL || '');
  const [preferredQuality, setPreferredQuality] = useState<VideoQuality>(
    profile?.preferredQuality || '1080p'
  );
  const [autoPlayNext, setAutoPlayNext] = useState(profile?.autoPlayNext ?? true);
  const [saving, setSaving] = useState(false);
  const [userReviews, setUserReviews] = useState<AnimeReview[]>([]);
  const [activeSection, setActiveSection] = useState<
    'overview' | 'history' | 'reviews' | 'settings'
  >('overview');

  useEffect(() => {
    if (profile) {
      setDisplayName(profile.displayName);
      setBio(profile.bio);
      setPhotoURL(profile.photoURL);
      setPreferredQuality(profile.preferredQuality);
      setAutoPlayNext(profile.autoPlayNext);
    }
  }, [profile]);

  useEffect(() => {
    if (!firebaseUser) return;
    const unsub = subscribeUserReviews(
      firebaseUser.uid,
      (items) => setUserReviews(items),
      () => {
        // Non-fatal fallback on transient offline/network errors
      }
    );
    return () => unsub();
  }, [firebaseUser]);

  const animeMap = useMemo(() => new Map(allKnownAnime.map((a) => [a.id, a])), [allKnownAnime]);

  // Hydrate any external anime in watchHistory or watchlist so Continue Watching and Watch History always show every watched anime
  useEffect(() => {
    const seen = new Set<string>();
    for (const h of watchHistory) {
      if (!animeMap.has(h.animeId) && h.animeId.startsWith('anilist-') && !seen.has(h.animeId)) {
        seen.add(h.animeId);
        void fetchOrGetAnimeBySlug(h.animeId);
      }
    }
    for (const w of watchlist) {
      if (!animeMap.has(w.animeId) && w.animeId.startsWith('anilist-') && !seen.has(w.animeId)) {
        seen.add(w.animeId);
        void fetchOrGetAnimeBySlug(w.animeId);
      }
    }
  }, [watchHistory, watchlist, animeMap, fetchOrGetAnimeBySlug]);

  // Hydrate any external manga in readingHistory or readingProgress
  useEffect(() => {
    const seen = new Set<string>();
    for (const rh of readingHistory) {
      if (!mangaMap.has(rh.mangaId) && rh.mangaId.startsWith('anilist-') && !seen.has(rh.mangaId)) {
        seen.add(rh.mangaId);
        void fetchOrGetMangaBySlug(rh.mangaId);
      }
    }
    for (const rp of readingProgress) {
      if (!mangaMap.has(rp.mangaId) && rp.mangaId.startsWith('anilist-') && !seen.has(rp.mangaId)) {
        seen.add(rp.mangaId);
        void fetchOrGetMangaBySlug(rp.mangaId);
      }
    }
  }, [readingHistory, readingProgress, mangaMap, fetchOrGetMangaBySlug]);

  const continueWatching = useMemo(
    () => getContinueWatchingItems(watchHistory, allKnownAnime, { includeCompleted: true }),
    [watchHistory, allKnownAnime]
  );

  const continueReadingManga = useMemo(() => {
    const sorted = [...readingHistory].sort((a, b) => b.lastReadAt - a.lastReadAt);
    const seenManga = new Set<string>();
    const list: Array<{
      manga: NonNullable<ReturnType<typeof mangaMap.get>>;
      chapterId: string;
      chapterNumber: number;
      chapterTitle: string;
      lastPage: number;
      totalPages: number;
      completed: boolean;
      progressPercent: number;
    }> = [];

    for (const rh of sorted) {
      if (seenManga.has(rh.mangaId)) continue;
      const manga = mangaMap.get(rh.mangaId);
      if (!manga) continue;
      seenManga.add(rh.mangaId);
      const total = Math.max(1, rh.totalPages || 1);
      const pct = rh.completed
        ? 100
        : Math.min(100, Math.max(4, Math.round((rh.lastPage / total) * 100)));
      list.push({
        manga,
        chapterId: rh.chapterId,
        chapterNumber: rh.chapterNumber,
        chapterTitle: rh.chapterTitle,
        lastPage: rh.lastPage,
        totalPages: rh.totalPages,
        completed: rh.completed,
        progressPercent: pct,
      });
    }
    return list;
  }, [readingHistory, mangaMap]);

  const personalizedRecs = useMemo(
    () => getPersonalizedRecommendations(catalog, watchHistory, watchlist, 8),
    [catalog, watchHistory, watchlist]
  );

  if (!loading && !firebaseUser) {
    return (
      <main className="min-h-screen bg-[#07070B] pt-28 pb-20 px-4">
        <div className="max-w-lg mx-auto py-8 text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-white">Member Profile</h1>
          <p className="text-sm text-slate-400">
            Sign in to sync Continue Watching across devices, unlock personalized anime recommendations, manage your Watchlist, and customize your account.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-5 pt-1">
            <button
              type="button"
              onClick={() => onNavigate('/login')}
              className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
            >
              Sign In
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/register')}
              className="p-0 bg-transparent border-0 text-sm font-medium text-white hover:text-madder-300 cursor-pointer"
            >
              Create Account
            </button>
          </div>
        </div>
      </main>
    );
  }

  const favorites = watchlist.filter((w) => w.isFavorite);
  const completedAnime = watchlist.filter((w) => w.status === 'completed');
  const watchingAnime = watchlist.filter((w) => w.status === 'watching');
  const completedEpisodesCount = watchHistory.filter((h) => h.completed).length;
  const totalSecondsWatched = watchHistory.reduce((acc, h) => acc + h.positionSeconds, 0);
  const totalMinutesWatched = Math.round(totalSecondsWatched / 60);

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const dataUrl = await compressImageToDataUrl(file);
      setPhotoURL(dataUrl);
      await updateAccountProfile({ photoURL: dataUrl });
      notify('success', 'Profile picture updated.');
    } catch {
      notify('error', 'Could not process image file.');
    }
  };

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!displayName.trim()) {
      notify('error', 'Display name cannot be empty.');
      return;
    }
    setSaving(true);
    try {
      await updateAccountProfile({
        displayName: displayName.trim(),
        bio: bio.trim(),
        photoURL,
        preferredQuality,
        autoPlayNext,
      });
      notify('success', 'Profile & settings saved.');
    } catch (err) {
      notify('error', err instanceof Error ? err.message : 'Failed to save profile.');
    } finally {
      setSaving(false);
    }
  };

  const handleOpenDetails = (anime: Anime) => onNavigate(`/anime/${anime.slug}`);
  const handleQuickPlay = (anime: Anime) => {
    const ep = anime.seasons[0]?.episodes[0];
    onNavigate(ep ? `/watch/${anime.slug}/${ep.id}` : `/anime/${anime.slug}`);
  };

  return (
    <main className="min-h-screen bg-[#07070B] pt-20 sm:pt-24 pb-20 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        {/* Profile Header */}
        <section className="py-4 border-b border-white/[0.08] flex flex-col md:flex-row items-start md:items-center justify-between gap-6">
          <div className="flex items-center gap-5">
            <div className="relative">
              {photoURL ? (
                <img
                  src={photoURL}
                  alt={profile?.displayName || 'User avatar'}
                  referrerPolicy="no-referrer"
                  className="w-20 h-20 rounded-2xl object-cover"
                />
              ) : (
                <div className="w-20 h-20 rounded-2xl bg-madder-600/25 flex items-center justify-center font-display text-2xl font-bold text-madder-200">
                  {(profile?.displayName || 'M').slice(0, 1).toUpperCase()}
                </div>
              )}
              <button
                type="button"
                aria-label="Upload profile picture"
                onClick={() => fileInputRef.current?.click()}
                className="absolute -bottom-1 -right-1 p-1 bg-transparent border-0 text-madder-400 hover:text-madder-300 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)] cursor-pointer"
              >
                <Camera className="w-4 h-4" />
              </button>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                className="hidden"
              />
            </div>

            <div className="space-y-1">
              <div className="flex flex-wrap items-center gap-3">
                <h1 className="font-display text-2xl sm:text-3xl font-bold text-white">
                  {profile?.displayName || 'TwinTails Member'}
                </h1>
                {isAdmin && (
                  <span className="text-[11px] font-semibold text-madder-400">
                    Administrator
                  </span>
                )}
              </div>
              <p className="text-xs sm:text-sm text-slate-400">
                {firebaseUser?.email} · Member since{' '}
                <span className="font-mono">
                  {new Date(profile?.createdAt || Date.now()).toLocaleDateString()}
                </span>
              </p>
              {profile?.bio && <p className="text-sm text-slate-300 pt-1 max-w-xl">{profile.bio}</p>}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-5">
            {firebaseUser && isPrimaryAdminEmail(firebaseUser.email) && !firebaseUser.emailVerified && (
              <button
                type="button"
                onClick={async () => {
                  try {
                    await sendVerificationEmail();
                    notify('success', 'Verification email sent. Verify your email or sign in with Google to activate admin access.');
                  } catch (err) {
                    notify('error', err instanceof Error ? err.message : 'Could not send verification email.');
                  }
                }}
                className="p-0 bg-transparent border-0 text-xs font-semibold text-amber-300 hover:text-amber-200 transition-colors cursor-pointer"
              >
                Verify Email for Admin Access
              </button>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => onNavigate('/admin')}
                className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 transition-colors cursor-pointer"
              >
                <Shield className="w-4 h-4" />
                <span>Admin Dashboard</span>
              </button>
            )}
            <button
              type="button"
              onClick={async () => {
                await logout();
                onNavigate('/');
              }}
              className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-medium text-slate-200 hover:text-rose-300 transition-colors cursor-pointer"
            >
              <LogOut className="w-4 h-4" />
              <span>Sign Out</span>
            </button>
          </div>
        </section>

        {/* Continue Watching Rail */}
        <ContinueWatchingRail
          items={continueWatching}
          onResume={(slug, episodeId) => onNavigate(`/watch/${slug}/${episodeId}`)}
          onViewAll={() => setActiveSection('history')}
        />

        {/* Continue Reading Manga Rail */}
        {continueReadingManga.length > 0 && (
          <section className="space-y-4">
            <div className="flex items-end justify-between gap-4">
              <h2 className="font-display text-xl sm:text-2xl font-semibold tracking-tight text-white">
                Continue Reading Manga
              </h2>
              <button
                type="button"
                onClick={() => setActiveSection('history')}
                className="text-xs sm:text-sm font-medium text-madder-400 hover:text-madder-300 whitespace-nowrap cursor-pointer bg-transparent border-0 p-0"
              >
                View All
              </button>
            </div>

            <div className="flex items-stretch gap-3 sm:gap-4 overflow-x-auto scrollbar-hide pb-2">
              {continueReadingManga.map((item) => (
                <article
                  key={`${item.manga.id}-${item.chapterId}`}
                  className="group w-[205px] sm:w-[280px] shrink-0"
                >
                  <div className="relative aspect-video rounded-xl bg-[#171825] overflow-hidden border border-white/[0.08] group-hover:border-madder-500/55 transition-colors">
                    <img
                      src={item.manga.bannerImage || item.manga.coverImage}
                      alt={`${item.manga.title} Chapter ${item.chapterNumber}`}
                      referrerPolicy="no-referrer"
                      className="w-full h-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
                    />
                    <div className="absolute inset-0 bg-gradient-to-t from-[#07070B]/95 via-black/35 to-transparent" />

                    <img
                      src={item.manga.coverImage}
                      alt=""
                      referrerPolicy="no-referrer"
                      className="absolute bottom-2.5 left-2.5 w-8 h-11 rounded object-cover border border-white/20 shadow-md"
                    />

                    <button
                      type="button"
                      aria-label={`Continue reading ${item.manga.title} Chapter ${item.chapterNumber}`}
                      onClick={() => onNavigate(`/read/${item.manga.slug}/${item.chapterId}`)}
                      className="absolute inset-0 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-500 bg-transparent border-0"
                    />

                    <span className="pointer-events-none absolute bottom-2 right-2.5 text-[11px] font-mono tabular-nums text-slate-100 drop-shadow-[0_1px_4px_rgba(0,0,0,0.95)]">
                      {item.completed
                        ? 'Finished'
                        : `Page ${item.lastPage}/${Math.max(1, item.totalPages)}`}
                    </span>

                    <div className="pointer-events-none absolute inset-x-0 bottom-0 h-1 bg-white/15">
                      <div
                        className="h-full bg-madder-500"
                        style={{ width: `${item.progressPercent}%` }}
                      />
                    </div>
                  </div>

                  <div className="pt-2">
                    <button
                      type="button"
                      onClick={() => onNavigate(`/read/${item.manga.slug}/${item.chapterId}`)}
                      className="min-w-0 text-left w-full cursor-pointer p-0 bg-transparent border-0"
                    >
                      <p className="font-display text-sm font-semibold text-white hover:text-madder-300 transition-colors truncate">
                        {item.manga.title}
                      </p>
                      <p className="text-xs text-slate-400 truncate mt-0.5">
                        Ch. {item.chapterNumber} · {item.chapterTitle}
                      </p>
                    </button>
                  </div>
                </article>
              ))}
            </div>
          </section>
        )}

        {/* Viewing Statistics Row */}
        <section className="grid grid-cols-2 lg:grid-cols-5 gap-6" aria-label="Viewing statistics">
          <div className="py-2">
            <p className="text-xs text-slate-400">Episodes Completed</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {completedEpisodesCount}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Minutes Streamed</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {totalMinutesWatched}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Completed Series</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {completedAnime.length}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Manga In Library</p>
            <p className="font-display text-3xl font-bold text-madder-300 mt-1 tabular-nums">
              {mangaLibrary.length}
            </p>
          </div>
          <div className="py-2">
            <p className="text-xs text-slate-400">Written Reviews</p>
            <p className="font-display text-3xl font-bold text-white mt-1 tabular-nums">
              {userReviews.length}
            </p>
          </div>
        </section>

        {/* Section Tabs */}
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2" role="tablist">
          {(
            [
              { id: 'overview', label: 'My List Overview' },
              { id: 'history', label: 'Watch History' },
              { id: 'reviews', label: 'Personal Reviews' },
              { id: 'settings', label: 'Account Settings' },
            ] as const
          ).map((t) => (
            <button
              key={t.id}
              type="button"
              role="tab"
              aria-selected={activeSection === t.id}
              onClick={() => setActiveSection(t.id)}
              className={`p-0 pb-1 bg-transparent border-0 border-b-2 text-sm font-medium transition-colors cursor-pointer ${
                activeSection === t.id
                  ? 'border-madder-500 text-madder-400 font-semibold'
                  : 'border-transparent text-slate-300 hover:text-white'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        {activeSection === 'overview' && (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-8">
            {[
              { title: 'Favourite Anime', entries: favorites },
              { title: 'Currently Watching', entries: watchingAnime },
              { title: 'Completed Anime', entries: completedAnime },
            ].map((group) => (
              <section
                key={group.title}
                className="space-y-4"
              >
                <div className="flex items-center justify-between border-b border-white/[0.06] pb-3">
                  <h2 className="font-display text-lg font-semibold text-white">{group.title}</h2>
                  <span className="text-xs font-mono text-slate-400 tabular-nums">
                    {group.entries.length}
                  </span>
                </div>
                {group.entries.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4">No titles in this group yet.</p>
                ) : (
                  <div className="divide-y divide-white/[0.06]">
                    {group.entries.map((entry) => {
                      const anime = animeMap.get(entry.animeId);
                      if (!anime) return null;
                      return (
                        <button
                          key={anime.id}
                          type="button"
                          onClick={() => onNavigate(`/anime/${anime.slug}`)}
                          className="w-full flex items-center gap-3 py-2.5 bg-transparent border-0 hover:text-madder-300 text-left transition-colors cursor-pointer"
                        >
                          <img
                            src={anime.posterImage}
                            alt={anime.title}
                            referrerPolicy="no-referrer"
                            className="w-11 h-15 rounded-md object-cover shrink-0"
                          />
                          <div className="min-w-0">
                            <p className="text-sm font-semibold text-white truncate">{anime.title}</p>
                            <p className="text-xs text-slate-400 font-mono">
                              {anime.releaseYear} · {anime.communityRating.toFixed(1)} ★
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </section>
            ))}
          </div>
        )}

        {activeSection === 'history' && (
          <div className="space-y-8">
            <section className="space-y-4">
              <h2 className="font-display text-xl font-semibold text-white">Watch History</h2>
            {watchHistory.length === 0 ? (
              <p className="text-sm text-slate-400 py-6">No episodes watched yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {[...watchHistory]
                  .sort((a, b) => b.lastWatchedAt - a.lastWatchedAt)
                  .map((h) => {
                    const anime = animeMap.get(h.animeId);
                    if (!anime) return null;
                    return (
                      <div
                        key={`${h.animeId}-${h.episodeId}`}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/watch/${anime.slug}/${h.episodeId}`)}
                            className="p-0 bg-transparent border-0 text-sm font-semibold text-white hover:text-madder-300 truncate block text-left cursor-pointer"
                          >
                            {anime.title} — Ep. {h.episodeNumber}: {h.episodeTitle}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            {formatDuration(h.positionSeconds)} / {formatDuration(h.durationSeconds)}{' '}
                            · {new Date(h.lastWatchedAt).toLocaleString()}
                          </p>
                        </div>
                        {h.completed ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-madder-400 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Completed</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onNavigate(`/watch/${anime.slug}/${h.episodeId}`)}
                            className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
                          >
                            Resume
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </section>

          {/* Manga Reading History Section */}
          <section className="space-y-4">
            <h2 className="font-display text-xl font-semibold text-white flex items-center gap-2">
              <BookOpen className="w-5 h-5 text-madder-400" />
              <span>Manga Reading History</span>
            </h2>
            {readingHistory.length === 0 ? (
              <p className="text-sm text-slate-400 py-6">No manga chapters read yet.</p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {[...readingHistory]
                  .sort((a, b) => b.lastReadAt - a.lastReadAt)
                  .map((rh) => {
                    const manga = mangaMap.get(rh.mangaId);
                    if (!manga) return null;
                    return (
                      <div
                        key={`${rh.mangaId}-${rh.chapterId}`}
                        className="py-3.5 flex items-center justify-between gap-4"
                      >
                        <div className="min-w-0">
                          <button
                            type="button"
                            onClick={() => onNavigate(`/read/${manga.slug}/${rh.chapterId}`)}
                            className="p-0 bg-transparent border-0 text-sm font-semibold text-white hover:text-madder-300 truncate block text-left cursor-pointer"
                          >
                            {manga.title} — Ch. {rh.chapterNumber}: {rh.chapterTitle}
                          </button>
                          <p className="text-xs text-slate-400 font-mono tabular-nums mt-0.5">
                            Page {rh.lastPage} / {rh.totalPages} · {new Date(rh.lastReadAt).toLocaleString()}
                          </p>
                        </div>
                        {rh.completed ? (
                          <span className="inline-flex items-center gap-1 text-xs font-medium text-madder-400 shrink-0">
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            <span>Finished</span>
                          </span>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onNavigate(`/read/${manga.slug}/${rh.chapterId}`)}
                            className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 shrink-0 cursor-pointer"
                          >
                            Continue
                          </button>
                        )}
                      </div>
                    );
                  })}
              </div>
            )}
          </section>
        </div>
        )}

        {activeSection === 'reviews' && (
          <section className="space-y-4">
            <h2 className="font-display text-xl font-semibold text-white">Your Personal Reviews</h2>
            {userReviews.length === 0 ? (
              <p className="text-sm text-slate-400 py-6">
                You have not written any anime reviews yet.
              </p>
            ) : (
              <div className="divide-y divide-white/[0.06]">
                {userReviews.map((rev) => {
                  const anime = animeMap.get(rev.animeId);
                  return (
                    <article
                      key={rev.id}
                      className="py-4 space-y-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => anime && onNavigate(`/anime/${anime.slug}`)}
                          className="p-0 bg-transparent border-0 font-display text-base font-semibold text-white hover:text-madder-300 cursor-pointer"
                        >
                          {anime?.title || rev.animeId}
                        </button>
                        <span className="inline-flex items-center gap-1 text-xs font-mono text-amber-300">
                          <Star className="w-3.5 h-3.5 fill-current" />
                          {rev.rating}/10
                        </span>
                      </div>
                      <p className="text-sm font-medium text-slate-200">{rev.title}</p>
                      <p className="text-xs text-slate-400 leading-relaxed">{rev.body}</p>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {activeSection === 'settings' && (
          <section className="max-w-2xl space-y-6">
            <h2 className="font-display text-xl font-semibold text-white">
              Edit Profile & Account Settings
            </h2>

            <form onSubmit={handleSaveSettings} className="space-y-5">
              <div>
                <label htmlFor="prof-name" className="block text-xs text-slate-400 mb-1.5">
                  Display Name
                </label>
                <input
                  id="prof-name"
                  type="text"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                />
              </div>

              <div>
                <label htmlFor="prof-bio" className="block text-xs text-slate-400 mb-1.5">
                  Bio (optional)
                </label>
                <textarea
                  id="prof-bio"
                  rows={3}
                  value={bio}
                  onChange={(e) => setBio(e.target.value)}
                  placeholder="Favorite genres, studios, or current seasonal watch..."
                  className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                />
              </div>

              <div className="space-y-2">
                <span className="block text-xs text-slate-400">
                  Choose an Anime Avatar or Upload Custom Photo
                </span>
                <div className="flex flex-wrap items-center gap-4">
                  {PRESET_AVATARS.map((url, idx) => (
                    <button
                      key={url}
                      type="button"
                      aria-label={`Select preset avatar ${idx + 1}`}
                      onClick={() => setPhotoURL(url)}
                      className={`w-12 h-12 rounded-xl overflow-hidden border-2 transition-all cursor-pointer ${
                        photoURL === url ? 'border-madder-500 scale-105' : 'border-transparent'
                      }`}
                    >
                      <img
                        src={url}
                        alt=""
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => fileInputRef.current?.click()}
                    className="p-0 bg-transparent border-0 text-xs font-medium text-madder-400 hover:text-madder-300 cursor-pointer"
                  >
                    Upload Photo
                  </button>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2">
                <div>
                  <label htmlFor="prof-quality" className="block text-xs text-slate-400 mb-1.5">
                    Default Streaming Quality
                  </label>
                  <select
                    id="prof-quality"
                    value={preferredQuality}
                    onChange={(e) => setPreferredQuality(e.target.value as VideoQuality)}
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500 cursor-pointer"
                  >
                    <option value="1080p" className="bg-[#0B0C14]">1080p Full HD</option>
                    <option value="720p" className="bg-[#0B0C14]">720p HD</option>
                    <option value="480p" className="bg-[#0B0C14]">480p Data Saver</option>
                  </select>
                </div>

                <div className="flex items-end pb-2">
                  <label className="inline-flex items-center gap-2.5 cursor-pointer text-sm text-slate-200">
                    <input
                      type="checkbox"
                      checked={autoPlayNext}
                      onChange={(e) => setAutoPlayNext(e.target.checked)}
                      className="w-4 h-4 accent-madder-600 rounded"
                    />
                    <span>Automatically play next episode</span>
                  </label>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-4 border-t border-white/[0.08]">
                <button
                  type="button"
                  onClick={async () => {
                    if (firebaseUser?.email) {
                      await resetPassword(firebaseUser.email);
                      notify('success', 'Password reset email sent to your inbox.');
                    }
                  }}
                  className="p-0 bg-transparent border-0 text-xs font-medium text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  Send Password Reset Email
                </button>

                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                >
                  {saving ? <Loader2 className="w-4 h-4 animate-spin" /> : <Save className="w-4 h-4" />}
                  <span>Save Changes</span>
                </button>
              </div>
            </form>
          </section>
        )}

        {/* Personalized Recommendations Section */}
        <HorizontalRail
          title="Personalized Picks For You"
          subtitle={personalizedRecs.reason}
          items={personalizedRecs.items}
          onOpenDetails={handleOpenDetails}
          onQuickPlay={handleQuickPlay}
          onViewAll={() => onNavigate('/discover')}
        />
      </div>
    </main>
  );
}
