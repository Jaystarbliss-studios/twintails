import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  BookOpen,
  ChevronLeft,
  ChevronRight,
  Home,
  Loader2,
  Maximize2,
  Minimize2,
  RefreshCw,
  RotateCcw,
  Settings,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useManga } from '../context/MangaContext';
import { READER_SHORTCUT_EVENT } from '../hooks/useKeyboardShortcuts';
import type {
  MangaChapter,
  MangaPage,
  ReaderFitMode,
  ReaderMode,
  ReaderTheme,
  ReadingDirection,
} from '../types/manga';
import {
  findAdjacentChapters,
  getPageStepNavigation,
  getVisibleSpreadPages,
  sortChapters,
} from '../utils/mangaLogic';

interface MangaReaderPageProps {
  mangaSlug: string;
  chapterId: string;
  onNavigate: (to: string) => void;
}

export function MangaReaderPage({ mangaSlug, chapterId, onNavigate }: MangaReaderPageProps) {
  const {
    getMangaBySlug,
    fetchOrGetMangaBySlug,
    loadLiveChapters,
    getChapterById,
    readerSettings,
    updateReaderSettings,
    recordReadingProgress,
    getProgressForManga,
  } = useManga();

  const manga = getMangaBySlug(mangaSlug);
  const parsedFallbackChapterNum = useMemo(() => {
    const m = chapterId.match(/(?:^|[-_])ch[-_]?(\d+(?:\.\d+)?)$/i);
    return m ? Number(m[1]) : undefined;
  }, [chapterId]);

  const matchedChapter = useMemo(() => {
    if (!manga) return undefined;
    const exact = getChapterById(manga, chapterId);
    if (exact) return exact;
    if (parsedFallbackChapterNum !== undefined && Number.isFinite(parsedFallbackChapterNum)) {
      return manga.chapters.find(
        (c) => Math.abs(c.chapterNumber - parsedFallbackChapterNum) < 0.001
      );
    }
    return undefined;
  }, [manga, chapterId, getChapterById, parsedFallbackChapterNum]);

  const [loadingExternal, setLoadingExternal] = useState(false);
  const [livePages, setLivePages] = useState<MangaPage[]>([]);
  const [loadingPages, setLoadingPages] = useState(true);
  const [pagesError, setPagesError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [failedProviders, setFailedProviders] = useState<string[]>([]);
  const [activeProvider, setActiveProvider] = useState<string | null>(null);
  const [currentPage, setCurrentPage] = useState(1);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [showSettingsMenu, setShowSettingsMenu] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);

  // Load manga metadata if accessed directly via URL
  useEffect(() => {
    if (manga) {
      setLoadingExternal(false);
      return;
    }
    let cancelled = false;
    setLoadingExternal(true);
    void fetchOrGetMangaBySlug(mangaSlug).finally(() => {
      if (!cancelled) setLoadingExternal(false);
    });
    return () => {
      cancelled = true;
    };
  }, [mangaSlug, manga, fetchOrGetMangaBySlug]);

  // Silently hydrate full chapter list so Prev/Next and chapter dropdown are always populated
  useEffect(() => {
    if (!manga) return;
    void loadLiveChapters(manga);
  }, [manga?.id, manga?.title, loadLiveChapters]);

  // Fallback synthetic chapter metadata while live chapters hydrate or on deep-link reload
  const chapter: MangaChapter | undefined = useMemo(() => {
    if (matchedChapter) return matchedChapter;
    if (!manga) return undefined;
    if (chapterId.startsWith('live-') || parsedFallbackChapterNum !== undefined) {
      const chNum = parsedFallbackChapterNum ?? 1;
      return {
        id: chapterId,
        mangaId: manga.id,
        chapterNumber: chNum,
        title: `Chapter ${chNum}`,
        releaseDate: '',
        pageCount: livePages.length,
        sourceType: 'pages',
        licenseNote: '',
        isPublished: true,
        pages: livePages,
      };
    }
    return undefined;
  }, [matchedChapter, manga, chapterId, parsedFallbackChapterNum, livePages]);

  const hasCustomAdminPages = useMemo(() => {
    if (!matchedChapter?.pages?.length) return false;
    return matchedChapter.pages.every(
      (p) => p.imageUrl && !p.imageUrl.includes('/api/manga-sample-page')
    );
  }, [matchedChapter]);

  // Reset provider failover state when navigating to a new chapter
  useEffect(() => {
    setFailedProviders([]);
    setActiveProvider(null);
    setPagesError(null);
  }, [mangaSlug, chapterId]);

  // Fetch real high-resolution manga pages silently in the background
  useEffect(() => {
    if (!manga) return;

    if (hasCustomAdminPages && matchedChapter) {
      setLivePages(matchedChapter.pages);
      setLoadingPages(false);
      setPagesError(null);
      return;
    }

    const controller = new AbortController();
    setLoadingPages(true);
    setPagesError(null);

    const activeChapterId = matchedChapter?.id || chapterId;
    const activeChapterNumber = matchedChapter?.chapterNumber ?? parsedFallbackChapterNum;

    const params = new URLSearchParams({
      chapterId: activeChapterId,
      title: manga.title,
    });
    if (manga.alternativeTitle) params.set('altTitle', manga.alternativeTitle);
    if (activeChapterNumber !== undefined) {
      params.set('chapterNumber', String(activeChapterNumber));
    }
    if (failedProviders.length > 0) {
      params.set('exclude', failedProviders.join(','));
    }

    fetch(`/api/manga/pages?${params.toString()}`, { signal: controller.signal })
      .then(async (res) => {
        const json = (await res.json()) as {
          providerUsed?: string;
          pages?: Array<{ pageNumber: number; imageUrl: string }>;
          error?: string;
        };
        if (!res.ok || !json.pages || json.pages.length === 0) {
          throw new Error('Unable to load chapter pages right now.');
        }
        return json;
      })
      .then((json) => {
        if (controller.signal.aborted) return;
        const mapped: MangaPage[] = (json.pages || []).map((p) => ({
          id: `${activeChapterId}-p-${p.pageNumber}`,
          mangaId: manga.id,
          chapterId: activeChapterId,
          pageNumber: p.pageNumber,
          imageUrl: p.imageUrl,
        }));
        setActiveProvider(json.providerUsed || null);
        setLivePages(mapped);
        setLoadingPages(false);
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setLivePages([]);
        setLoadingPages(false);
        setPagesError('Unable to load this chapter right now. Please try again.');
      });

    return () => {
      controller.abort();
    };
  }, [
    manga?.id,
    manga?.title,
    manga?.alternativeTitle,
    chapterId,
    matchedChapter?.id,
    matchedChapter?.chapterNumber,
    parsedFallbackChapterNum,
    hasCustomAdminPages,
    failedProviders,
    reloadNonce,
  ]);

  const triggerSilentPageFailover = useCallback(() => {
    if (activeProvider && !failedProviders.includes(activeProvider)) {
      setFailedProviders((prev) => [...prev, activeProvider]);
    }
  }, [activeProvider, failedProviders]);

  const containerRef = useRef<HTMLDivElement>(null);

  const sortedChapters = useMemo(() => {
    return manga ? sortChapters(manga.chapters, 'asc') : [];
  }, [manga]);

  const { previous: prevChapter, next: nextChapter } = useMemo(() => {
    if (!manga) return { previous: null, next: null };
    return findAdjacentChapters(manga.chapters, matchedChapter?.id || chapterId);
  }, [manga, matchedChapter?.id, chapterId]);

  const pages = hasCustomAdminPages && matchedChapter ? matchedChapter.pages : livePages;
  const totalPages = pages.length;

  // Preload upcoming 2 pages so page turns feel instantaneous
  useEffect(() => {
    if (pages.length === 0) return;
    const preloadIndices = [currentPage, currentPage + 1];
    for (const idx of preloadIndices) {
      const nextP = pages[idx];
      if (nextP?.imageUrl) {
        const img = new Image();
        img.referrerPolicy = 'no-referrer';
        img.src = nextP.imageUrl;
      }
    }
  }, [currentPage, pages]);

  // Restore previous page if already reading this chapter
  const lastRestoredChapterRef = useRef<string | null>(null);
  useEffect(() => {
    if (!manga || totalPages === 0) return;
    const chapterKey = `${manga.id}__${chapterId}`;
    if (lastRestoredChapterRef.current === chapterKey) return;
    lastRestoredChapterRef.current = chapterKey;

    const prog = getProgressForManga(manga.id);
    if (prog && prog.chapterId === chapterId && prog.currentPage <= totalPages && prog.currentPage >= 1) {
      setCurrentPage(prog.currentPage);
    } else {
      setCurrentPage(1);
    }
  }, [chapterId, manga, totalPages]);

  // Record reading progress as page changes
  const lastRecordedPageRef = useRef<string>('');
  useEffect(() => {
    if (!manga || !chapter || totalPages === 0) return;
    const recordKey = `${manga.id}__${chapter.id}__${currentPage}`;
    if (lastRecordedPageRef.current === recordKey) return;
    lastRecordedPageRef.current = recordKey;

    const isCompleted = currentPage >= totalPages;
    recordReadingProgress({
      mangaId: manga.id,
      chapterId: chapter.id,
      chapterNumber: chapter.chapterNumber,
      chapterTitle: chapter.title,
      currentPage,
      totalPages,
      chapterCompleted: isCompleted,
    });
  }, [currentPage, manga, chapter, totalPages, recordReadingProgress]);

  // Turn page logic
  const handlePageStep = useCallback(
    (visualAction: 'left' | 'right' | 'forward' | 'backward') => {
      if (totalPages === 0) return;
      const result = getPageStepNavigation({
        currentPage,
        totalPages,
        mode: readerSettings.mode,
        direction: readerSettings.direction,
        visualAction,
      });

      if (result.boundary === 'next_chapter') {
        if (nextChapter && nextChapter.sourceType === 'pages') {
          onNavigate(`/read/${mangaSlug}/${nextChapter.id}`);
        }
        return;
      }

      if (result.boundary === 'prev_chapter') {
        if (prevChapter && prevChapter.sourceType === 'pages') {
          onNavigate(`/read/${mangaSlug}/${prevChapter.id}`);
        }
        return;
      }

      setCurrentPage(result.nextPage);
    },
    [
      currentPage,
      totalPages,
      readerSettings.mode,
      readerSettings.direction,
      nextChapter,
      prevChapter,
      mangaSlug,
      onNavigate,
    ]
  );

  // Fullscreen toggle
  const toggleFullscreen = useCallback(() => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen().catch(() => {});
      setIsFullscreen(true);
    } else {
      document.exitFullscreen().catch(() => {});
      setIsFullscreen(false);
    }
  }, []);

  // Listen to custom reader shortcuts event
  useEffect(() => {
    const handleReaderEvent = (e: CustomEvent<{ command: string }>) => {
      const cmd = e.detail?.command;
      if (cmd === 'arrow_left') {
        handlePageStep('left');
      } else if (cmd === 'arrow_right') {
        handlePageStep('right');
      } else if (cmd === 'next_or_scroll') {
        handlePageStep('forward');
      } else if (cmd === 'toggle_fullscreen') {
        toggleFullscreen();
      }
    };

    window.addEventListener(READER_SHORTCUT_EVENT as any, handleReaderEvent);
    return () => window.removeEventListener(READER_SHORTCUT_EVENT as any, handleReaderEvent);
  }, [handlePageStep, toggleFullscreen]);

  const zoomValue = Math.min(2, Math.max(0.5, Number(readerSettings.zoom) || 1));
  const adjustZoom = useCallback(
    (delta: number) => {
      const next = Math.min(2, Math.max(0.5, Math.round((zoomValue + delta) * 100) / 100));
      updateReaderSettings({ zoom: next });
    },
    [zoomValue, updateReaderSettings]
  );

  if (!manga && loadingExternal) {
    return (
      <div className="min-h-screen bg-[#07070B] flex flex-col items-center justify-center p-6 text-center space-y-3">
        <Loader2 className="w-9 h-9 text-madder-400 animate-spin" />
        <p className="text-sm font-mono text-slate-300">Loading chapter reader...</p>
      </div>
    );
  }

  if (!manga || !chapter) {
    return (
      <div className="min-h-screen bg-[#07070B] flex flex-col items-center justify-center p-6 text-center space-y-4">
        <BookOpen className="w-16 h-16 text-slate-600" />
        <h1 className="text-xl font-bold text-white">Chapter Not Found</h1>
        <button
          type="button"
          onClick={() => onNavigate(manga ? `/manga/${manga.slug}` : '/manga')}
          className="p-0 bg-transparent border-0 text-madder-400 hover:text-madder-300 text-xs font-semibold cursor-pointer"
        >
          Return to Manga
        </button>
      </div>
    );
  }

  // Visible pages in spread mode
  const visiblePages = getVisibleSpreadPages(pages, currentPage, readerSettings.mode);

  // Theme styling
  const themeClass =
    readerSettings.theme === 'light'
      ? 'bg-[#F8FAFC] text-slate-900'
      : 'bg-[#07070B] text-slate-100';

  return (
    <div
      ref={containerRef}
      className={`min-h-screen flex flex-col select-none ${themeClass} relative overflow-x-hidden`}
    >
      {/* Top Overlay Bar */}
      <header
        className={`fixed top-0 inset-x-0 z-40 transition-transform duration-200 backdrop-blur-md border-b ${
          readerSettings.theme === 'light'
            ? 'bg-white/90 border-slate-200 text-slate-900'
            : 'bg-[#0A0B12]/90 border-white/10 text-white'
        } ${controlsVisible ? 'translate-y-0' : '-translate-y-full'}`}
      >
        <div className="max-w-7xl mx-auto px-4 h-14 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => onNavigate(`/manga/${manga.slug}`)}
              className="p-1 bg-transparent border-0 text-slate-300 hover:text-white transition-colors cursor-pointer"
              aria-label="Back to Manga Overview"
              title="Back"
            >
              <ArrowLeft className="w-5 h-5" />
            </button>

            <button
              type="button"
              onClick={() => onNavigate('/')}
              className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 text-xs font-medium text-slate-300 hover:text-madder-300 transition-colors whitespace-nowrap shrink-0 cursor-pointer"
              aria-label="Go to Home"
              title="Home"
            >
              <Home className="w-4 h-4" />
              <span className="hidden sm:inline">Home</span>
            </button>

            <div>
              <h1 className="text-sm font-semibold truncate max-w-[180px] sm:max-w-md">
                {manga.title}
              </h1>
              <p className="text-[11px] text-slate-400 font-mono truncate">
                Ch. {chapter.chapterNumber} — {chapter.title}
              </p>
            </div>
          </div>

          {/* Right Controls */}
          <div className="flex items-center gap-3">
            {/* Chapter Selector Dropdown */}
            <select
              value={chapter.id}
              onChange={(e) => onNavigate(`/read/${manga.slug}/${e.target.value}`)}
              className="p-0 bg-transparent border-0 text-xs font-mono focus:outline-none max-w-[140px] sm:max-w-[200px] cursor-pointer"
            >
              {sortedChapters.map((ch) => (
                <option key={ch.id} value={ch.id} className="bg-[#12131E] text-white">
                  Ch. {ch.chapterNumber}: {ch.title}
                </option>
              ))}
            </select>

            {/* Zoom Controls */}
            <div className="hidden md:flex items-center gap-1">
              <button
                type="button"
                onClick={() => adjustZoom(-0.15)}
                disabled={zoomValue <= 0.5}
                className="p-1 bg-transparent border-0 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Zoom out"
                title="Zoom Out"
              >
                <ZoomOut className="w-3.5 h-3.5" />
              </button>
              <span className="text-[11px] font-mono tabular-nums px-1 min-w-[38px] text-center">
                {Math.round(zoomValue * 100)}%
              </span>
              <button
                type="button"
                onClick={() => adjustZoom(0.15)}
                disabled={zoomValue >= 2}
                className="p-1 bg-transparent border-0 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer"
                aria-label="Zoom in"
                title="Zoom In"
              >
                <ZoomIn className="w-3.5 h-3.5" />
              </button>
              {zoomValue !== 1 && (
                <button
                  type="button"
                  onClick={() => updateReaderSettings({ zoom: 1 })}
                  className="p-1 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                  aria-label="Reset zoom"
                  title="Reset Zoom"
                >
                  <RotateCcw className="w-3 h-3" />
                </button>
              )}
            </div>

            {/* Quick Settings Button */}
            <button
              type="button"
              onClick={() => setShowSettingsMenu((prev) => !prev)}
              className={`p-1.5 bg-transparent border-0 transition-colors cursor-pointer ${
                showSettingsMenu
                  ? 'text-madder-400'
                  : 'text-slate-300 hover:text-white'
              }`}
              aria-label="Toggle reader settings"
            >
              <Settings className="w-4 h-4" />
            </button>

            {/* Fullscreen Button */}
            <button
              type="button"
              onClick={toggleFullscreen}
              className="p-1.5 bg-transparent border-0 text-slate-300 hover:text-white cursor-pointer"
              aria-label="Toggle Fullscreen"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        </div>

        {/* Settings Dropdown Drawer */}
        {showSettingsMenu && (
          <div className="border-t border-white/10 p-4 bg-[#07070B]/95 text-slate-200">
            <div className="max-w-6xl mx-auto grid grid-cols-2 sm:grid-cols-5 gap-4 text-xs">
              {/* Display Mode */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Display Mode
                </label>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ mode: 'single' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.mode === 'single' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Single
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ mode: 'double' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.mode === 'double' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Double
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ mode: 'vertical' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.mode === 'vertical' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Strip
                  </button>
                </div>
              </div>

              {/* Reading Direction */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Reading Direction
                </label>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ direction: 'rtl' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.direction === 'rtl' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                    title="Japanese Standard Right-to-Left"
                  >
                    RTL (JP)
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ direction: 'ltr' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.direction === 'ltr' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    LTR
                  </button>
                </div>
              </div>

              {/* Fit Mode */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Fit Mode
                </label>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ fitMode: 'height' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.fitMode === 'height' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Height
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ fitMode: 'width' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.fitMode === 'width' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Width
                  </button>
                </div>
              </div>

              {/* Theme */}
              <div>
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Theme
                </label>
                <div className="flex gap-3">
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ theme: 'dark' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.theme === 'dark' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Dark
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ theme: 'light' })}
                    className={`p-0 bg-transparent border-0 font-medium cursor-pointer ${
                      readerSettings.theme === 'light' ? 'text-madder-400 underline underline-offset-4 font-semibold' : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    Light
                  </button>
                </div>
              </div>
              {/* Zoom */}
              <div className="col-span-2 sm:col-span-1">
                <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Page Zoom
                </label>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => adjustZoom(-0.15)}
                    disabled={zoomValue <= 0.5}
                    className="p-0.5 bg-transparent border-0 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer"
                    aria-label="Decrease zoom"
                  >
                    <ZoomOut className="w-3.5 h-3.5" />
                  </button>
                  <span className="font-mono font-semibold text-white">
                    {Math.round(zoomValue * 100)}%
                  </span>
                  <button
                    type="button"
                    onClick={() => adjustZoom(0.15)}
                    disabled={zoomValue >= 2}
                    className="p-0.5 bg-transparent border-0 disabled:opacity-35 text-slate-300 hover:text-white cursor-pointer"
                    aria-label="Increase zoom"
                  >
                    <ZoomIn className="w-3.5 h-3.5" />
                  </button>
                  <button
                    type="button"
                    onClick={() => updateReaderSettings({ zoom: 1 })}
                    className="p-0.5 bg-transparent border-0 text-slate-400 hover:text-white cursor-pointer"
                    aria-label="Reset page zoom"
                  >
                    <RotateCcw className="w-3 h-3" />
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}
      </header>

      {/* Main Reading Stage */}
      <main
        onClick={() => setControlsVisible((prev) => !prev)}
        className="flex-1 flex flex-col items-center justify-center p-2 sm:p-6 pt-16 pb-20 min-h-screen cursor-pointer overflow-auto"
      >
        {loadingPages ? (
          <div className="flex flex-col items-center justify-center py-24 space-y-3">
            <Loader2 className="w-9 h-9 text-madder-500 animate-spin" />
            <p className="text-xs font-mono text-slate-400">Loading chapter pages...</p>
          </div>
        ) : pagesError || totalPages === 0 ? (
          <div className="text-center p-10 max-w-md space-y-4">
            <BookOpen className="w-12 h-12 text-slate-500 mx-auto" />
            <h2 className="text-lg font-bold text-white">Chapter Unavailable</h2>
            <p className="text-xs text-slate-400">
              {pagesError || 'Pages for this chapter could not be loaded right now.'}
            </p>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setFailedProviders([]);
                setReloadNonce((n) => n + 1);
              }}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-madder-600 hover:bg-madder-500 text-xs font-semibold text-white transition-colors cursor-pointer"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              <span>Retry</span>
            </button>
          </div>
        ) : readerSettings.mode === 'vertical' ? (
          /* Vertical Webtoon-style strip */
          <div
            className="flex flex-col items-center gap-1.5 w-full transition-all duration-150"
            style={{ maxWidth: `${Math.round(820 * zoomValue)}px` }}
          >
            {pages.map((p, idx) => (
              <div key={p.id} className="relative w-full overflow-hidden bg-black/30">
                <img
                  src={p.imageUrl}
                  alt={p.caption || `Page ${p.pageNumber}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-auto block"
                  loading={idx < 3 ? 'eager' : 'lazy'}
                  onError={() => {
                    if (idx === 0) triggerSilentPageFailover();
                  }}
                />
              </div>
            ))}
          </div>
        ) : (
          /* Horizontal Single / Double spread */
          <div
            className={`flex items-center justify-center gap-3 w-full max-w-6xl transition-transform origin-top duration-150 ${
              readerSettings.direction === 'rtl' ? 'flex-row-reverse' : 'flex-row'
            }`}
            style={
              zoomValue !== 1
                ? { transform: `scale(${zoomValue})`, transformOrigin: 'center top' }
                : undefined
            }
          >
            {visiblePages.map((p, idx) => (
              <div
                key={p.id}
                className="relative rounded-lg overflow-hidden shadow-2xl bg-black/40 border border-white/5"
                style={{
                  maxHeight:
                    readerSettings.fitMode === 'height' && zoomValue === 1
                      ? 'calc(100vh - 120px)'
                      : 'none',
                }}
              >
                <img
                  src={p.imageUrl}
                  alt={p.caption || `Page ${p.pageNumber}`}
                  referrerPolicy="no-referrer"
                  className="w-full h-auto object-contain block mx-auto"
                  style={{
                    maxHeight:
                      readerSettings.fitMode === 'height' && zoomValue === 1
                        ? 'calc(100vh - 120px)'
                        : 'none',
                  }}
                  onError={() => {
                    if (idx === 0) triggerSilentPageFailover();
                  }}
                />
              </div>
            ))}
          </div>
        )}
      </main>

      {/* Left and Right Visual Click Navigation Areas */}
      {readerSettings.mode !== 'vertical' && totalPages > 0 && (
        <>
          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handlePageStep('left');
            }}
            aria-label="Left page turn"
            className="fixed top-1/2 -translate-y-1/2 left-2 z-30 p-2 bg-transparent border-0 flex items-center justify-center text-white/70 hover:text-white transition-opacity opacity-0 hover:opacity-100 drop-shadow cursor-pointer"
          >
            <ChevronLeft className="w-7 h-7" />
          </button>

          <button
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              handlePageStep('right');
            }}
            aria-label="Right page turn"
            className="fixed top-1/2 -translate-y-1/2 right-2 z-30 p-2 bg-transparent border-0 flex items-center justify-center text-white/70 hover:text-white transition-opacity opacity-0 hover:opacity-100 drop-shadow cursor-pointer"
          >
            <ChevronRight className="w-7 h-7" />
          </button>
        </>
      )}

      {/* Bottom Overlay Bar */}
      <footer
        className={`fixed bottom-0 inset-x-0 z-40 transition-transform duration-200 backdrop-blur-md border-t ${
          readerSettings.theme === 'light'
            ? 'bg-white/90 border-slate-200 text-slate-900'
            : 'bg-[#0A0B12]/90 border-white/10 text-white'
        } ${controlsVisible ? 'translate-y-0' : 'translate-y-full'}`}
      >
        <div className="max-w-4xl mx-auto px-4 h-14 flex items-center justify-between gap-4">
          {/* Prev Chapter */}
          <button
            type="button"
            disabled={!prevChapter}
            onClick={() => prevChapter && onNavigate(`/read/${mangaSlug}/${prevChapter.id}`)}
            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 disabled:opacity-30 disabled:pointer-events-none text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <ChevronLeft className="w-4 h-4" />
            <span className="hidden sm:inline">Prev Chapter</span>
          </button>

          {/* Page Indicator & Slider */}
          {readerSettings.mode !== 'vertical' && totalPages > 0 ? (
            <div className="flex items-center gap-3 flex-1 max-w-sm">
              <input
                type="range"
                min="1"
                max={totalPages}
                value={currentPage}
                onChange={(e) => setCurrentPage(Number(e.target.value))}
                className="w-full accent-madder-600"
              />
              <span className="text-xs font-mono font-semibold tabular-nums shrink-0">
                {currentPage} / {totalPages}
              </span>
            </div>
          ) : (
            <span className="text-xs font-mono text-slate-400">
              Vertical Strip Mode · {totalPages} Spreads
            </span>
          )}

          {/* Next Chapter */}
          <button
            type="button"
            disabled={!nextChapter}
            onClick={() => nextChapter && onNavigate(`/read/${mangaSlug}/${nextChapter.id}`)}
            className="inline-flex items-center gap-1.5 p-0 bg-transparent border-0 disabled:opacity-30 disabled:pointer-events-none text-xs font-semibold text-slate-300 hover:text-white transition-colors cursor-pointer"
          >
            <span className="hidden sm:inline">Next Chapter</span>
            <ChevronRight className="w-4 h-4" />
          </button>
        </div>
      </footer>
    </div>
  );
}
