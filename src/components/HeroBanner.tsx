import React, { useEffect, useRef, useState } from 'react';
import { Info, Play, Star } from 'lucide-react';
import type { Anime } from '../types/anime';

interface HeroBannerProps {
  featured: Anime[];
  onWatch: (anime: Anime) => void;
  onDetails?: (anime: Anime) => void;
}

export function HeroBanner({ featured, onWatch, onDetails }: HeroBannerProps) {
  const [index, setIndex] = useState(0);
  const touchStartX = useRef<number | null>(null);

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

  return (
    <section
      aria-label="Featured anime"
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
      className="group relative w-full min-h-[310px] sm:min-h-[540px] lg:min-h-[620px] flex items-end overflow-hidden bg-[#07070B]"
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
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-r from-[#07070B]/90 via-[#07070B]/50 to-transparent" />
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-[#07070B] via-[#07070B]/30 to-[#07070B]/20" />

      {/* Click-to-Details Backdrop Surface */}
      <button
        type="button"
        onClick={openDetailsHandler}
        aria-label={`View details for ${current.title}`}
        className="absolute inset-0 z-10 w-full h-full cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-madder-500"
      />

      <div className="pointer-events-none relative z-20 max-w-[1440px] w-full mx-auto px-4 sm:px-8 pt-20 sm:pt-28 pb-6 sm:pb-12 lg:pb-14">
        <div className="max-w-2xl space-y-2.5 sm:space-y-4">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[11px] sm:text-xs font-mono tabular-nums text-slate-300">
            <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
              <Star className="w-3.5 h-3.5 fill-current" />
              {current.communityRating.toFixed(1)}
            </span>
            <span aria-hidden="true">·</span>
            <span>{current.releaseYear}</span>
            <span aria-hidden="true">·</span>
            <span>{current.type}</span>
            <span aria-hidden="true">·</span>
            <span>
              {current.type === 'Movie' ? 'Feature Film' : `${current.episodeCount} Episodes`}
            </span>
          </div>

          <h1
            className="font-display text-2xl sm:text-5xl lg:text-6xl font-bold tracking-tight text-white leading-[1.06]"
            style={{ textWrap: 'balance' }}
          >
            {current.title}
          </h1>

          <p className="hidden sm:block text-sm sm:text-base text-slate-200/90 leading-relaxed line-clamp-2 max-w-xl">
            {current.synopsis}
          </p>

          <div className="pointer-events-auto relative z-30 flex flex-wrap items-center gap-3 pt-1">
            <button
              type="button"
              onClick={openDetailsHandler}
              className="inline-flex items-center gap-2 px-4 py-2 sm:px-5 sm:py-2.5 rounded-lg bg-madder-600 hover:bg-madder-500 text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-madder-300"
            >
              <Info className="w-4 h-4" />
              <span>Details & Episodes</span>
            </button>
            <button
              type="button"
              onClick={() => onWatch(current)}
              className="inline-flex items-center gap-2 px-4 py-2 sm:px-5 sm:py-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-white text-xs sm:text-sm font-semibold whitespace-nowrap shrink-0 backdrop-blur-sm transition-colors cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/60"
            >
              <Play className="w-4 h-4 fill-current" />
              <span>Play Ep. 1</span>
            </button>
          </div>
        </div>

        {/* Slide Controls */}
        {featured.length > 1 && (
          <div className="pointer-events-auto relative z-30 mt-4 sm:mt-6 flex items-center">
            <div className="flex items-center gap-2" role="tablist" aria-label="Featured anime slides">
              {featured.map((item, i) => (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={i === index}
                  aria-label={`Show ${item.title}`}
                  onClick={() => setIndex(i)}
                  className={`h-2 rounded-full transition-all duration-200 cursor-pointer ${
                    i === index ? 'w-9 bg-madder-500' : 'w-2.5 bg-white/30 hover:bg-white/60'
                  }`}
                />
              ))}
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
