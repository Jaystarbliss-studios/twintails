import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownWideNarrow,
  ArrowLeft,
  ArrowUpNarrowWide,
  Check,
  Download,
  Home,
  Loader2,
  Maximize,
  Minimize,
  Pause,
  Play,
  Search,
  Settings,
  Shield,
  SkipBack,
  SkipForward,
  Subtitles,
  Users,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useLibrary } from '../context/LibraryContext';
import { useOffline } from '../context/OfflineContext';
import { VideoPlayer, type QualityLevelOption } from '../components/VideoPlayer';
import { WatchPartyPanel, type PartyConnectionStatus } from '../components/WatchPartyPanel';
import { downloadEpisodeVideo } from '../utils/episodeDownloader';
import { buildOfflineEpisodeKey } from '../utils/offlineManifestLogic';
import {
  computeRotatedSeekRatio,
  enterLandscapeFullscreen,
  exitLandscapeFullscreen,
  getFullscreenElement,
  isPortraitViewport,
  isTouchMobileViewport,
  shouldUseCssLandscapeRotation,
  unlockScreenOrientation,
} from '../utils/fullscreenLandscape';
import {
  getWatchPartyFromFirestore,
  postWatchPartyMessageToFirestore,
  subscribeWatchPartyMessages,
  subscribeWatchPartyRoom,
  syncWatchPartyRoomToFirestore,
} from '../lib/firestoreService';
import type {
  Anime,
  AudioTrack,
  Episode,
  EpisodeStreamSources,
  PartyChatMessage,
  Season,
  SubtitleLang,
  VideoQuality,
  WatchPartyState,
} from '../types/anime';
import {
  findAdjacentEpisodes,
  formatDuration,
  isEpisodeCompleted,
  normalizeEmbedUrl,
} from '../utils/catalogLogic';
import { PLAYER_SHORTCUT_EVENT } from '../hooks/useKeyboardShortcuts';
import {
  appendMessageIdempotent,
  computeProjectedTime,
  generatePartyCode,
  normalizePartyCode,
  sanitizeChatText,
  sanitizeDisplayName,
  shouldCorrectDrift,
} from '../utils/watchPartyLogic';

interface WatchPageProps {
  slug: string;
  episodeId: string;
  returnTo?: string;
  onGoBack?: (fallbackPath: string) => void;
  onNavigate: (path: string) => void;
}

export function WatchPage({ slug, episodeId, returnTo, onGoBack, onNavigate }: WatchPageProps) {
  const { firebaseUser, profile, isAdmin } = useAuth();
  const {
    getAnimeBySlug,
    fetchOrGetAnimeBySlug,
    loadLiveSeasons,
    isLoadingLiveSeasons,
    getEpisodeById,
    videoSourcesMap,
    getEpisodeProgress,
    recordPlaybackProgress,
    saveVideoSourceOverride,
    notify,
  } = useLibrary();
  const {
    isOnline,
    isInstalled,
    requirePWAForOffline,
    offlineEpisodes,
    getSavedEpisode,
    getActiveDownload,
    saveEpisodeOffline,
    cancelOfflineDownload,
  } = useOffline();

  const [loadingExternal, setLoadingExternal] = useState(false);
  const [providerConfigured, setProviderConfigured] = useState(false);
  const [resolvedProviderSource, setResolvedProviderSource] =
    useState<EpisodeStreamSources | null>(null);

  const savedOfflineForRoute = useMemo(
    () => getSavedEpisode(slug, episodeId),
    [getSavedEpisode, slug, episodeId]
  );

  const catalogAnime = useMemo(() => getAnimeBySlug(slug), [getAnimeBySlug, slug]);

  // Synthesize strictly-typed Anime object from IndexedDB when watching a saved AniList title offline
  const anime = useMemo<Anime | undefined>(() => {
    if (catalogAnime) return catalogAnime;
    const savedForSlug = offlineEpisodes.filter((e) => e.animeSlug === slug);
    const primary = savedOfflineForRoute || savedForSlug[0];
    if (!primary) return undefined;

    const seasonMap = new Map<number, Episode[]>();
    const list = savedForSlug.length > 0 ? savedForSlug : [primary];
    for (const rec of list) {
      const ep: Episode = {
        id: rec.episodeId,
        seasonNumber: rec.seasonNumber,
        episodeNumber: rec.episodeNumber,
        title: rec.episodeTitle || `Episode ${rec.episodeNumber}`,
        description: 'Saved locally on this device for offline viewing.',
        durationSeconds: 1440,
        thumbnail: rec.posterImage,
        airedDate: '',
        sources: {
          sourceType: 'unavailable',
          url1080p: '',
          url720p: '',
          url480p: '',
          embedUrl: '',
          licenseNote: 'Offline local cache',
        },
        subtitles: [],
      };
      const existing = seasonMap.get(rec.seasonNumber) || [];
      if (!existing.some((x) => x.id === ep.id)) {
        existing.push(ep);
        seasonMap.set(rec.seasonNumber, existing);
      }
    }

    const seasons: Season[] = Array.from(seasonMap.entries())
      .sort(([a], [b]) => a - b)
      .map(([seasonNumber, episodes]) => ({
        seasonNumber,
        title: `Season ${seasonNumber}`,
        episodes: episodes.sort((a, b) => a.episodeNumber - b.episodeNumber),
      }));

    return {
      id: primary.animeId,
      slug: primary.animeSlug,
      title: primary.animeTitle,
      alternativeTitle: '',
      synopsis: 'Saved locally on this device for offline viewing.',
      genres: [],
      releaseYear: new Date(primary.downloadedAt).getFullYear(),
      studio: 'Saved Offline',
      director: '',
      communityRating: 0,
      ratingCount: 0,
      popularityScore: 0,
      totalSeasons: seasons.length,
      episodeCount: list.length,
      type: 'TV Series',
      airingStatus: 'Finished Airing',
      contentRating: 'PG-13',
      posterImage: primary.posterImage,
      coverImage: primary.posterImage,
      fallbackPosterImage: primary.posterImage,
      fallbackCoverImage: primary.posterImage,
      collections: [],
      seasons,
      similarIds: [],
      hasSub: true,
      hasDub: list.some((r) => r.audioTrack === 'dub'),
    };
  }, [catalogAnime, offlineEpisodes, savedOfflineForRoute, slug]);

  // Enforce PWA install gate when opening offline playback without installed app
  useEffect(() => {
    const wantsOffline = new URLSearchParams(window.location.search).get('offline') === '1';
    if ((wantsOffline || !isOnline) && !isInstalled) {
      requirePWAForOffline(
        `Install the TwinTails app to watch "${anime?.title || 'this episode'}" offline inside the platform.`
      );
    }
  }, [isOnline, isInstalled, anime?.title, requirePWAForOffline]);

  useEffect(() => {
    if (anime || !isOnline) {
      setLoadingExternal(false);
      return;
    }
    let cancelled = false;
    setLoadingExternal(true);
    void fetchOrGetAnimeBySlug(slug).finally(() => {
      if (!cancelled) setLoadingExternal(false);
    });
    return () => {
      cancelled = true;
    };
  }, [slug, anime, isOnline, fetchOrGetAnimeBySlug]);

  useEffect(() => {
    if (anime && isOnline && catalogAnime) {
      void loadLiveSeasons(anime);
    }
  }, [anime?.id, isOnline, catalogAnime, loadLiveSeasons]);

  const episode = useMemo(
    () =>
      anime
        ? getEpisodeById(anime, episodeId) || anime.seasons[0]?.episodes[0]
        : undefined,
    [anime, episodeId, getEpisodeById]
  );

  const activeSeasonObj = useMemo(
    () =>
      anime
        ? anime.seasons.find((s) => s.seasonNumber === (episode?.seasonNumber ?? 1)) ||
          anime.seasons[0]
        : undefined,
    [anime, episode?.seasonNumber]
  );

  const videoRef = useRef<HTMLVideoElement>(null);
  const playerContainerRef = useRef<HTMLDivElement>(null);
  const hideControlsTimer = useRef<number | null>(null);
  const orientationLockedRef = useRef<boolean>(false);
  const isPlayingRef = useRef<boolean>(false);
  const isScrubbingRef = useRef<boolean>(false);
  const lastPointerTypeRef = useRef<string>('mouse');
  const lastSavedSecRef = useRef<number>(-1);
  const restoredPositionRef = useRef<string | null>(null);

  // Watch Party refs & identity
  const wsRef = useRef<WebSocket | null>(null);
  const isRemoteSyncRef = useRef<boolean>(false);
  const remoteSyncResetTimerRef = useRef<number | null>(null);
  const partyStateRef = useRef<WatchPartyState | null>(null);
  const autoJoinedCodeRef = useRef<string | null>(null);

  const clientId = useMemo(() => {
    try {
      const existing =
        sessionStorage.getItem('anix_party_client_id') ||
        sessionStorage.getItem('kurohana_party_client_id');
      if (existing) return existing;
      const fresh = `ax-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      sessionStorage.setItem('anix_party_client_id', fresh);
      return fresh;
    } catch {
      return `ax-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    }
  }, []);

  const [partyDisplayName, setPartyDisplayName] = useState<string>(() => {
    try {
      return (
        sessionStorage.getItem('anix_party_name') ||
        sessionStorage.getItem('kurohana_party_name') ||
        profile?.displayName ||
        ''
      );
    } catch {
      return profile?.displayName || '';
    }
  });

  useEffect(() => {
    if (profile?.displayName && !partyDisplayName) {
      setPartyDisplayName(profile.displayName);
    }
  }, [profile?.displayName]);

  const [sidebarTab, setSidebarTab] = useState<'episodes' | 'party'>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('party') ? 'party' : 'episodes';
  });
  const [partyState, setPartyState] = useState<WatchPartyState | null>(null);
  const [partyStatus, setPartyStatus] = useState<PartyConnectionStatus>('disconnected');
  const [partyError, setPartyError] = useState<string | null>(null);
  const [unreadChatCount, setUnreadChatCount] = useState(0);
  const [partyTransport, setPartyTransport] = useState<'websocket' | 'firestore'>('websocket');
  const [firestoreRoomCode, setFirestoreRoomCode] = useState<string | null>(null);
  const lastFirestorePlaybackStampRef = useRef<string>('');

  const partyActorId =
    partyTransport === 'firestore' && firebaseUser ? firebaseUser.uid : clientId;

  useEffect(() => {
    partyStateRef.current = partyState;
  }, [partyState]);

  const [isPlaying, setIsPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(episode?.durationSeconds || 24);
  const [isScrubbing, setIsScrubbing] = useState(false);
  const [scrubTime, setScrubTime] = useState(0);
  const [selectedSidebarSeason, setSelectedSidebarSeason] = useState<number>(
    episode?.seasonNumber || 1
  );
  const [episodeSearch, setEpisodeSearch] = useState('');
  const [episodeSortOrder, setEpisodeSortOrder] = useState<'asc' | 'desc'>('asc');
  const [sidebarRangeIndex, setSidebarRangeIndex] = useState(0);
  const [isDownloadingEpisode, setIsDownloadingEpisode] = useState(false);
  const [downloadPct, setDownloadPct] = useState<number | null>(null);
  const downloadAbortRef = useRef<AbortController | null>(null);
  const [volume, setVolume] = useState(0.85);
  const [isMuted, setIsMuted] = useState(false);
  const [playbackRate, setPlaybackRate] = useState(1);
  const [quality, setQuality] = useState<VideoQuality>(profile?.preferredQuality || '1080p');
  const [streamQuality, setStreamQuality] = useState<string>('auto');
  const [streamQualityOptions, setStreamQualityOptions] = useState<QualityLevelOption[]>([]);
  const [streamSubtitleText, setStreamSubtitleText] = useState<string>('');
  const [audioTrack, setAudioTrack] = useState<AudioTrack>(() => {
    const paramAudio = new URLSearchParams(window.location.search).get('audio');
    if (paramAudio === 'dub' || paramAudio === 'sub') return paramAudio;
    try {
      const saved = localStorage.getItem('anix_preferred_audio');
      if (saved === 'dub' || saved === 'sub') return saved;
    } catch {
      // ignore
    }
    return 'sub';
  });
  const [subtitleLang, setSubtitleLang] = useState<SubtitleLang>('en');
  const [autoNext, setAutoNext] = useState(profile?.autoPlayNext ?? true);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [pseudoFullscreen, setPseudoFullscreen] = useState(false);
  const [cssLandscapeRotated, setCssLandscapeRotated] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [nextCountdown, setNextCountdown] = useState<number | null>(null);
  const [videoLoadFailed, setVideoLoadFailed] = useState(false);

  // Admin Source Manager Modal State
  const [adminModalOpen, setAdminModalOpen] = useState(false);
  const [adminSourceForm, setAdminSourceForm] = useState<EpisodeStreamSources>({
    sourceType: 'mp4',
    url1080p: '',
    url720p: '',
    url480p: '',
    embedUrl: '',
    dubUrl1080p: '',
    dubUrl720p: '',
    dubUrl480p: '',
    dubEmbedUrl: '',
    licenseNote: '',
  });
  const [savingSource, setSavingSource] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetch('/api/stream/provider-status')
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { licensedStreamProviderConfigured?: boolean } | null) => {
        if (!cancelled && data?.licensedStreamProviderConfigured) {
          setProviderConfigured(true);
        }
      })
      .catch(() => {
        // ignore status check errors
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const firestoreOrBundledSource = useMemo(() => {
    if (!anime || !episode) return null;
    return videoSourcesMap[`${anime.id}__${episode.id}`] || episode.sources;
  }, [anime, episode, videoSourcesMap]);

  useEffect(() => {
    setResolvedProviderSource(null);
    if (
      !providerConfigured ||
      !anime ||
      !episode ||
      !firestoreOrBundledSource ||
      firestoreOrBundledSource.sourceType !== 'unavailable'
    ) {
      return;
    }
    let cancelled = false;
    const sp = new URLSearchParams({
      animeId: anime.id,
      slug: anime.slug,
      season: String(episode.seasonNumber),
      episode: String(episode.episodeNumber),
      audio: audioTrack,
    });
    if (anime.anilistId) sp.set('anilistId', String(anime.anilistId));
    fetch(`/api/stream/resolve?${sp.toString()}`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { available?: boolean; source?: EpisodeStreamSources } | null) => {
        if (!cancelled && data?.available && data.source) {
          setResolvedProviderSource(data.source);
        }
      })
      .catch(() => {
        // ignore transient errors
      });
    return () => {
      cancelled = true;
    };
  }, [providerConfigured, anime, episode, firestoreOrBundledSource, audioTrack]);

  const effectiveSource = useMemo(() => {
    if (!firestoreOrBundledSource) return null;
    if (firestoreOrBundledSource.sourceType !== 'unavailable') return firestoreOrBundledSource;
    return resolvedProviderSource || firestoreOrBundledSource;
  }, [firestoreOrBundledSource, resolvedProviderSource]);

  useEffect(() => {
    if (effectiveSource) {
      setAdminSourceForm({
        ...effectiveSource,
        dubUrl1080p: effectiveSource.dubUrl1080p || '',
        dubUrl720p: effectiveSource.dubUrl720p || '',
        dubUrl480p: effectiveSource.dubUrl480p || '',
        dubEmbedUrl: effectiveSource.dubEmbedUrl || '',
      });
    }
  }, [effectiveSource]);

  const adjacent = useMemo(
    () => (anime && episode ? findAdjacentEpisodes(anime, episode.id) : { previous: null, next: null, current: null }),
    [anime, episode]
  );

  const hasDubStream = useMemo(() => {
    if (!effectiveSource) return false;
    if (effectiveSource.sourceType === 'unavailable' || videoLoadFailed) {
      return true;
    }
    if (effectiveSource.sourceType === 'mp4') {
      return Boolean(
        effectiveSource.dubUrl1080p ||
          effectiveSource.dubUrl720p ||
          effectiveSource.dubUrl480p
      );
    }
    if (effectiveSource.sourceType === 'embed') {
      return Boolean(effectiveSource.dubEmbedUrl);
    }
    return false;
  }, [effectiveSource, videoLoadFailed]);

  const resolvedAudioTrack: AudioTrack =
    audioTrack === 'dub' && hasDubStream ? 'dub' : 'sub';

  // Resolve active video URL based on chosen audio track & quality
  const activeVideoUrl = useMemo(() => {
    if (!effectiveSource || effectiveSource.sourceType !== 'mp4') return '';
    if (resolvedAudioTrack === 'dub') {
      if (quality === '1080p')
        return effectiveSource.dubUrl1080p || effectiveSource.dubUrl720p || effectiveSource.dubUrl480p || '';
      if (quality === '720p')
        return effectiveSource.dubUrl720p || effectiveSource.dubUrl1080p || effectiveSource.dubUrl480p || '';
      return effectiveSource.dubUrl480p || effectiveSource.dubUrl720p || effectiveSource.dubUrl1080p || '';
    }
    if (quality === '1080p') return effectiveSource.url1080p || effectiveSource.url720p || effectiveSource.url480p;
    if (quality === '720p') return effectiveSource.url720p || effectiveSource.url1080p || effectiveSource.url480p;
    return effectiveSource.url480p || effectiveSource.url720p || effectiveSource.url1080p;
  }, [effectiveSource, quality, resolvedAudioTrack]);

  const activeEmbedUrl = useMemo(() => {
    if (!effectiveSource || effectiveSource.sourceType !== 'embed') return '';
    const raw =
      resolvedAudioTrack === 'dub' && effectiveSource.dubEmbedUrl
        ? effectiveSource.dubEmbedUrl
        : effectiveSource.embedUrl;
    return normalizeEmbedUrl(raw);
  }, [effectiveSource, resolvedAudioTrack]);

  // Reset state when episode changes
  useEffect(() => {
    setIsPlaying(false);
    setNextCountdown(null);
    setVideoLoadFailed(false);
    lastSavedSecRef.current = -1;
    restoredPositionRef.current = null;
    if (episode) {
      const saved = anime ? getEpisodeProgress(anime.id, episode.id) : undefined;
      setCurrentTime(saved && !saved.completed ? saved.positionSeconds : 0);
      setDuration(episode.durationSeconds);
    }
  }, [anime?.id, episode?.id]);

  // Persist watch progress helper (skipped when offline to avoid stressing Firestore)
  const persistProgress = useCallback(
    (pos: number, dur: number) => {
      if (!anime || !episode || dur <= 0 || !isOnline) return;
      const completed = isEpisodeCompleted(pos, dur);
      void recordPlaybackProgress({
        animeId: anime.id,
        episodeId: episode.id,
        episodeNumber: episode.episodeNumber,
        episodeTitle: episode.title,
        positionSeconds: pos,
        durationSeconds: dur,
        completed,
      });
    },
    [anime, episode, isOnline, recordPlaybackProgress]
  );

  // Sync Auto-Next Countdown handled below after navigateWithParty

  isPlayingRef.current = isPlaying;
  isScrubbingRef.current = isScrubbing;

  const clearHideControlsTimer = useCallback(() => {
    if (hideControlsTimer.current !== null) {
      window.clearTimeout(hideControlsTimer.current);
      hideControlsTimer.current = null;
    }
  }, []);

  const scheduleHideControls = useCallback(
    (delayMs = 3000) => {
      clearHideControlsTimer();
      if (!isPlayingRef.current || isScrubbingRef.current) return;
      hideControlsTimer.current = window.setTimeout(() => {
        if (isPlayingRef.current && !isScrubbingRef.current) {
          setControlsVisible(false);
        }
      }, delayMs);
    },
    [clearHideControlsTimer]
  );

  const revealControls = useCallback(() => {
    setControlsVisible(true);
    scheduleHideControls(3000);
  }, [scheduleHideControls]);

  // Automatically hide controls after 3s whenever playing (especially in mobile/desktop fullscreen)
  useEffect(() => {
    if (!isPlaying || isScrubbing) {
      clearHideControlsTimer();
      setControlsVisible(true);
      return;
    }
    scheduleHideControls(3000);
    return () => clearHideControlsTimer();
  }, [isPlaying, isFullscreen, isScrubbing, clearHideControlsTimer, scheduleHideControls]);

  // Fullscreen, orientation, and resize synchronization
  useEffect(() => {
    const syncFullscreenAndOrientation = () => {
      const nativeFs = Boolean(getFullscreenElement());
      const active = nativeFs || pseudoFullscreen;
      setIsFullscreen(active);

      if (!active) {
        orientationLockedRef.current = false;
        setCssLandscapeRotated(false);
        unlockScreenOrientation();
        return;
      }

      setCssLandscapeRotated(
        shouldUseCssLandscapeRotation({
          isFullscreen: active,
          isMobile: isTouchMobileViewport(),
          isPortrait: isPortraitViewport(),
          orientationLocked: orientationLockedRef.current,
        })
      );
    };

    const handleEscapeKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && pseudoFullscreen) {
        setPseudoFullscreen(false);
        setIsFullscreen(false);
        setCssLandscapeRotated(false);
        orientationLockedRef.current = false;
        void exitLandscapeFullscreen();
      }
    };

    document.addEventListener('fullscreenchange', syncFullscreenAndOrientation);
    document.addEventListener('webkitfullscreenchange', syncFullscreenAndOrientation);
    window.addEventListener('resize', syncFullscreenAndOrientation);
    window.addEventListener('orientationchange', syncFullscreenAndOrientation);
    window.addEventListener('keydown', handleEscapeKey);

    return () => {
      document.removeEventListener('fullscreenchange', syncFullscreenAndOrientation);
      document.removeEventListener('webkitfullscreenchange', syncFullscreenAndOrientation);
      window.removeEventListener('resize', syncFullscreenAndOrientation);
      window.removeEventListener('orientationchange', syncFullscreenAndOrientation);
      window.removeEventListener('keydown', handleEscapeKey);
    };
  }, [pseudoFullscreen]);

  // Lock page scroll while pseudo-landscape fullscreen is active (e.g., iOS Safari)
  useEffect(() => {
    if (!pseudoFullscreen) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prevOverflow;
    };
  }, [pseudoFullscreen]);

  // Clean up timers & screen orientation lock on unmount
  useEffect(() => {
    return () => {
      clearHideControlsTimer();
      unlockScreenOrientation();
    };
  }, [clearHideControlsTimer]);

  const togglePlay = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) {
      void v.play().catch(() => {});
    } else {
      v.pause();
    }
  }, []);

  const handlePlayerSurfaceTap = useCallback(
    (isTouch: boolean) => {
      if (isTouch || isFullscreen) {
        if (!isPlayingRef.current) {
          togglePlay();
          return;
        }
        if (!controlsVisible) {
          revealControls();
        } else {
          clearHideControlsTimer();
          setControlsVisible(false);
        }
        return;
      }
      togglePlay();
      revealControls();
    },
    [isFullscreen, controlsVisible, togglePlay, revealControls, clearHideControlsTimer]
  );

  const toggleMute = useCallback(() => {
    const v = videoRef.current;
    if (!v) return;
    v.muted = !v.muted;
    setIsMuted(v.muted);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const container = playerContainerRef.current;
    if (!container) return;

    if (!isFullscreen && !getFullscreenElement()) {
      const result = await enterLandscapeFullscreen(container);
      orientationLockedRef.current = result.orientationLocked;
      setPseudoFullscreen(result.mode === 'pseudo-landscape');
      setIsFullscreen(result.active);
      setCssLandscapeRotated(result.needsCssRotation);
      revealControls();
    } else {
      setPseudoFullscreen(false);
      setIsFullscreen(false);
      setCssLandscapeRotated(false);
      orientationLockedRef.current = false;
      await exitLandscapeFullscreen();
      revealControls();
    }
  }, [isFullscreen, revealControls]);

  const seekFromPointer = useCallback(
    (clientX: number, clientY: number, targetEl: HTMLElement) => {
      if (duration <= 0) return;
      const rect = targetEl.getBoundingClientRect();
      const ratio = computeRotatedSeekRatio({
        clientX,
        clientY,
        rect,
        isCssRotated: cssLandscapeRotated,
      });
      const clamped = Math.max(0, Math.min(duration, ratio * duration));
      setScrubTime(clamped);
      setCurrentTime(clamped);
      if (videoRef.current && Number.isFinite(clamped)) {
        try {
          videoRef.current.currentTime = clamped;
        } catch {
          // ignore if metadata not yet seekable
        }
      }
    },
    [duration, cssLandscapeRotated]
  );

  useEffect(() => {
    const handlePlayerShortcut = (e: CustomEvent<{ command: string }>) => {
      const v = videoRef.current;
      const cmd = e.detail?.command;
      if (cmd === 'toggle_play') {
        togglePlay();
      } else if (cmd === 'seek_back') {
        if (v) v.currentTime = Math.max(0, v.currentTime - 10);
      } else if (cmd === 'seek_forward') {
        if (v) v.currentTime = Math.min(v.duration || duration, v.currentTime + 10);
      } else if (cmd === 'toggle_mute') {
        toggleMute();
      } else if (cmd === 'toggle_fullscreen') {
        void toggleFullscreen();
      }
    };

    window.addEventListener(PLAYER_SHORTCUT_EVENT as any, handlePlayerShortcut);
    return () => window.removeEventListener(PLAYER_SHORTCUT_EVENT as any, handlePlayerShortcut);
  }, [togglePlay, toggleMute, toggleFullscreen, duration]);

  const handleQualityChange = (newQuality: string) => {
    if (effectiveSource?.sourceType === 'unavailable' || videoLoadFailed) {
      setStreamQuality(newQuality);
      return;
    }
    const v = videoRef.current;
    const savedTime = v ? v.currentTime : currentTime;
    const wasPlaying = v ? !v.paused : isPlaying;
    setQuality(newQuality as VideoQuality);
    window.setTimeout(() => {
      if (videoRef.current) {
        try {
          videoRef.current.currentTime = savedTime;
        } catch {
          // ignore if not seekable yet
        }
        videoRef.current.playbackRate = playbackRate;
        if (wasPlaying) void videoRef.current.play().catch(() => {});
      }
    }, 60);
  };

  const handleAudioTrackChange = (nextTrack: AudioTrack) => {
    if (nextTrack === 'dub' && !hasDubStream) return;
    if (nextTrack === resolvedAudioTrack) return;
    const v = videoRef.current;
    const savedTime = v ? v.currentTime : currentTime;
    const wasPlaying = v ? !v.paused : isPlaying;

    setAudioTrack(nextTrack);
    try {
      localStorage.setItem('anix_preferred_audio', nextTrack);
    } catch {
      // ignore
    }

    if (nextTrack === 'sub' && subtitleLang === 'off') {
      setSubtitleLang('en');
    }

    window.setTimeout(() => {
      if (videoRef.current) {
        videoRef.current.currentTime = savedTime;
        videoRef.current.playbackRate = playbackRate;
        if (wasPlaying) void videoRef.current.play().catch(() => {});
      }
    }, 60);
  };

  const handleSpeedChange = (speed: number) => {
    setPlaybackRate(speed);
    if (videoRef.current) {
      videoRef.current.playbackRate = speed;
    }
  };

  // Active subtitle cue
  const activeSubtitleText = useMemo(() => {
    if (subtitleLang === 'off') return '';
    if (streamSubtitleText) return streamSubtitleText;
    if (!episode) return '';
    const cue = episode.subtitles.find((c) => currentTime >= c.start && currentTime <= c.end);
    if (!cue) return '';
    return cue[subtitleLang];
  }, [episode, subtitleLang, currentTime, streamSubtitleText]);

  const navigateWithParty = useCallback(
    (targetAnimeSlug: string, targetEpisodeId: string) => {
      const activeCode = partyStateRef.current?.roomCode;
      const suffix = activeCode ? `?party=${encodeURIComponent(activeCode)}` : '';
      onNavigate(`/watch/${targetAnimeSlug}/${targetEpisodeId}${suffix}`);
    },
    [onNavigate]
  );

  const applyRemotePlayback = useCallback(
    (state: WatchPartyState, forceSeek = false) => {
      if (state.animeSlug && state.episodeId) {
        if (state.animeSlug !== slug || state.episodeId !== episodeId) {
          onNavigate(`/watch/${state.animeSlug}/${state.episodeId}?party=${encodeURIComponent(state.roomCode)}`);
          return;
        }
      }

      const v = videoRef.current;
      if (!v) return;

      isRemoteSyncRef.current = true;
      if (remoteSyncResetTimerRef.current) {
        window.clearTimeout(remoteSyncResetTimerRef.current);
      }

      const projected = computeProjectedTime({
        positionSeconds: state.positionSeconds,
        isPlaying: state.isPlaying,
        playbackRate: state.playbackRate,
        updatedAt: state.updatedAt,
      });

      if (Math.abs(v.playbackRate - state.playbackRate) > 0.01) {
        v.playbackRate = state.playbackRate;
        setPlaybackRate(state.playbackRate);
      }

      if (forceSeek || shouldCorrectDrift(v.currentTime, projected, 1.25)) {
        const target = v.duration && Number.isFinite(v.duration) ? Math.min(v.duration, projected) : projected;
        v.currentTime = target;
        setCurrentTime(target);
      }

      if (state.isPlaying && v.paused) {
        v.play()
          .then(() => setIsPlaying(true))
          .catch(() => {
            // Browser autoplay policy may block unmuted play before interaction
            v.muted = true;
            setIsMuted(true);
            void v.play().then(() => setIsPlaying(true)).catch(() => {});
            notify('info', 'Party playback synced (muted — unmute when ready).');
          });
      } else if (!state.isPlaying && !v.paused) {
        v.pause();
        setIsPlaying(false);
      }

      remoteSyncResetTimerRef.current = window.setTimeout(() => {
        isRemoteSyncRef.current = false;
      }, 350);
    },
    [slug, episodeId, onNavigate, notify]
  );

  const sendWsPacket = useCallback((payload: Record<string, unknown>) => {
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }, []);

  const canControlPartyPlayback = useMemo(() => {
    if (!partyState) return true;
    return !partyState.hostOnlyControls || partyState.hostClientId === partyActorId;
  }, [partyState, partyActorId]);

  const emitPartyPlayback = useCallback(
    (
      action: 'play' | 'pause' | 'seek' | 'rate' | 'episode' | 'heartbeat',
      overrides?: {
        positionSeconds?: number;
        isPlaying?: boolean;
        playbackRate?: number;
        animeSlug?: string;
        episodeId?: string;
        episodeTitle?: string;
      }
    ) => {
      const currentParty = partyStateRef.current;
      if (!currentParty || isRemoteSyncRef.current) return;
      if (currentParty.hostOnlyControls && currentParty.hostClientId !== partyActorId) return;

      const v = videoRef.current;
      const pos = overrides?.positionSeconds ?? v?.currentTime ?? currentTime;
      const playing = overrides?.isPlaying ?? (v ? !v.paused : isPlaying);
      const rate = overrides?.playbackRate ?? v?.playbackRate ?? playbackRate;
      const targetSlug = overrides?.animeSlug ?? slug;
      const targetEpisodeId = overrides?.episodeId ?? episodeId;

      if (partyTransport === 'websocket') {
        sendWsPacket({
          type: 'party:playback',
          roomCode: currentParty.roomCode,
          clientId: partyActorId,
          action,
          positionSeconds: pos,
          isPlaying: playing,
          playbackRate: rate,
          animeSlug: targetSlug,
          episodeId: targetEpisodeId,
          episodeTitle: overrides?.episodeTitle,
        });
      }

      if (firebaseUser && action !== 'heartbeat') {
        void syncWatchPartyRoomToFirestore({
          roomCode: currentParty.roomCode,
          hostUid: firebaseUser.uid,
          hostName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
          animeSlug: targetSlug,
          episodeId: targetEpisodeId,
          isPlaying: playing,
          positionSeconds: pos,
          playbackRate: rate,
        }).catch(() => {});
      }
    },
    [
      partyActorId,
      partyTransport,
      currentTime,
      isPlaying,
      playbackRate,
      slug,
      episodeId,
      sendWsPacket,
      firebaseUser,
      partyDisplayName,
      profile?.displayName,
    ]
  );

  // Detect transport (Node WebSocket vs Vercel serverless Firestore) and connect Watch Party
  useEffect(() => {
    let active = true;
    let reconnectTimer: number | null = null;
    let everOpened = false;

    const connectWebSocket = () => {
      if (!active) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const wsUrl = `${proto}//${window.location.host}/ws/party`;
      setPartyStatus('connecting');
      const ws = new WebSocket(wsUrl);
      wsRef.current = ws;

      ws.onopen = () => {
        if (!active) return;
        everOpened = true;
        setPartyTransport('websocket');
        setPartyStatus('connected');
        setPartyError(null);

        const activeRoom = partyStateRef.current?.roomCode;
        const urlCode = normalizePartyCode(
          new URLSearchParams(window.location.search).get('party') || ''
        );
        const codeToJoin = activeRoom || (autoJoinedCodeRef.current !== urlCode ? urlCode : null);

        if (codeToJoin) {
          autoJoinedCodeRef.current = codeToJoin;
          ws.send(
            JSON.stringify({
              type: 'party:join',
              roomCode: codeToJoin,
              clientId,
              uid: firebaseUser?.uid,
              displayName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
              photoURL: profile?.photoURL || '',
            })
          );
        }
      };

      ws.onmessage = (event) => {
        if (!active) return;
        let data: Record<string, unknown>;
        try {
          data = JSON.parse(String(event.data)) as Record<string, unknown>;
        } catch {
          return;
        }

        const msgType = String(data.type || '');
        if (msgType === 'party:state') {
          const nextState = data.state as WatchPartyState;
          setPartyState(nextState);
          setPartyError(null);
          setSidebarTab('party');

          const currentUrl = new URL(window.location.href);
          if (currentUrl.searchParams.get('party') !== nextState.roomCode) {
            currentUrl.searchParams.set('party', nextState.roomCode);
            window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
          }

          if (nextState.hostClientId !== clientId || autoJoinedCodeRef.current === nextState.roomCode) {
            applyRemotePlayback(nextState, true);
          }
          return;
        }

        if (msgType === 'party:playback') {
          const nextState = data.state as WatchPartyState;
          const actorClientId = String(data.actorClientId || '');
          const action = String(data.action || '');
          setPartyState(nextState);
          if (actorClientId !== clientId) {
            applyRemotePlayback(nextState, action === 'seek' || action === 'episode');
          }
          return;
        }

        if (msgType === 'party:chat') {
          const incomingMsg = data.message as PartyChatMessage;
          setPartyState((prev) =>
            prev
              ? { ...prev, messages: appendMessageIdempotent(prev.messages, incomingMsg) }
              : prev
          );
          if (incomingMsg.kind === 'chat' && incomingMsg.clientId !== clientId) {
            setSidebarTab((currentTab) => {
              if (currentTab !== 'party') {
                setUnreadChatCount((c) => c + 1);
              }
              return currentTab;
            });
          }
          return;
        }

        if (msgType === 'party:left') {
          setPartyState(null);
          const currentUrl = new URL(window.location.href);
          currentUrl.searchParams.delete('party');
          window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
          return;
        }

        if (msgType === 'party:error') {
          const errMsg = String(data.message || 'Watch party error.');
          setPartyError(errMsg);
        }
      };

      ws.onclose = () => {
        if (!active) return;
        if (!everOpened) {
          // Graceful fallback to Firestore transport when WebSocket server is unavailable
          setPartyTransport('firestore');
          setPartyStatus('connected');
          return;
        }
        setPartyStatus('disconnected');
        if (partyStateRef.current) {
          reconnectTimer = window.setTimeout(connectWebSocket, 2000);
        }
      };
    };

    fetch('/api/health')
      .then((res) => (res.ok ? res.json() : null))
      .then((health: { mode?: string } | null) => {
        if (!active) return;
        if (health?.mode === 'serverless') {
          setPartyTransport('firestore');
          setPartyStatus('connected');
          const urlCode = normalizePartyCode(
            new URLSearchParams(window.location.search).get('party') || ''
          );
          if (urlCode && autoJoinedCodeRef.current !== urlCode) {
            autoJoinedCodeRef.current = urlCode;
            setFirestoreRoomCode(urlCode);
          }
          return;
        }
        connectWebSocket();
      })
      .catch(() => {
        if (!active) return;
        setPartyTransport('firestore');
        setPartyStatus('connected');
      });

    return () => {
      active = false;
      if (reconnectTimer) window.clearTimeout(reconnectTimer);
      if (remoteSyncResetTimerRef.current) window.clearTimeout(remoteSyncResetTimerRef.current);
      if (wsRef.current) {
        wsRef.current.close();
        wsRef.current = null;
      }
    };
  }, [clientId]);

  // Firestore realtime Watch Party synchronization when in serverless transport mode
  useEffect(() => {
    if (partyTransport !== 'firestore' || !firestoreRoomCode) return;
    if (!firebaseUser) {
      setPartyError('Sign in with your TwinTails account to join Watch Party #' + firestoreRoomCode + '.');
      return;
    }

    let latestMessages: PartyChatMessage[] = [];
    let latestRoom: WatchPartyState | null = null;

    const rebuildAndSetState = (syncPlayback: boolean) => {
      if (!latestRoom) return;
      const participantMap = new Map<string, WatchPartyState['participants'][number]>();
      participantMap.set(latestRoom.hostClientId, {
        clientId: latestRoom.hostClientId,
        uid: latestRoom.hostClientId,
        displayName: latestRoom.participants[0]?.displayName || 'Host',
        photoURL: '',
        isHost: true,
        joinedAt: 0,
      });
      for (const msg of latestMessages) {
        if (msg.clientId && !participantMap.has(msg.clientId)) {
          participantMap.set(msg.clientId, {
            clientId: msg.clientId,
            uid: msg.uid,
            displayName: msg.senderName,
            photoURL: msg.senderPhoto || '',
            isHost: msg.clientId === latestRoom.hostClientId,
            joinedAt: msg.createdAt,
          });
        }
      }
      if (!participantMap.has(firebaseUser.uid)) {
        participantMap.set(firebaseUser.uid, {
          clientId: firebaseUser.uid,
          uid: firebaseUser.uid,
          displayName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
          photoURL: profile?.photoURL || '',
          isHost: firebaseUser.uid === latestRoom.hostClientId,
          joinedAt: Date.now(),
        });
      }

      const merged: WatchPartyState = {
        ...latestRoom,
        participants: Array.from(participantMap.values()),
        messages: latestMessages,
      };
      setPartyState(merged);
      setPartyError(null);
      setSidebarTab('party');

      if (syncPlayback) {
        const stamp = `${merged.animeSlug}:${merged.episodeId}:${merged.isPlaying}:${Math.round(
          merged.positionSeconds
        )}:${merged.playbackRate}:${merged.updatedAt}`;
        if (stamp !== lastFirestorePlaybackStampRef.current) {
          lastFirestorePlaybackStampRef.current = stamp;
          applyRemotePlayback(merged, true);
        }
      }
    };

    const unsubRoom = subscribeWatchPartyRoom(
      firestoreRoomCode,
      (room) => {
        if (!room) {
          setPartyState(null);
          setFirestoreRoomCode(null);
          setPartyError(`Watch party "${firestoreRoomCode}" has ended or was not found.`);
          return;
        }
        const currentUrl = new URL(window.location.href);
        if (currentUrl.searchParams.get('party') !== room.roomCode) {
          currentUrl.searchParams.set('party', room.roomCode);
          window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
        }
        latestRoom = {
          roomCode: room.roomCode,
          animeSlug: room.animeSlug,
          episodeId: room.episodeId,
          hostClientId: room.hostUid,
          hostOnlyControls: room.hostOnlyControls,
          isPlaying: room.isPlaying,
          positionSeconds: room.positionSeconds,
          playbackRate: room.playbackRate,
          updatedAt: room.updatedAt,
          participants: [
            {
              clientId: room.hostUid,
              uid: room.hostUid,
              displayName: room.hostName,
              photoURL: '',
              isHost: true,
              joinedAt: room.createdAt,
            },
          ],
          messages: latestMessages,
        };
        rebuildAndSetState(true);
      },
      () => {
        setPartyError('Unable to sync watch party room. Check your connection or permissions.');
      }
    );

    const unsubMsgs = subscribeWatchPartyMessages(
      firestoreRoomCode,
      (msgs) => {
        const mapped: PartyChatMessage[] = msgs.map((m) => ({
          id: m.id,
          clientId: m.senderUid,
          uid: m.senderUid,
          senderName: m.senderName,
          senderPhoto: m.senderPhoto,
          text: m.text,
          kind: 'chat',
          createdAt: m.createdAt,
        }));
        const prevCount = latestMessages.length;
        latestMessages = mapped;
        if (mapped.length > prevCount && mapped[mapped.length - 1]?.clientId !== firebaseUser.uid) {
          setSidebarTab((currentTab) => {
            if (currentTab !== 'party') {
              setUnreadChatCount((c) => c + 1);
            }
            return currentTab;
          });
        }
        rebuildAndSetState(false);
      },
      () => {
        // ignore transient chat listener errors
      }
    );

    return () => {
      unsubRoom();
      unsubMsgs();
    };
  }, [partyTransport, firestoreRoomCode, firebaseUser, partyDisplayName, profile?.displayName, profile?.photoURL, applyRemotePlayback]);

  // Host periodic drift heartbeat while playing (WebSocket mode only)
  useEffect(() => {
    if (partyTransport !== 'websocket' || !partyState || partyState.hostClientId !== clientId || !isPlaying) {
      return;
    }
    const interval = window.setInterval(() => {
      emitPartyPlayback('heartbeat');
    }, 4000);
    return () => window.clearInterval(interval);
  }, [partyTransport, partyState, clientId, isPlaying, emitPartyPlayback]);

  const handlePartyDisplayNameChange = (val: string) => {
    setPartyDisplayName(val);
    try {
      sessionStorage.setItem('anix_party_name', val);
    } catch {
      // ignore
    }
  };

  const handleCreateParty = async () => {
    setPartyError(null);
    const v = videoRef.current;
    const name = sanitizeDisplayName(partyDisplayName || profile?.displayName);

    if (partyTransport === 'firestore') {
      if (!firebaseUser) {
        setPartyError('Sign in with your TwinTails account to host or join Watch Parties.');
        return;
      }
      const code = generatePartyCode(6);
      try {
        await syncWatchPartyRoomToFirestore({
          roomCode: code,
          hostUid: firebaseUser.uid,
          hostName: name,
          animeSlug: slug,
          episodeId,
          positionSeconds: v?.currentTime ?? currentTime,
          isPlaying: v ? !v.paused : isPlaying,
          playbackRate: v?.playbackRate ?? playbackRate,
          hostOnlyControls: true,
        });
        setFirestoreRoomCode(code);
      } catch {
        setPartyError('Could not create watch party room. Please try again.');
      }
      return;
    }

    sendWsPacket({
      type: 'party:create',
      clientId,
      uid: firebaseUser?.uid,
      displayName: name,
      photoURL: profile?.photoURL || '',
      animeSlug: slug,
      episodeId,
      positionSeconds: v?.currentTime ?? currentTime,
      isPlaying: v ? !v.paused : isPlaying,
      playbackRate: v?.playbackRate ?? playbackRate,
    });
  };

  const handleJoinParty = async (rawInput: string) => {
    const code = normalizePartyCode(rawInput);
    if (!code) {
      setPartyError('Enter a valid 4–16 character room code or invite link.');
      return;
    }
    setPartyError(null);
    autoJoinedCodeRef.current = code;

    if (partyTransport === 'firestore') {
      if (!firebaseUser) {
        setPartyError('Sign in with your TwinTails account to join Watch Parties.');
        return;
      }
      try {
        const room = await getWatchPartyFromFirestore(code);
        if (!room) {
          setPartyError(`Watch party "${code}" was not found or has ended.`);
          return;
        }
        setFirestoreRoomCode(code);
      } catch {
        setPartyError('Could not look up that watch party room.');
      }
      return;
    }

    sendWsPacket({
      type: 'party:join',
      roomCode: code,
      clientId,
      uid: firebaseUser?.uid,
      displayName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
      photoURL: profile?.photoURL || '',
    });
  };

  const handleLeaveParty = () => {
    if (partyTransport === 'websocket') {
      sendWsPacket({ type: 'party:leave', clientId });
    }
    setFirestoreRoomCode(null);
    setPartyState(null);
    setPartyError(null);
    autoJoinedCodeRef.current = null;
    const currentUrl = new URL(window.location.href);
    currentUrl.searchParams.delete('party');
    window.history.replaceState({}, '', `${currentUrl.pathname}${currentUrl.search}`);
  };

  const handleToggleHostOnly = (hostOnly: boolean) => {
    if (!partyState) return;
    if (partyTransport === 'firestore') {
      if (!firebaseUser) return;
      void syncWatchPartyRoomToFirestore({
        roomCode: partyState.roomCode,
        hostUid: firebaseUser.uid,
        hostName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
        animeSlug: partyState.animeSlug,
        episodeId: partyState.episodeId,
        isPlaying: partyState.isPlaying,
        positionSeconds: partyState.positionSeconds,
        playbackRate: partyState.playbackRate,
        hostOnlyControls: hostOnly,
      }).catch(() => {});
      return;
    }
    sendWsPacket({
      type: 'party:settings',
      roomCode: partyState.roomCode,
      clientId,
      hostOnlyControls: hostOnly,
    });
  };

  const handleSyncNow = () => {
    if (!partyState) return;
    applyRemotePlayback(partyState, true);
    notify('info', 'Synced playback with room.');
  };

  const handleSendChat = (text: string) => {
    if (!partyState) return;
    const clean = sanitizeChatText(text);
    if (!clean) return;
    const msgId = `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (partyTransport === 'websocket') {
      sendWsPacket({
        type: 'party:chat',
        roomCode: partyState.roomCode,
        clientId,
        id: msgId,
        text: clean,
      });
    }
    if (firebaseUser) {
      void postWatchPartyMessageToFirestore({
        roomCode: partyState.roomCode,
        messageId: msgId,
        senderUid: firebaseUser.uid,
        senderName: sanitizeDisplayName(partyDisplayName || profile?.displayName),
        senderPhoto: profile?.photoURL || '',
        text: clean,
      }).catch(() => {});
    }
  };

  // Sync Auto-Next Countdown when episode ends
  useEffect(() => {
    if (nextCountdown === null) return;
    if (nextCountdown <= 0) {
      if (adjacent.next && anime) {
        if (partyStateRef.current && canControlPartyPlayback) {
          emitPartyPlayback('episode', {
            animeSlug: anime.slug,
            episodeId: adjacent.next.id,
            episodeTitle: adjacent.next.title,
            positionSeconds: 0,
            isPlaying: false,
          });
        }
        navigateWithParty(anime.slug, adjacent.next.id);
      }
      setNextCountdown(null);
      return;
    }
    const t = window.setTimeout(() => setNextCountdown((c) => (c !== null ? c - 1 : null)), 1000);
    return () => window.clearTimeout(t);
  }, [nextCountdown, adjacent.next, anime, canControlPartyPlayback, emitPartyPlayback, navigateWithParty]);

  // Sync sidebar season selection when switching playing episodes
  useEffect(() => {
    if (episode?.seasonNumber) {
      setSelectedSidebarSeason(episode.seasonNumber);
    }
  }, [episode?.seasonNumber, anime?.id]);

  useEffect(() => {
    setSidebarRangeIndex(0);
  }, [selectedSidebarSeason, episodeSortOrder, anime?.id]);

  useEffect(() => {
    return () => {
      downloadAbortRef.current?.abort();
    };
  }, []);

  const sidebarSeasonObj = useMemo(
    () =>
      anime
        ? anime.seasons.find((s) => s.seasonNumber === selectedSidebarSeason) || anime.seasons[0]
        : undefined,
    [anime, selectedSidebarSeason]
  );

  const filteredSidebarEpisodes = useMemo(() => {
    const base = sidebarSeasonObj?.episodes ? [...sidebarSeasonObj.episodes] : [];
    const query = episodeSearch.trim().toLowerCase();
    const matched = query
      ? base.filter((ep) => {
          const epStr = String(ep.episodeNumber);
          return (
            epStr === query ||
            epStr.includes(query) ||
            `ep ${epStr}`.includes(query) ||
            `episode ${epStr}`.includes(query) ||
            ep.title.toLowerCase().includes(query)
          );
        })
      : base;

    matched.sort((a, b) =>
      episodeSortOrder === 'asc'
        ? a.episodeNumber - b.episodeNumber
        : b.episodeNumber - a.episodeNumber
    );
    return matched;
  }, [sidebarSeasonObj, episodeSearch, episodeSortOrder]);

  const SIDEBAR_PAGE_SIZE = 100;
  const sidebarEpisodeRanges = useMemo(() => {
    if (episodeSearch.trim() || filteredSidebarEpisodes.length <= SIDEBAR_PAGE_SIZE) {
      return [];
    }
    const ranges: Array<{ label: string; startIdx: number; endIdx: number }> = [];
    for (let i = 0; i < filteredSidebarEpisodes.length; i += SIDEBAR_PAGE_SIZE) {
      const slice = filteredSidebarEpisodes.slice(i, i + SIDEBAR_PAGE_SIZE);
      ranges.push({
        label: `${slice[0].episodeNumber}–${slice[slice.length - 1].episodeNumber}`,
        startIdx: i,
        endIdx: i + slice.length,
      });
    }
    return ranges;
  }, [filteredSidebarEpisodes, episodeSearch]);

  const visibleSidebarEpisodes = useMemo(() => {
    if (sidebarEpisodeRanges.length === 0) return filteredSidebarEpisodes;
    const safeIdx = Math.min(sidebarRangeIndex, sidebarEpisodeRanges.length - 1);
    const r = sidebarEpisodeRanges[safeIdx];
    return filteredSidebarEpisodes.slice(r.startIdx, r.endIdx);
  }, [filteredSidebarEpisodes, sidebarEpisodeRanges, sidebarRangeIndex]);

  const loadingLiveSeasons = anime ? isLoadingLiveSeasons(anime.id) : false;

  if ((!anime && loadingExternal) || (anime && !episode && loadingLiveSeasons)) {
    return (
      <main className="min-h-screen bg-[#07070B] pt-28 pb-16 px-4 flex items-center justify-center">
        <div className="text-center space-y-3">
          <Loader2 className="w-9 h-9 text-madder-400 animate-spin mx-auto" />
          <p className="text-sm font-mono text-slate-300">Loading episode...</p>
        </div>
      </main>
    );
  }

  if (!anime || !episode || !effectiveSource) {
    return (
      <main className="min-h-screen bg-[#07070B] pt-28 pb-16 px-4">
        <div className="max-w-xl mx-auto p-6 text-center space-y-4">
          <h1 className="font-display text-2xl font-bold text-white">Episode Not Found</h1>
          <p className="text-sm text-slate-400">
            The requested episode does not exist in this series.
          </p>
          <div className="flex flex-wrap items-center justify-center gap-5">
            <button
              type="button"
              onClick={() => onNavigate(anime ? `/anime/${anime.slug}` : '/browse')}
              className="p-0 bg-transparent border-0 text-sm font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
            >
              Back
            </button>
            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-sm font-semibold text-slate-200 hover:text-white cursor-pointer"
            >
              <Home className="w-4 h-4" />
              <span>Home</span>
            </button>
          </div>
        </div>
      </main>
    );
  }

  const savedProgress = getEpisodeProgress(anime.id, episode.id);
  const displayedTime = isScrubbing ? scrubTime : currentTime;
  const progressPct = duration > 0 ? Math.min(100, (displayedTime / duration) * 100) : 0;

  const offlineEpKey = buildOfflineEpisodeKey(anime.slug, episode.id, resolvedAudioTrack);
  const savedOfflineEpisode = getSavedEpisode(anime.slug, episode.id, resolvedAudioTrack);
  const activeOfflineDl = getActiveDownload(offlineEpKey);

  const handleSaveCurrentEpisodeOffline = async () => {
    if (activeOfflineDl) {
      cancelOfflineDownload(offlineEpKey);
      notify('info', 'Offline download cancelled.');
      return;
    }
    if (savedOfflineEpisode) {
      onNavigate('/downloads');
      return;
    }
    await saveEpisodeOffline({
      animeId: anime.id,
      animeSlug: anime.slug,
      animeTitle: activeSeasonObj?.streamTitle || anime.title,
      anilistId: activeSeasonObj?.anilistId || anime.anilistId,
      posterImage: anime.posterImage || anime.coverImage,
      episodeId: episode.id,
      seasonNumber: activeSeasonObj?.anilistId ? 1 : episode.seasonNumber,
      episodeNumber: episode.episodeNumber,
      episodeTitle: episode.title,
      audioTrack: resolvedAudioTrack,
      quality: streamQuality !== 'auto' ? streamQuality : '720p',
    });
  };

  const handleDownloadCurrentEpisode = async () => {
    if (isDownloadingEpisode) {
      downloadAbortRef.current?.abort();
      setIsDownloadingEpisode(false);
      setDownloadPct(null);
      notify('info', 'Episode download cancelled.');
      return;
    }

    const controller = new AbortController();
    downloadAbortRef.current = controller;
    setIsDownloadingEpisode(true);
    setDownloadPct(null);
    notify('info', `Preparing Season ${episode.seasonNumber} Episode ${episode.episodeNumber} file...`);

    try {
      await downloadEpisodeVideo({
        animeTitle: activeSeasonObj?.streamTitle || anime.title,
        anilistId: activeSeasonObj?.anilistId || anime.anilistId,
        seasonNumber: activeSeasonObj?.anilistId ? 1 : episode.seasonNumber,
        episodeNumber: episode.episodeNumber,
        audioTrack: resolvedAudioTrack,
        quality: streamQuality !== 'auto' ? streamQuality : quality,
        signal: controller.signal,
        onProgress: (pct) => setDownloadPct(pct),
      });
      notify('success', `Episode ${episode.episodeNumber} exported.`);
    } catch (err) {
      if (!controller.signal.aborted) {
        notify(
          'error',
          err instanceof Error ? err.message : 'Unable to export this episode right now.'
        );
      }
    } finally {
      if (downloadAbortRef.current === controller) {
        downloadAbortRef.current = null;
        setIsDownloadingEpisode(false);
        setDownloadPct(null);
      }
    }
  };
  const fallbackBackPath = `/anime/${anime.slug}`;
  const handleBackClick = () => {
    if (onGoBack) {
      onGoBack(fallbackBackPath);
    } else {
      onNavigate(returnTo || fallbackBackPath);
    }
  };

  return (
    <main className="min-h-screen bg-[#07070B] pt-20 pb-24 lg:pb-16">
      <div className="max-w-[1440px] mx-auto px-4 sm:px-8 space-y-8">
        {/* Top Breadcrumb Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={handleBackClick}
              className="inline-flex items-center gap-2 text-sm text-slate-300 hover:text-white transition-colors whitespace-nowrap shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              <span>Back</span>
            </button>

            <span className="text-slate-700 select-none" aria-hidden="true">/</span>

            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 text-sm text-slate-300 hover:text-madder-300 transition-colors whitespace-nowrap shrink-0"
            >
              <Home className="w-4 h-4" />
              <span>Home</span>
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-4">
            <button
              type="button"
              onClick={() => {
                setSidebarTab('party');
                setUnreadChatCount(0);
              }}
              className={`inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold transition-colors cursor-pointer ${
                partyState
                  ? 'text-madder-300'
                  : 'text-slate-200 hover:text-madder-300'
              }`}
            >
              <Users className="w-3.5 h-3.5" />
              <span>
                {partyState
                  ? `Party #${partyState.roomCode} (${partyState.participants.length})`
                  : 'Watch Party'}
              </span>
            </button>
            {effectiveSource.sourceType !== 'unavailable' && !videoLoadFailed && (
              <span
                className="inline-flex items-center p-0 bg-transparent border-0 text-[11px] font-medium text-slate-300 max-w-[240px] truncate"
                title={effectiveSource.licenseNote}
              >
                {effectiveSource.licenseNote || 'Authorized Stream'}
              </span>
            )}
            {isAdmin && (
              <button
                type="button"
                onClick={() => setAdminModalOpen(true)}
                className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-semibold text-madder-300 hover:text-madder-200 cursor-pointer"
              >
                <Shield className="w-3.5 h-3.5" />
                <span>Manage Authorized Source</span>
              </button>
            )}
          </div>
        </div>

        {/* Main Theater Split: Player + Sidebar (Watch Party / Episode Queue) */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-6 items-start">
          {/* Custom Video Player Surface */}
          <div className="xl:col-span-8 space-y-4">
            <div
              ref={playerContainerRef}
              onPointerDown={(e) => {
                lastPointerTypeRef.current = e.pointerType || 'mouse';
                if (controlsVisible) {
                  revealControls();
                }
              }}
              onMouseMove={() => {
                if (lastPointerTypeRef.current !== 'touch') {
                  revealControls();
                }
              }}
              onMouseLeave={() => {
                if (isPlaying && !isScrubbing) {
                  setControlsVisible(false);
                }
              }}
              className={`${
                pseudoFullscreen
                  ? 'fixed inset-0 z-[100] w-screen h-[100dvh] bg-black overflow-hidden select-none'
                  : isFullscreen
                    ? 'relative w-full h-full bg-black overflow-hidden select-none'
                    : 'relative w-full aspect-video rounded-2xl overflow-hidden bg-black border border-white/10 shadow-2xl select-none'
              } ${isFullscreen && isPlaying && !controlsVisible ? 'cursor-none' : ''}`}
            >
              <div
                style={
                  cssLandscapeRotated
                    ? {
                        position: 'fixed',
                        top: '50%',
                        left: '50%',
                        width: '100dvh',
                        height: '100dvw',
                        transform: 'translate(-50%, -50%) rotate(90deg)',
                        transformOrigin: 'center center',
                      }
                    : undefined
                }
                className={
                  cssLandscapeRotated
                    ? 'bg-black overflow-hidden'
                    : 'relative w-full h-full bg-black'
                }
              >
              {effectiveSource.sourceType === 'embed' && activeEmbedUrl ? (
                /* Authorized Streaming Embed */
                <iframe
                  src={activeEmbedUrl}
                  title={`${anime.title} — ${episode.title}`}
                  allow="autoplay; fullscreen; picture-in-picture"
                  allowFullScreen
                  className="w-full h-full border-0"
                />
              ) : (
                /* Unified Cinema Video Player */
                <>
                  {effectiveSource.sourceType === 'unavailable' || videoLoadFailed ? (
                    <VideoPlayer
                      animeSlug={anime.slug}
                      animeTitle={activeSeasonObj?.streamTitle || anime.title}
                      anilistId={activeSeasonObj?.anilistId || anime.anilistId}
                      seasonNumber={activeSeasonObj?.anilistId ? 1 : episode.seasonNumber}
                      episodeNumber={episode.episodeNumber}
                      episodeId={episode.id}
                      poster={episode.thumbnail || anime.coverImage}
                      audioTrack={resolvedAudioTrack}
                      preferredQuality={streamQuality}
                      subtitleLang={subtitleLang}
                      controlsMode="external"
                      fillContainer={isFullscreen}
                      externalVideoRef={videoRef}
                      initialPositionSeconds={
                        savedProgress && !savedProgress.completed ? savedProgress.positionSeconds : 0
                      }
                      isAdmin={isAdmin}
                      onManageSource={() => setAdminModalOpen(true)}
                      onTogglePlay={togglePlay}
                      onSurfaceTap={handlePlayerSurfaceTap}
                      onQualityLevelsChange={setStreamQualityOptions}
                      onSubtitleCueChange={setStreamSubtitleText}
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        if (Number.isFinite(v.duration) && v.duration > 0) {
                          setDuration(v.duration);
                        } else {
                          setDuration(episode.durationSeconds);
                        }
                        v.volume = volume;
                        v.playbackRate = playbackRate;
                        if (partyStateRef.current && partyStateRef.current.episodeId === episode.id) {
                          applyRemotePlayback(partyStateRef.current, true);
                          restoredPositionRef.current = episode.id;
                        }
                      }}
                      onDurationChange={(e) => {
                        const v = e.currentTarget;
                        if (Number.isFinite(v.duration) && v.duration > 0) {
                          setDuration(v.duration);
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (!isScrubbing) {
                          setCurrentTime(v.currentTime);
                        }
                        if (Number.isFinite(v.duration) && v.duration > 0 && Math.abs(v.duration - duration) > 1) {
                          setDuration(v.duration);
                        }
                        const floored = Math.floor(v.currentTime);
                        if (floored > 0 && floored % 4 === 0 && floored !== lastSavedSecRef.current) {
                          lastSavedSecRef.current = floored;
                          persistProgress(v.currentTime, v.duration || episode.durationSeconds);
                        }
                      }}
                      onPlay={(e) => {
                        setIsPlaying(true);
                        setNextCountdown(null);
                        revealControls();
                        emitPartyPlayback('play', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: true,
                        });
                      }}
                      onPause={(e) => {
                        setIsPlaying(false);
                        setControlsVisible(true);
                        persistProgress(
                          e.currentTarget.currentTime,
                          e.currentTarget.duration || episode.durationSeconds
                        );
                        emitPartyPlayback('pause', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: false,
                        });
                      }}
                      onSeeked={(e) => {
                        setCurrentTime(e.currentTarget.currentTime);
                        persistProgress(
                          e.currentTarget.currentTime,
                          e.currentTarget.duration || episode.durationSeconds
                        );
                        emitPartyPlayback('seek', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: !e.currentTarget.paused,
                        });
                      }}
                      onEnded={(e) => {
                        setIsPlaying(false);
                        setControlsVisible(true);
                        const dur = e.currentTarget.duration || episode.durationSeconds;
                        persistProgress(dur, dur);
                        if (autoNext && adjacent.next && canControlPartyPlayback) {
                          setNextCountdown(5);
                        }
                      }}
                    />
                  ) : (
                    <video
                      ref={videoRef}
                      src={activeVideoUrl}
                      poster={episode.thumbnail || anime.coverImage}
                      playsInline
                      preload="metadata"
                      onClick={() => {
                        const isTouch =
                          lastPointerTypeRef.current === 'touch' ||
                          lastPointerTypeRef.current === 'pen' ||
                          isTouchMobileViewport();
                        handlePlayerSurfaceTap(isTouch);
                      }}
                      onLoadedMetadata={(e) => {
                        const v = e.currentTarget;
                        setDuration(v.duration || episode.durationSeconds);
                        v.volume = volume;
                        v.playbackRate = playbackRate;

                        if (partyStateRef.current && partyStateRef.current.episodeId === episode.id) {
                          applyRemotePlayback(partyStateRef.current, true);
                          restoredPositionRef.current = episode.id;
                          return;
                        }

                        // Resume from saved position once per episode load
                        if (
                          restoredPositionRef.current !== episode.id &&
                          savedProgress &&
                          !savedProgress.completed &&
                          savedProgress.positionSeconds > 1 &&
                          savedProgress.positionSeconds < (v.duration || episode.durationSeconds) - 1
                        ) {
                          v.currentTime = savedProgress.positionSeconds;
                          setCurrentTime(savedProgress.positionSeconds);
                        }
                        restoredPositionRef.current = episode.id;
                      }}
                      onDurationChange={(e) => {
                        if (Number.isFinite(e.currentTarget.duration) && e.currentTarget.duration > 0) {
                          setDuration(e.currentTarget.duration);
                        }
                      }}
                      onTimeUpdate={(e) => {
                        const v = e.currentTarget;
                        if (!isScrubbing) {
                          setCurrentTime(v.currentTime);
                        }
                        const floored = Math.floor(v.currentTime);
                        if (
                          floored > 0 &&
                          floored % 4 === 0 &&
                          floored !== lastSavedSecRef.current
                        ) {
                          lastSavedSecRef.current = floored;
                          persistProgress(v.currentTime, v.duration || episode.durationSeconds);
                        }
                      }}
                      onPlay={(e) => {
                        setIsPlaying(true);
                        setNextCountdown(null);
                        revealControls();
                        emitPartyPlayback('play', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: true,
                        });
                      }}
                      onPause={(e) => {
                        setIsPlaying(false);
                        setControlsVisible(true);
                        persistProgress(
                          e.currentTarget.currentTime,
                          e.currentTarget.duration || episode.durationSeconds
                        );
                        emitPartyPlayback('pause', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: false,
                        });
                      }}
                      onSeeked={(e) => {
                        persistProgress(
                          e.currentTarget.currentTime,
                          e.currentTarget.duration || episode.durationSeconds
                        );
                        emitPartyPlayback('seek', {
                          positionSeconds: e.currentTarget.currentTime,
                          isPlaying: !e.currentTarget.paused,
                        });
                      }}
                      onEnded={(e) => {
                        setIsPlaying(false);
                        setControlsVisible(true);
                        const dur = e.currentTarget.duration || episode.durationSeconds;
                        persistProgress(dur, dur);
                        if (autoNext && adjacent.next && canControlPartyPlayback) {
                          setNextCountdown(5);
                        }
                      }}
                      onError={() => setVideoLoadFailed(true)}
                      className="w-full h-full object-contain bg-black cursor-pointer"
                    />
                  )}

                  {/* Rendered Subtitles Overlay */}
                  {activeSubtitleText && (
                    <div className="pointer-events-none absolute inset-x-4 sm:inset-x-6 bottom-24 sm:bottom-20 flex justify-center">
                      <p className="text-white text-xs sm:text-base font-semibold text-center max-w-2xl drop-shadow-[0_2px_6px_rgba(0,0,0,0.95)]">
                        {activeSubtitleText}
                      </p>
                    </div>
                  )}

                  {/* Auto-Next Countdown Overlay */}
                  {nextCountdown !== null && adjacent.next && (
                    <div className="absolute inset-0 bg-black/80 backdrop-blur-sm flex items-center justify-center z-30 p-6">
                      <div className="max-w-sm w-full p-4 text-center space-y-4">
                        <p className="text-xs font-mono text-madder-300">
                          UP NEXT IN {nextCountdown}s
                        </p>
                        <h3 className="font-display text-lg font-semibold text-white">
                          Ep. {adjacent.next.episodeNumber} · {adjacent.next.title}
                        </h3>
                        <div className="flex items-center justify-center gap-5">
                          <button
                            type="button"
                            onClick={() => setNextCountdown(null)}
                            className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
                          >
                            Cancel
                          </button>
                          <button
                            type="button"
                            onClick={() => {
                              if (partyState && canControlPartyPlayback) {
                                emitPartyPlayback('episode', {
                                  animeSlug: anime.slug,
                                  episodeId: adjacent.next!.id,
                                  episodeTitle: adjacent.next!.title,
                                  positionSeconds: 0,
                                  isPlaying: false,
                                });
                              }
                              navigateWithParty(anime.slug, adjacent.next!.id);
                            }}
                            className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                          >
                            Play Now
                          </button>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Fullscreen Top Bar (auto-hides together with bottom controls) */}
                  {isFullscreen && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className={`absolute inset-x-0 top-0 z-20 flex items-center justify-between gap-3 bg-gradient-to-b from-black/90 via-black/45 to-transparent px-4 pt-3 pb-8 transition-opacity duration-300 ${
                        controlsVisible || !isPlaying
                          ? 'opacity-100'
                          : 'opacity-0 pointer-events-none'
                      }`}
                    >
                      <div className="min-w-0">
                        <p className="text-sm font-semibold text-white truncate">
                          {anime.title}
                        </p>
                        <p className="text-xs text-slate-300 truncate">
                          {activeSeasonObj?.title || `Season ${episode.seasonNumber}`} · Ep.{' '}
                          {episode.episodeNumber}
                          {episode.title ? ` — ${episode.title}` : ''}
                        </p>
                      </div>
                      <button
                        type="button"
                        aria-label="Exit fullscreen"
                        onClick={toggleFullscreen}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg bg-white/10 hover:bg-white/20 text-xs font-medium text-white shrink-0 transition-colors cursor-pointer"
                      >
                        <Minimize className="w-4 h-4" />
                        <span>Exit</span>
                      </button>
                    </div>
                  )}

                  {/* Interactive Controls Bar */}
                  <div
                    onClick={(e) => e.stopPropagation()}
                    className={`absolute inset-x-0 bottom-0 z-20 bg-gradient-to-t from-black/95 via-black/70 to-transparent px-3 sm:px-4 pt-10 pb-3 transition-opacity duration-300 ${
                      controlsVisible || !isPlaying ? 'opacity-100' : 'opacity-0 pointer-events-none'
                    }`}
                  >
                    {/* Playback Timeline */}
                    <div className="mb-3 flex items-center gap-3">
                      {cssLandscapeRotated ? (
                        <div
                          role="slider"
                          aria-label="Seek playback timeline"
                          aria-valuemin={0}
                          aria-valuemax={Math.round(duration > 0 ? duration : 1)}
                          aria-valuenow={Math.round(displayedTime)}
                          tabIndex={0}
                          onPointerDown={(e) => {
                            e.stopPropagation();
                            e.currentTarget.setPointerCapture?.(e.pointerId);
                            setIsScrubbing(true);
                            seekFromPointer(e.clientX, e.clientY, e.currentTarget);
                          }}
                          onPointerMove={(e) => {
                            if (!isScrubbingRef.current) return;
                            seekFromPointer(e.clientX, e.clientY, e.currentTarget);
                          }}
                          onPointerUp={(e) => {
                            e.currentTarget.releasePointerCapture?.(e.pointerId);
                            setIsScrubbing(false);
                          }}
                          onPointerCancel={() => setIsScrubbing(false)}
                          className="relative w-full h-6 flex items-center cursor-pointer touch-none"
                        >
                          <div className="w-full h-1.5 rounded-full bg-white/25 overflow-hidden">
                            <div
                              className="h-full bg-madder-500 rounded-full"
                              style={{ width: `${progressPct}%` }}
                            />
                          </div>
                          <span
                            className="absolute top-1/2 -translate-y-1/2 -translate-x-1/2 w-3.5 h-3.5 rounded-full bg-madder-400 shadow"
                            style={{ left: `${progressPct}%` }}
                          />
                        </div>
                      ) : (
                        <input
                          type="range"
                          aria-label="Seek playback timeline"
                          min={0}
                          max={duration > 0 ? duration : 1}
                          step={0.1}
                          value={Math.min(displayedTime, duration > 0 ? duration : 1)}
                          onPointerDown={() => {
                            setIsScrubbing(true);
                            setScrubTime(currentTime);
                          }}
                          onChange={(e) => {
                            const raw = Number(e.target.value);
                            const clamped = Math.max(
                              0,
                              Math.min(raw, duration > 0 ? duration : raw)
                            );
                            setScrubTime(clamped);
                            setCurrentTime(clamped);
                            if (videoRef.current && Number.isFinite(clamped)) {
                              try {
                                videoRef.current.currentTime = clamped;
                              } catch {
                                // ignore if metadata not yet seekable
                              }
                            }
                          }}
                          onPointerUp={() => setIsScrubbing(false)}
                          onTouchEnd={() => setIsScrubbing(false)}
                          onBlur={() => setIsScrubbing(false)}
                          style={{
                            background: `linear-gradient(to right, #C4253B ${progressPct}%, rgba(255,255,255,0.22) ${progressPct}%)`,
                          }}
                          className="w-full h-1.5 hover:h-2 transition-all rounded-full appearance-none cursor-pointer accent-madder-500"
                        />
                      )}
                    </div>

                    {/* Bottom Control Row */}
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div className="flex items-center gap-2.5 sm:gap-3.5">
                        <button
                          type="button"
                          aria-label={isPlaying ? 'Pause' : 'Play'}
                          onClick={togglePlay}
                          className="p-1 bg-transparent border-0 text-madder-400 hover:text-madder-300 inline-flex items-center justify-center transition-colors cursor-pointer"
                        >
                          {isPlaying ? (
                            <Pause className="w-5 h-5 fill-current" />
                          ) : (
                            <Play className="w-5 h-5 fill-current" />
                          )}
                        </button>

                        <button
                          type="button"
                          aria-label="Previous episode"
                          disabled={!adjacent.previous || !canControlPartyPlayback}
                          onClick={() => {
                            if (!adjacent.previous) return;
                            emitPartyPlayback('episode', {
                              animeSlug: anime.slug,
                              episodeId: adjacent.previous.id,
                              episodeTitle: adjacent.previous.title,
                              positionSeconds: 0,
                              isPlaying: false,
                            });
                            navigateWithParty(anime.slug, adjacent.previous.id);
                          }}
                          className="p-1 bg-transparent border-0 disabled:opacity-35 text-white hover:text-madder-300 inline-flex items-center justify-center cursor-pointer"
                        >
                          <SkipBack className="w-4 h-4" />
                        </button>

                        <button
                          type="button"
                          aria-label="Next episode"
                          disabled={!adjacent.next || !canControlPartyPlayback}
                          onClick={() => {
                            if (!adjacent.next) return;
                            emitPartyPlayback('episode', {
                              animeSlug: anime.slug,
                              episodeId: adjacent.next.id,
                              episodeTitle: adjacent.next.title,
                              positionSeconds: 0,
                              isPlaying: false,
                            });
                            navigateWithParty(anime.slug, adjacent.next.id);
                          }}
                          className="p-1 bg-transparent border-0 disabled:opacity-35 text-white hover:text-madder-300 inline-flex items-center justify-center cursor-pointer"
                        >
                          <SkipForward className="w-4 h-4" />
                        </button>

                        {/* Volume */}
                        <div className="hidden sm:flex items-center gap-2 ml-1">
                          <button
                            type="button"
                            aria-label={isMuted ? 'Unmute' : 'Mute'}
                            onClick={toggleMute}
                            className="p-1 bg-transparent border-0 text-slate-200 hover:text-white inline-flex items-center justify-center cursor-pointer"
                          >
                            {isMuted || volume === 0 ? (
                              <VolumeX className="w-4 h-4" />
                            ) : (
                              <Volume2 className="w-4 h-4" />
                            )}
                          </button>
                          <input
                            type="range"
                            aria-label="Volume"
                            min={0}
                            max={1}
                            step={0.05}
                            value={isMuted ? 0 : volume}
                            onChange={(e) => {
                              const val = Number(e.target.value);
                              setVolume(val);
                              setIsMuted(val === 0);
                              if (videoRef.current) {
                                videoRef.current.volume = val;
                                videoRef.current.muted = val === 0;
                              }
                            }}
                            className="w-20 h-1 accent-madder-500 cursor-pointer"
                          />
                        </div>

                        {/* Time Display */}
                        <span className="text-xs font-mono tabular-nums text-slate-200 ml-1">
                          {formatDuration(displayedTime)} / {formatDuration(duration)}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-3 sm:gap-4">
                        {/* Audio Track Selector (Japanese Sub / English Dub) */}
                        <div
                          className="inline-flex items-center gap-2.5"
                          role="group"
                          aria-label="Audio track selection"
                        >
                          <button
                            type="button"
                            aria-pressed={resolvedAudioTrack === 'sub'}
                            onClick={() => handleAudioTrackChange('sub')}
                            className={`p-0 bg-transparent border-0 text-[11px] font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                              resolvedAudioTrack === 'sub'
                                ? 'text-madder-400 underline underline-offset-4'
                                : 'text-slate-300 hover:text-white'
                            }`}
                          >
                            JP Sub
                          </button>
                          <button
                            type="button"
                            disabled={!hasDubStream}
                            aria-pressed={resolvedAudioTrack === 'dub'}
                            title={
                              hasDubStream
                                ? 'Switch to English Dub'
                                : 'English Dub is not available for this episode'
                            }
                            onClick={() => handleAudioTrackChange('dub')}
                            className={`p-0 bg-transparent border-0 text-[11px] font-semibold transition-colors whitespace-nowrap ${
                              resolvedAudioTrack === 'dub'
                                ? 'text-sky-400 underline underline-offset-4 cursor-pointer'
                                : hasDubStream
                                ? 'text-slate-300 hover:text-white cursor-pointer'
                                : 'text-slate-500 cursor-not-allowed'
                            }`}
                          >
                            EN Dub
                          </button>
                        </div>

                        {/* Auto-Next Toggle */}
                        <button
                          type="button"
                          aria-pressed={autoNext}
                          onClick={() => setAutoNext((v) => !v)}
                          className={`p-0 bg-transparent border-0 text-xs font-medium transition-colors whitespace-nowrap cursor-pointer ${
                            autoNext
                              ? 'text-madder-300'
                              : 'text-slate-300 hover:text-white'
                          }`}
                        >
                          Auto-Next: {autoNext ? 'On' : 'Off'}
                        </button>

                        {/* Subtitles Selector */}
                        <div className="inline-flex items-center gap-1">
                          <Subtitles className="w-3.5 h-3.5 text-slate-300" />
                          <label htmlFor="player-subtitles" className="sr-only">
                            Subtitles
                          </label>
                          <select
                            id="player-subtitles"
                            value={subtitleLang}
                            onChange={(e) => setSubtitleLang(e.target.value as SubtitleLang)}
                            className="bg-transparent border-0 p-0 text-xs text-white focus:outline-none cursor-pointer"
                          >
                            <option value="off" className="bg-[#11121B]">Off</option>
                            <option value="en" className="bg-[#11121B]">English</option>
                            <option value="ja" className="bg-[#11121B]">日本語</option>
                            <option value="es" className="bg-[#11121B]">Español</option>
                          </select>
                        </div>

                        {/* Playback Speed */}
                        <label htmlFor="player-speed" className="sr-only">
                          Playback Speed
                        </label>
                        <select
                          id="player-speed"
                          value={playbackRate}
                          onChange={(e) => {
                            const spd = Number(e.target.value);
                            handleSpeedChange(spd);
                            emitPartyPlayback('rate', { playbackRate: spd });
                          }}
                          className="bg-transparent border-0 p-0 text-xs font-mono tabular-nums text-white focus:outline-none cursor-pointer"
                        >
                          <option value={0.5} className="bg-[#11121B]">0.5x</option>
                          <option value={0.75} className="bg-[#11121B]">0.75x</option>
                          <option value={1} className="bg-[#11121B]">1.0x</option>
                          <option value={1.25} className="bg-[#11121B]">1.25x</option>
                          <option value={1.5} className="bg-[#11121B]">1.5x</option>
                          <option value={2} className="bg-[#11121B]">2.0x</option>
                        </select>

                        {/* Quality Selector */}
                        <div className="inline-flex items-center gap-1">
                          <Settings className="w-3.5 h-3.5 text-slate-300" />
                          <label htmlFor="player-quality" className="sr-only">
                            Video Quality
                          </label>
                          {effectiveSource.sourceType === 'unavailable' || videoLoadFailed ? (
                            <select
                              id="player-quality"
                              value={streamQuality}
                              onChange={(e) => handleQualityChange(e.target.value)}
                              className="bg-transparent border-0 p-0 text-xs font-mono text-white focus:outline-none cursor-pointer"
                            >
                              <option value="auto" className="bg-[#11121B]">Auto</option>
                              {(streamQualityOptions.length > 0
                                ? streamQualityOptions.map((o) => o.label)
                                : ['1080p', '720p', '480p', '360p']
                              ).map((label) => (
                                <option key={label} value={label} className="bg-[#11121B]">
                                  {label}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <select
                              id="player-quality"
                              value={quality}
                              onChange={(e) => handleQualityChange(e.target.value)}
                              className="bg-transparent border-0 p-0 text-xs font-mono text-white focus:outline-none cursor-pointer"
                            >
                              <option value="1080p" className="bg-[#11121B]">1080p</option>
                              <option value="720p" className="bg-[#11121B]">720p</option>
                              <option value="480p" className="bg-[#11121B]">480p</option>
                            </select>
                          )}
                        </div>

                        {/* Fullscreen */}
                        <button
                          type="button"
                          aria-label={isFullscreen ? 'Exit fullscreen' : 'Enter fullscreen'}
                          onClick={toggleFullscreen}
                          className="p-1 bg-transparent border-0 text-white hover:text-madder-300 inline-flex items-center justify-center cursor-pointer"
                        >
                          {isFullscreen ? (
                            <Minimize className="w-4 h-4" />
                          ) : (
                            <Maximize className="w-4 h-4" />
                          )}
                        </button>
                      </div>
                    </div>
                  </div>
                </>
              )}
              </div>
            </div>

            {/* Now Playing Info Bar */}
            <div className="py-2 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs font-mono text-madder-300">
                  {activeSeasonObj?.title || `Season ${episode.seasonNumber}`} · Episode{' '}
                  {episode.episodeNumber}
                </p>
                <div className="flex flex-wrap items-center gap-4">
                  <div
                    className="inline-flex items-center gap-3"
                    role="group"
                    aria-label="Audio track switcher"
                  >
                    <button
                      type="button"
                      aria-pressed={resolvedAudioTrack === 'sub'}
                      onClick={() => handleAudioTrackChange('sub')}
                      className={`p-0 bg-transparent border-0 text-xs font-semibold transition-colors cursor-pointer ${
                        resolvedAudioTrack === 'sub'
                          ? 'text-madder-400 underline underline-offset-4'
                          : 'text-slate-300 hover:text-white'
                      }`}
                    >
                      Japanese (Sub)
                    </button>
                    <button
                      type="button"
                      disabled={!hasDubStream}
                      aria-pressed={resolvedAudioTrack === 'dub'}
                      onClick={() => handleAudioTrackChange('dub')}
                      className={`p-0 bg-transparent border-0 text-xs font-semibold transition-colors ${
                        resolvedAudioTrack === 'dub'
                          ? 'text-sky-400 underline underline-offset-4 cursor-pointer'
                          : hasDubStream
                          ? 'text-slate-300 hover:text-white cursor-pointer'
                          : 'text-slate-500 cursor-not-allowed'
                      }`}
                    >
                      {hasDubStream ? 'English Dub' : 'Dub Unavailable'}
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handleSaveCurrentEpisodeOffline()}
                    title={
                      activeOfflineDl
                        ? 'Click to cancel offline caching'
                        : savedOfflineEpisode
                          ? 'Saved in offline library — open Downloads'
                          : 'Cache episode segments locally for offline watching'
                    }
                    className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-lg border text-xs font-semibold transition-colors cursor-pointer ${
                      savedOfflineEpisode
                        ? 'bg-emerald-500/15 border-emerald-500/50 text-emerald-300 hover:bg-emerald-500/25'
                        : activeOfflineDl
                          ? 'bg-madder-600/20 border-madder-500 text-madder-300 hover:bg-madder-600/30'
                          : 'bg-[#11121B] border-white/15 text-slate-200 hover:border-madder-500/70 hover:text-white'
                    }`}
                  >
                    {activeOfflineDl ? (
                      <>
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                        <span>
                          {activeOfflineDl.phase === 'preparing'
                            ? 'Preparing... · Cancel'
                            : `Saving Offline ${activeOfflineDl.progress}% · Cancel`}
                        </span>
                      </>
                    ) : savedOfflineEpisode ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" />
                        <span>Saved Offline</span>
                      </>
                    ) : (
                      <>
                        <Download className="w-3.5 h-3.5 text-madder-400" />
                        <span>Save Offline</span>
                      </>
                    )}
                  </button>

                  {isOnline && (
                    <button
                      type="button"
                      onClick={() => void handleDownloadCurrentEpisode()}
                      title={isDownloadingEpisode ? 'Click to cancel export' : 'Export episode video file'}
                      className="inline-flex items-center gap-1 p-0 bg-transparent border-0 text-xs font-medium text-slate-400 hover:text-white transition-colors cursor-pointer"
                    >
                      {isDownloadingEpisode ? (
                        <>
                          <Loader2 className="w-3.5 h-3.5 animate-spin text-madder-400" />
                          <span>
                            {downloadPct !== null ? `Exporting ${downloadPct}%` : 'Exporting...'}
                          </span>
                        </>
                      ) : (
                        <span>Export MP4</span>
                      )}
                    </button>
                  )}

                  <span className="text-xs font-mono text-slate-400">
                    Aired {episode.airedDate}
                  </span>
                </div>
              </div>
              <h1 className="font-display text-2xl font-bold text-white">{episode.title}</h1>
              <p className="text-sm text-slate-300 leading-relaxed">{episode.description}</p>
            </div>
          </div>

          {/* Right Sidebar: Watch Party & Episode Queue */}
          <aside className="xl:col-span-4 space-y-4">
            <div role="tablist" aria-label="Theater sidebar views" className="flex items-center gap-6 border-b border-white/[0.08]">
              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'party'}
                onClick={() => {
                  setSidebarTab('party');
                  setUnreadChatCount(0);
                }}
                className={`inline-flex items-center gap-1.5 py-2 px-0 bg-transparent border-0 border-b-2 text-xs font-semibold transition-colors cursor-pointer ${
                  sidebarTab === 'party'
                    ? 'border-madder-500 text-madder-400'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <Users className="w-3.5 h-3.5" />
                <span>Watch Party</span>
                {partyState && (
                  <span className="font-mono text-[10px] text-madder-300">
                    ({partyState.participants.length})
                  </span>
                )}
                {unreadChatCount > 0 && sidebarTab !== 'party' && (
                  <span className="text-[10px] font-bold text-sky-400">
                    · {unreadChatCount}
                  </span>
                )}
              </button>

              <button
                type="button"
                role="tab"
                aria-selected={sidebarTab === 'episodes'}
                onClick={() => setSidebarTab('episodes')}
                className={`inline-flex items-center gap-1.5 py-2 px-0 bg-transparent border-0 border-b-2 text-xs font-semibold transition-colors cursor-pointer ${
                  sidebarTab === 'episodes'
                    ? 'border-madder-500 text-madder-400'
                    : 'border-transparent text-slate-400 hover:text-white'
                }`}
              >
                <span>Episodes</span>
                <span className="font-mono text-[10px] text-slate-400">
                  ({anime.seasons.reduce((acc, s) => acc + s.episodes.length, 0)})
                </span>
              </button>
            </div>

            {sidebarTab === 'party' ? (
              <WatchPartyPanel
                animeSlug={anime.slug}
                episodeId={episode.id}
                partyState={partyState}
                clientId={partyActorId}
                connectionStatus={partyStatus}
                displayName={partyDisplayName}
                onDisplayNameChange={handlePartyDisplayNameChange}
                onCreateParty={handleCreateParty}
                onJoinParty={handleJoinParty}
                onLeaveParty={handleLeaveParty}
                onToggleHostOnly={handleToggleHostOnly}
                onSyncNow={handleSyncNow}
                onSendChat={handleSendChat}
                partyError={partyError}
              />
            ) : (
              <div className="space-y-3">
                {/* Season Switcher Tabs */}
                <div className="space-y-2.5 border-b border-white/[0.08] pb-3">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <h2 className="font-display text-sm font-semibold text-white">
                        Seasons &amp; Episodes
                      </h2>
                      {loadingLiveSeasons && (
                        <Loader2
                          className="w-3.5 h-3.5 text-madder-400 animate-spin"
                          aria-label="Loading seasons"
                        />
                      )}
                    </div>
                    <button
                      type="button"
                      onClick={() =>
                        setEpisodeSortOrder((prev) => (prev === 'asc' ? 'desc' : 'asc'))
                      }
                      title={
                        episodeSortOrder === 'asc'
                          ? 'Sorted Lowest to Highest — click to reverse'
                          : 'Sorted Highest to Lowest — click to reverse'
                      }
                      className="inline-flex items-center gap-1 px-2 py-1 rounded-md bg-[#11121B] border border-white/10 hover:border-madder-500/60 text-[11px] font-medium text-slate-300 hover:text-white transition-colors cursor-pointer"
                    >
                      {episodeSortOrder === 'asc' ? (
                        <>
                          <ArrowUpNarrowWide className="w-3 h-3 text-madder-400" />
                          <span>1 → {sidebarSeasonObj?.episodes.length ?? ''}</span>
                        </>
                      ) : (
                        <>
                          <ArrowDownWideNarrow className="w-3 h-3 text-madder-400" />
                          <span>{sidebarSeasonObj?.episodes.length ?? ''} → 1</span>
                        </>
                      )}
                    </button>
                  </div>

                  {/* Season Tabs Bar */}
                  <div
                    role="tablist"
                    aria-label="Select season"
                    className="flex items-center gap-3 overflow-x-auto pb-1 no-scrollbar"
                  >
                    {anime.seasons.map((s) => {
                      const isSelected = s.seasonNumber === sidebarSeasonObj?.seasonNumber;
                      const isPlayingSeason = s.seasonNumber === episode.seasonNumber;
                      return (
                        <button
                          key={s.seasonNumber}
                          type="button"
                          role="tab"
                          aria-selected={isSelected}
                          onClick={() => setSelectedSidebarSeason(s.seasonNumber)}
                          className={`shrink-0 px-2.5 py-1 rounded-md text-xs font-semibold border transition-colors cursor-pointer whitespace-nowrap ${
                            isSelected
                              ? 'bg-madder-600/20 border-madder-500 text-madder-300'
                              : isPlayingSeason
                              ? 'bg-[#11121B] border-madder-500/35 text-slate-200 hover:text-white'
                              : 'bg-[#11121B] border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {s.title}{' '}
                          <span className="font-mono text-[10px] opacity-75">
                            ({s.episodes.length})
                          </span>
                        </button>
                      );
                    })}
                  </div>

                  {/* Episode Search Input */}
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={episodeSearch}
                      onChange={(e) => setEpisodeSearch(e.target.value)}
                      placeholder="Search episode # or title..."
                      aria-label="Search episodes in season"
                      className="w-full pl-8 pr-7 py-1.5 rounded-lg bg-[#11121B] border border-white/10 focus:border-madder-500/70 focus:outline-none text-xs text-white placeholder:text-slate-500"
                    />
                    {episodeSearch && (
                      <button
                        type="button"
                        aria-label="Clear episode search"
                        onClick={() => setEpisodeSearch('')}
                        className="absolute right-2 top-1/2 -translate-y-1/2 p-0 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>

                  {/* Range Jumper for long seasons (>100 eps) */}
                  {sidebarEpisodeRanges.length > 0 && (
                    <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 no-scrollbar">
                      {sidebarEpisodeRanges.map((r, idx) => (
                        <button
                          key={r.label}
                          type="button"
                          onClick={() => setSidebarRangeIndex(idx)}
                          className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-mono border transition-colors cursor-pointer ${
                            idx === sidebarRangeIndex
                              ? 'bg-madder-600/20 border-madder-500 text-madder-300'
                              : 'bg-[#11121B] border-white/10 text-slate-400 hover:text-white'
                          }`}
                        >
                          {r.label}
                        </button>
                      ))}
                    </div>
                  )}
                </div>

                {/* Scrollable Episode List for Selected Season */}
                {visibleSidebarEpisodes.length === 0 ? (
                  <div className="py-8 text-center space-y-2">
                    <p className="text-xs text-slate-400">
                      No episodes matched &ldquo;{episodeSearch}&rdquo;.
                    </p>
                    <button
                      type="button"
                      onClick={() => setEpisodeSearch('')}
                      className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
                    >
                      Clear search
                    </button>
                  </div>
                ) : (
                  <div className="divide-y divide-white/[0.06] max-h-[540px] overflow-y-auto pr-1">
                    {visibleSidebarEpisodes.map((ep) => {
                      const active = ep.id === episode.id;
                      const prog = getEpisodeProgress(anime.id, ep.id);
                      return (
                        <button
                          key={ep.id}
                          type="button"
                          onClick={() => {
                            if (partyState && canControlPartyPlayback) {
                              emitPartyPlayback('episode', {
                                animeSlug: anime.slug,
                                episodeId: ep.id,
                                episodeTitle: ep.title,
                                positionSeconds: 0,
                                isPlaying: false,
                              });
                            }
                            navigateWithParty(anime.slug, ep.id);
                          }}
                          className={`w-full flex items-center gap-3 py-2.5 px-1.5 rounded-lg bg-transparent border-0 text-left transition-colors cursor-pointer ${
                            active
                              ? 'bg-madder-600/15 text-madder-400'
                              : 'hover:bg-white/[0.03] hover:text-madder-300'
                          }`}
                        >
                          <img
                            src={ep.thumbnail}
                            alt={ep.title}
                            loading="lazy"
                            referrerPolicy="no-referrer"
                            className="w-20 h-12 rounded-md object-cover shrink-0 bg-[#171825]"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center justify-between gap-1">
                              <span
                                className={`text-[11px] font-mono ${
                                  active ? 'text-madder-400 font-semibold' : 'text-slate-400'
                                }`}
                              >
                                S{ep.seasonNumber} E{ep.episodeNumber}
                                {active ? ' · Playing' : ''}
                              </span>
                              {prog?.completed && <Check className="w-3.5 h-3.5 text-madder-400" />}
                            </div>
                            <p
                              className={`text-xs font-semibold truncate ${
                                active ? 'text-madder-300' : 'text-white'
                              }`}
                            >
                              {ep.title}
                            </p>
                            <p className="text-[11px] font-mono text-slate-500">
                              {formatDuration(ep.durationSeconds)}
                            </p>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            )}
          </aside>
        </div>
      </div>

      {/* Admin Authorized Source Manager Modal */}
      {adminModalOpen && isAdmin && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Manage Authorized Video Source"
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4"
        >
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setSavingSource(true);
              try {
                await saveVideoSourceOverride(anime.id, episode.id, adminSourceForm);
                setAdminModalOpen(false);
              } finally {
                setSavingSource(false);
              }
            }}
            className="max-w-lg w-full bg-[#07070B]/95 backdrop-blur-md p-6 space-y-4"
          >
            <h2 className="font-display text-xl font-bold text-white">
              Authorized Video Source — Ep. {episode.episodeNumber}
            </h2>

            <div>
              <label htmlFor="admin-src-type" className="block text-xs text-slate-400 mb-1">
                Source Type
              </label>
              <select
                id="admin-src-type"
                value={adminSourceForm.sourceType}
                onChange={(e) =>
                  setAdminSourceForm((prev) => ({
                    ...prev,
                    sourceType: e.target.value as EpisodeStreamSources['sourceType'],
                  }))
                }
                className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
              >
                <option value="mp4" className="bg-[#0B0C14]">Authorized MP4 Stream</option>
                <option value="embed" className="bg-[#0B0C14]">Authorized Streaming Embed</option>
                <option value="unavailable" className="bg-[#0B0C14]">Mark Unavailable (Licensing Pending)</option>
              </select>
            </div>

            {adminSourceForm.sourceType === 'mp4' && (
              <>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="admin-url-1080" className="block text-xs text-slate-400 mb-1">
                      JP Sub 1080p MP4 URL
                    </label>
                    <input
                      id="admin-url-1080"
                      type="text"
                      value={adminSourceForm.url1080p}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url1080p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-url-720" className="block text-xs text-slate-400 mb-1">
                      JP Sub 720p MP4 URL
                    </label>
                    <input
                      id="admin-url-720"
                      type="text"
                      value={adminSourceForm.url720p}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, url720p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label htmlFor="admin-dub-1080" className="block text-xs text-slate-400 mb-1">
                      English Dub 1080p MP4 URL (optional)
                    </label>
                    <input
                      id="admin-dub-1080"
                      type="text"
                      value={adminSourceForm.dubUrl1080p || ''}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, dubUrl1080p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                  <div>
                    <label htmlFor="admin-dub-720" className="block text-xs text-slate-400 mb-1">
                      English Dub 720p MP4 URL (optional)
                    </label>
                    <input
                      id="admin-dub-720"
                      type="text"
                      value={adminSourceForm.dubUrl720p || ''}
                      onChange={(e) =>
                        setAdminSourceForm((prev) => ({ ...prev, dubUrl720p: e.target.value }))
                      }
                      className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                    />
                  </div>
                </div>
              </>
            )}

            {adminSourceForm.sourceType === 'embed' && (
              <div className="space-y-3">
                <div>
                  <label htmlFor="admin-embed-url" className="block text-xs text-slate-400 mb-1">
                    Authorized Sub Embed URL
                  </label>
                  <input
                    id="admin-embed-url"
                    type="url"
                    value={adminSourceForm.embedUrl}
                    onChange={(e) =>
                      setAdminSourceForm((prev) => ({ ...prev, embedUrl: e.target.value }))
                    }
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
                <div>
                  <label htmlFor="admin-dub-embed-url" className="block text-xs text-slate-400 mb-1">
                    Authorized English Dub Embed URL (optional)
                  </label>
                  <input
                    id="admin-dub-embed-url"
                    type="url"
                    value={adminSourceForm.dubEmbedUrl || ''}
                    onChange={(e) =>
                      setAdminSourceForm((prev) => ({ ...prev, dubEmbedUrl: e.target.value }))
                    }
                    className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
                  />
                </div>
              </div>
            )}

            <div>
              <label htmlFor="admin-license-note" className="block text-xs text-slate-400 mb-1">
                License / Availability Notice
              </label>
              <input
                id="admin-license-note"
                type="text"
                value={adminSourceForm.licenseNote}
                onChange={(e) =>
                  setAdminSourceForm((prev) => ({ ...prev, licenseNote: e.target.value }))
                }
                className="w-full px-0 py-2 rounded-none bg-transparent border-0 border-b border-white/15 text-sm text-white focus:outline-none focus:border-madder-500"
              />
            </div>

            <div className="flex items-center justify-end gap-5 pt-2">
              <button
                type="button"
                onClick={() => setAdminModalOpen(false)}
                className="p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-white cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={savingSource}
                className="p-0 bg-transparent border-0 text-xs font-semibold text-madder-400 hover:text-madder-300 cursor-pointer"
              >
                {savingSource ? 'Saving...' : 'Save Source'}
              </button>
            </div>
          </form>
        </div>
      )}
    </main>
  );
}
