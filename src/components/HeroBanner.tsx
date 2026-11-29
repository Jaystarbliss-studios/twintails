import React, { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Film, Play, Tv } from 'lucide-react';
import type { Anime } from '../types/anime';
import { formatSeasonSummary, pickRandomSlideIndex } from '../utils/catalogLogic';

const HERO_LAST_START_KEY = 'twintails_hero_last_start_idx';

interface HeroBannerProps {
  featured: Anime[];
  onWatch: (anime: Anime) => void;
  onDetails?: (anime: Anime) => void;
}

function getInitialRandomSlideIndex(length: number): number {
  if (length <= 1) return 0;
  let lastIndex: number | null = null;
  try {
    const raw = sessionStorage.getItem(HERO_LAST_START_KEY);
    if (raw !== null) {
      const parsed = Number.parseInt(raw, 10);
      if (Number.isInteger(parsed)) lastIndex = parsed;
    }
  } catch {
    // ignore storage access issues
  }
  const chosen = pickRandomSlideIndex(length, lastIndex);
  try {
    sessionStorage.setItem(HERO_LAST_START_KEY, String(chosen));
  } catch {
    // ignore storage access issues
  }
  return chosen;
}

export function HeroBanner({ featured, onWatch, onDetails }: HeroBannerProps) {
  const initializedRandomRef = useRef(featured.length > 0);
  const [index, setIndex] = useState<number>(() => getInitialRandomSlideIndex(featured.length));
  const touchStartX = useRef<number | null>(null);

  // If featured list hydrates asynchronously after mount, pick a random starting slide once
  useEffect(() => {
    if (!initializedRandomRef.current && featured.length > 0) {
      initializedRandomRef.current = true;
      setIndex(getInitialRandomSlideIndex(featured.length));
    }
  }, [featured.length]);

  useEffect(() => {
    if (featured.length <= 1) return;
    const timer = window.setInterval(() => {
      setIndex((prev) => (prev + 1) % featured.length);
    }, 8000);
    return () => window.clearInterval(timer);
  }, [featured.length]);

  useEffect(() => {
    if (index >= featured.length && featured.length > 0) {
      setIndex(0);
    }
  }, [featured.length, index]);

  const current = featured[index] || featured[0];
  const targetHeroImg = current
    ? current.coverImage || current.fallbackCoverImage || current.posterImage || ''
    : '';
  const [heroImgSrc, setHeroImgSrc] = useState(targetHeroImg);

  useEffect(() => {
    setHeroImgSrc(targetHeroImg);
  }, [current?.id, targetHeroImg]);

  if (!current) return null;

  const openDetailsHandler = () => {
    if (onDetails) {
      onDetails(current);
    } else {
      onWatch(current);
    }
  };

  const seasonSummary = formatSeasonSummary(current);
  const briefGenres = current.genres.slice(0, 3).join(', ');
  const isMovie = current.type === 'Movie';

  const goPrev = () => {
    if (featured.length <= 1) return;
    setIndex((prev) => (prev - 1 + featured.length) % featured.length);
  };

  const goNext = () => {
    if (featured.length <= 1) return;
    setIndex((prev) => (prev + 1) % featured.length);
  };

  return (
    <section
      aria-label="Trending anime slideshow"
      onTouchStart={(e) => {
        touchStartX.current = e.touches[0]?.clientX ?? null;
      }}
      onTouchEnd={(e) => {
        if (touchStartX.current === null || featured.length <= 1) return;
        const delta = (e.changedTouches[0]?.clientX ?? touchStartX.current) - touchStartX.current;
        touchStartX.current = null;
        if (Math.abs(delta) > 40) {
          setIndex((prev) =>
            delta < 0 ? (prev + 1) % featured.length : (prev - 1 + featured.length) % featured.length
          );
        }
      }}
      className="group relative w-full min-h-[340px] sm:min-h-[520px] lg:min-h-[600px] flex items-end overflow-hidden bg-[#07070B]"
    >
      {/* Background Cover Artwork */}
      <img
        key={current.id}
        src={heroImgSrc}
        alt={current.title}
        referrerPolicy="no-referrer"
        onError={() => {
          const fallback = current.fallbackCoverImage || current.fallbackPosterImage;
          if (fallback && heroImgSrc !== fallback) {
            setHeroImgSrc(fallback);
          }
        }}
        className="absolute inset-0 w-full h-full object-cover object-center transition-transform duration-500 group-hover:scale-[1.02]"
      />

      {/* Measured Contrast Scrims */}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#07070B]/92 via-[#07070B]/55 to-transparent" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#07070B] via-[#07070B]/35 to-[#07070B]/20" />

      {/* Click-to-Details Backdrop Surface */}
      <button
        type="button"
        onClick={openDetailsHandler}
        aria-label={`View details for ${current.title}`}
        className="absolute inset-0 z-10 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-madder-500"
      />

      <div className="pointer-events-none relative z-20 max-w-[1440px] w-full mx-auto px-4 sm:px-8 pt-20 sm:pt-28 pb-6 sm:pb-12 lg:pb-14">
        <div className="max-w-2xl space-y-2.5 sm:space-y-3.5">
          {/* Title */}
          <h1
            className="font-display text-2xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.08]"
            style={{ textWrap: 'balance' }}
          >
            {current.title}
          </h1>

          {/* Brief Info Line: [Icon] | Seasons | Brief Genres */}
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-xs sm:text-sm text-slate-300 font-medium">
            <span
              className="inline-flex items-center text-slate-200 shrink-0"
              aria-hidden="true"
            >
              {isMovie ? <Film className="w-4 h-4" /> : <Tv className="w-4 h-4" />}
            </span>
            <span className="text-slate-500" aria-hidden="true">|</span>
            <span className="text-slate-100 font-mono tabular-nums whitespace-nowrap">
              {seasonSummary}
            </span>
            {briefGenres && (
              <>
                <span className="text-slate-500" aria-hidden="true">|</span>
                <span className="text-slate-300 truncate max-w-[230px] sm:max-w-md">
                  {briefGenres}
                </span>
              </>
            )}
          </div>

          {/* Single Primary CTA: Watch Now -> Details Page */}
          <div className="pointer-events-auto relative z-30 flex items-center pt-1.5">
            <button
              type="button"
              onClick={openDetailsHandler}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2.5 sm:px-6 sm:py-3 rounded-lg bg-madder-600 hover:bg-madder-500 active:scale-[0.98] text-white text-sm font-semibold whitespace-nowrap shrink-0 transition-all cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-300 shadow-lg shadow-madder-950/50"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Watch Now</span>
            </button>
          </div>
        </div>

        {/* Slide Controls */}
        {featured.length > 1 && (
          <div className="pointer-events-auto relative z-30 mt-5 sm:mt-7 flex items-center justify-between gap-4">
            <div
              className="flex flex-wrap items-center gap-1.5 sm:gap-2"
              role="tablist"
              aria-label="Trending anime slides"
            >
              {featured.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={i === index}
                  aria-label={`Show ${item.title}`}
                  onClick={() => setIndex(i)}
                  className={`h-1.5 sm:h-2 rounded-full transition-all duration-200 cursor-pointer ${
                    i === index
                      ? 'w-6 sm:w-8 bg-madder-500'
                      : 'w-1.5 sm:w-2.5 bg-white/30 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>

            <div className="hidden sm:flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={goPrev}
                aria-label="Previous trending anime"
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center backdrop-blur-sm transition-colors cursor-pointer"
              >
                <ChevronLeft className="w-4 h-4" />
              </button>
              <button
                type="button"
                onClick={goNext}
                aria-label="Next trending anime"
                className="w-9 h-9 rounded-full bg-white/10 hover:bg-white/20 text-white flex items-center justify-center backdrop-blur-sm transition-colors cursor-pointer"
              >
                <ChevronRight className="w-4 h-4" />
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
