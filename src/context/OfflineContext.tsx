import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useLibrary } from './LibraryContext';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { usePWAInstall } from '../hooks/usePWAInstall';
import {
  clearAllOfflineMedia,
  deleteOfflineEpisode,
  deleteOfflineMangaChapter,
  downloadEpisodeForOffline,
  downloadMangaChapterForOffline,
  getOfflineStorageSummary,
  isIndexedDBAvailable,
  listOfflineEpisodes,
  listOfflineMangaChapters,
  type OfflineEpisodeRecord,
  type OfflineMangaChapterRecord,
  type OfflineStorageSummary,
  type SaveOfflineEpisodeParams,
  type SaveOfflineMangaChapterParams,
} from '../lib/offlineStorage';
import {
  buildOfflineChapterKey,
  buildOfflineEpisodeKey,
} from '../utils/offlineManifestLogic';

export interface ActiveOfflineDownload {
  id: string;
  kind: 'episode' | 'manga';
  title: string;
  subtitle: string;
  progress: number;
  phase: 'preparing' | 'downloading' | 'saving';
}

export interface PWAGateState {
  open: boolean;
  reason: string;
  actionLabel: string;
}

interface OfflineContextValue {
  // PWA & Network status
  isOnline: boolean;
  isInstalled: boolean;
  isInstallable: boolean;
  isIOS: boolean;
  installPWA: () => Promise<boolean>;

  // PWA Install Gate Modal state
  pwaGate: PWAGateState;
  openPWAGate: (reason?: string, onInstalled?: () => void) => void;
  closePWAGate: () => void;
  requirePWAForOffline: (reason: string, onInstalled?: () => void) => boolean;

  // Offline media catalog (100% local IndexedDB — zero Firestore usage)
  offlineEpisodes: OfflineEpisodeRecord[];
  offlineChapters: OfflineMangaChapterRecord[];
  storageSummary: OfflineStorageSummary;
  activeDownloads: Record<string, ActiveOfflineDownload>;
  loadingOfflineIndex: boolean;

  // Lookup helpers
  getSavedEpisode: (
    animeSlug: string,
    episodeId: string,
    audioTrack?: 'sub' | 'dub'
  ) => OfflineEpisodeRecord | undefined;
  getSavedChapter: (
    mangaSlug: string,
    chapterId: string
  ) => OfflineMangaChapterRecord | undefined;
  getActiveDownload: (id: string) => ActiveOfflineDownload | undefined;

  // Actions
  saveEpisodeOffline: (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => Promise<void>;
  saveChapterOffline: (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => Promise<void>;
  cancelOfflineDownload: (id: string) => void;
  removeOfflineEpisode: (id: string) => Promise<void>;
  removeOfflineChapter: (id: string) => Promise<void>;
  clearAllOfflineDownloads: () => Promise<void>;
  refreshOfflineIndex: () => Promise<void>;
}

const EMPTY_SUMMARY: OfflineStorageSummary = {
  episodeCount: 0,
  mangaChapterCount: 0,
  episodeBytes: 0,
  mangaBytes: 0,
  totalOfflineBytes: 0,
  browserUsageBytes: null,
  browserQuotaBytes: null,
};

const OfflineContext = createContext<OfflineContextValue | null>(null);

export function OfflineProvider({ children }: { children: React.ReactNode }) {
  const { notify } = useLibrary();
  const isOnline = useOnlineStatus();
  const { isInstalled, isInstallable, isIOS, install } = usePWAInstall();

  const [offlineEpisodes, setOfflineEpisodes] = useState<OfflineEpisodeRecord[]>([]);
  const [offlineChapters, setOfflineChapters] = useState<OfflineMangaChapterRecord[]>([]);
  const [storageSummary, setStorageSummary] = useState<OfflineStorageSummary>(EMPTY_SUMMARY);
  const [loadingOfflineIndex, setLoadingOfflineIndex] = useState<boolean>(true);
  const [activeDownloads, setActiveDownloads] = useState<Record<string, ActiveOfflineDownload>>({});

  const [pwaGate, setPwaGate] = useState<PWAGateState>({
    open: false,
    reason: 'Install the TwinTails app to download and watch episodes or read manga offline.',
    actionLabel: 'Install TwinTails App',
  });

  const pendingActionRef = useRef<(() => void) | null>(null);
  const abortControllersRef = useRef<Map<string, AbortController>>(new Map());

  const refreshOfflineIndex = useCallback(async () => {
    if (!isIndexedDBAvailable()) {
      setLoadingOfflineIndex(false);
      return;
    }
    try {
      const [episodes, chapters, summary] = await Promise.all([
        listOfflineEpisodes(),
        listOfflineMangaChapters(),
        getOfflineStorageSummary(),
      ]);
      setOfflineEpisodes(episodes);
      setOfflineChapters(chapters);
      setStorageSummary(summary);
    } catch {
      // Ignore transient storage errors
    } finally {
      setLoadingOfflineIndex(false);
    }
  }, []);

  useEffect(() => {
    void refreshOfflineIndex();
  }, [refreshOfflineIndex]);

  // Cleanup active downloads on unmount
  useEffect(() => {
    return () => {
      for (const ctrl of abortControllersRef.current.values()) {
        ctrl.abort();
      }
      abortControllersRef.current.clear();
    };
  }, []);

  const openPWAGate = useCallback((reason?: string, onInstalled?: () => void) => {
    pendingActionRef.current = onInstalled || null;
    setPwaGate({
      open: true,
      reason:
        reason ||
        'Install the TwinTails app on your device to download and watch episodes or read manga offline.',
      actionLabel: 'Install TwinTails App',
    });
  }, []);

  const closePWAGate = useCallback(() => {
    pendingActionRef.current = null;
    setPwaGate((prev) => ({ ...prev, open: false }));
  }, []);

  const installPWA = useCallback(async (): Promise<boolean> => {
    const accepted = await install();
    if (accepted) {
      setPwaGate((prev) => ({ ...prev, open: false }));
      notify('success', 'TwinTails app installed! Offline downloads are now unlocked.');
      const nextAction = pendingActionRef.current;
      pendingActionRef.current = null;
      if (nextAction) {
        window.setTimeout(() => nextAction(), 150);
      }
    }
    return accepted;
  }, [install, notify]);

  // If app gets installed via browser menu while modal is open, close modal and run pending action
  useEffect(() => {
    if (isInstalled && pwaGate.open) {
      setPwaGate((prev) => ({ ...prev, open: false }));
      const nextAction = pendingActionRef.current;
      pendingActionRef.current = null;
      if (nextAction) {
        window.setTimeout(() => nextAction(), 150);
      }
    }
  }, [isInstalled, pwaGate.open]);

  const requirePWAForOffline = useCallback(
    (reason: string, onInstalled?: () => void): boolean => {
      if (isInstalled) return true;
      openPWAGate(reason, onInstalled);
      return false;
    },
    [isInstalled, openPWAGate]
  );

  const getSavedEpisode = useCallback(
    (animeSlug: string, episodeId: string, audioTrack?: 'sub' | 'dub') => {
      if (audioTrack) {
        const key = buildOfflineEpisodeKey(animeSlug, episodeId, audioTrack);
        const exact = offlineEpisodes.find((e) => e.id === key);
        if (exact) return exact;
      }
      return offlineEpisodes.find(
        (e) => e.animeSlug === animeSlug && e.episodeId === episodeId
      );
    },
    [offlineEpisodes]
  );

  const getSavedChapter = useCallback(
    (mangaSlug: string, chapterId: string) => {
      const key = buildOfflineChapterKey(mangaSlug, chapterId);
      return offlineChapters.find((c) => c.id === key);
    },
    [offlineChapters]
  );

  const getActiveDownload = useCallback(
    (id: string) => activeDownloads[id],
    [activeDownloads]
  );

  const cancelOfflineDownload = useCallback((id: string) => {
    const ctrl = abortControllersRef.current.get(id);
    if (ctrl) {
      ctrl.abort();
      abortControllersRef.current.delete(id);
    }
    setActiveDownloads((prev) => {
      if (!prev[id]) return prev;
      const next = { ...prev };
      delete next[id];
      return next;
    });
  }, []);

  const runEpisodeDownload = useCallback(
    async (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download new episodes.');
        return;
      }
      const audioTrack = params.audioTrack || 'sub';
      const id = buildOfflineEpisodeKey(params.animeSlug, params.episodeId, audioTrack);
      if (abortControllersRef.current.has(id)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      setActiveDownloads((prev) => ({
        ...prev,
        [id]: {
          id,
          kind: 'episode',
          title: params.animeTitle,
          subtitle: `S${params.seasonNumber} · Ep ${params.episodeNumber} (${audioTrack.toUpperCase()})`,
          progress: 1,
          phase: 'preparing',
        },
      }));

      try {
        await downloadEpisodeForOffline({
          ...params,
          audioTrack,
          signal: controller.signal,
          onProgress: (percent, phase) => {
            setActiveDownloads((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              return {
                ...prev,
                [id]: { ...existing, progress: percent, phase },
              };
            });
          },
        });
        await refreshOfflineIndex();
        notify(
          'success',
          `Saved ${params.animeTitle} Ep ${params.episodeNumber} for offline viewing.`
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to save this episode offline right now.';
          notify('error', message);
        }
      } finally {
        abortControllersRef.current.delete(id);
        setActiveDownloads((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [isOnline, notify, refreshOfflineIndex]
  );

  const saveEpisodeOffline = useCallback(
    async (params: Omit<SaveOfflineEpisodeParams, 'signal' | 'onProgress'>) => {
      if (
        !requirePWAForOffline(
          `Install the TwinTails app to save "${params.animeTitle} · Episode ${params.episodeNumber}" and watch offline inside the app.`,
          () => {
            void runEpisodeDownload(params);
          }
        )
      ) {
        return;
      }
      await runEpisodeDownload(params);
    },
    [requirePWAForOffline, runEpisodeDownload]
  );

  const runChapterDownload = useCallback(
    async (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => {
      if (!isOnline) {
        notify('error', 'Connect to the internet to download new manga chapters.');
        return;
      }
      const id = buildOfflineChapterKey(params.manga.slug, params.chapter.id);
      if (abortControllersRef.current.has(id)) return;

      const controller = new AbortController();
      abortControllersRef.current.set(id, controller);

      setActiveDownloads((prev) => ({
        ...prev,
        [id]: {
          id,
          kind: 'manga',
          title: params.manga.title,
          subtitle: `Chapter ${params.chapter.chapterNumber}`,
          progress: 2,
          phase: 'preparing',
        },
      }));

      try {
        await downloadMangaChapterForOffline({
          ...params,
          signal: controller.signal,
          onProgress: (percent, phase) => {
            setActiveDownloads((prev) => {
              const existing = prev[id];
              if (!existing) return prev;
              return {
                ...prev,
                [id]: { ...existing, progress: percent, phase },
              };
            });
          },
        });
        await refreshOfflineIndex();
        notify(
          'success',
          `Saved ${params.manga.title} Ch. ${params.chapter.chapterNumber} for offline reading.`
        );
      } catch (err) {
        if (!controller.signal.aborted) {
          const message =
            err instanceof Error
              ? err.message
              : 'Unable to save this chapter offline right now.';
          notify('error', message);
        }
      } finally {
        abortControllersRef.current.delete(id);
        setActiveDownloads((prev) => {
          if (!prev[id]) return prev;
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    },
    [isOnline, notify, refreshOfflineIndex]
  );

  const saveChapterOffline = useCallback(
    async (params: Omit<SaveOfflineMangaChapterParams, 'signal' | 'onProgress'>) => {
      if (
        !requirePWAForOffline(
          `Install the TwinTails app to save "${params.manga.title} · Chapter ${params.chapter.chapterNumber}" for offline reading.`,
          () => {
            void runChapterDownload(params);
          }
        )
      ) {
        return;
      }
      await runChapterDownload(params);
    },
    [requirePWAForOffline, runChapterDownload]
  );

  const removeOfflineEpisode = useCallback(
    async (id: string) => {
      await deleteOfflineEpisode(id);
      await refreshOfflineIndex();
      notify('info', 'Removed offline episode from device storage.');
    },
    [notify, refreshOfflineIndex]
  );

  const removeOfflineChapter = useCallback(
    async (id: string) => {
      await deleteOfflineMangaChapter(id);
      await refreshOfflineIndex();
      notify('info', 'Removed offline manga chapter from device storage.');
    },
    [notify, refreshOfflineIndex]
  );

  const clearAllOfflineDownloads = useCallback(async () => {
    for (const ctrl of abortControllersRef.current.values()) {
      ctrl.abort();
    }
    abortControllersRef.current.clear();
    setActiveDownloads({});
    await clearAllOfflineMedia();
    await refreshOfflineIndex();
    notify('info', 'Cleared all offline downloads from this device.');
  }, [notify, refreshOfflineIndex]);

  const value = useMemo<OfflineContextValue>(
    () => ({
      isOnline,
      isInstalled,
      isInstallable,
      isIOS,
      installPWA,
      pwaGate,
      openPWAGate,
      closePWAGate,
      requirePWAForOffline,
      offlineEpisodes,
      offlineChapters,
      storageSummary,
      activeDownloads,
      loadingOfflineIndex,
      getSavedEpisode,
      getSavedChapter,
      getActiveDownload,
      saveEpisodeOffline,
      saveChapterOffline,
      cancelOfflineDownload,
      removeOfflineEpisode,
      removeOfflineChapter,
      clearAllOfflineDownloads,
      refreshOfflineIndex,
    }),
    [
      isOnline,
      isInstalled,
      isInstallable,
      isIOS,
      installPWA,
      pwaGate,
      openPWAGate,
      closePWAGate,
      requirePWAForOffline,
      offlineEpisodes,
      offlineChapters,
      storageSummary,
      activeDownloads,
      loadingOfflineIndex,
      getSavedEpisode,
      getSavedChapter,
      getActiveDownload,
      saveEpisodeOffline,
      saveChapterOffline,
      cancelOfflineDownload,
      removeOfflineEpisode,
      removeOfflineChapter,
      clearAllOfflineDownloads,
      refreshOfflineIndex,
    ]
  );

  return <OfflineContext.Provider value={value}>{children}</OfflineContext.Provider>;
}

export function useOffline(): OfflineContextValue {
  const ctx = useContext(OfflineContext);
  if (!ctx) {
    throw new Error('useOffline must be used within an OfflineProvider');
  }
  return ctx;
}
