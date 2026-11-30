import React, { useId } from 'react';

interface BrandLogoProps {
  size?: number;
  className?: string;
  variant?: 'tile' | 'mark';
}

/**
 * TwinTails abstract emblem: two fluid tapered tails sweeping from opposite arcs
 * and converging seamlessly into a single luminous point.
 */
export function BrandLogo({ size = 30, className = '', variant = 'tile' }: BrandLogoProps) {
  const uid = useId().replace(/:/g, '');
  const leftGradId = `tt-tail-left-${uid}`;
  const rightGradId = `tt-tail-right-${uid}`;
  const knotGradId = `tt-knot-${uid}`;

  if (variant === 'mark') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="4 4 28 28"
        fill="none"
        aria-hidden="true"
        className={`shrink-0 ${className}`}
      >
        <defs>
          <linearGradient id={leftGradId} x1="6" y1="6" x2="20" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#F47284" />
            <stop offset="55%" stopColor="#C4253B" />
            <stop offset="100%" stopColor="#851324" />
          </linearGradient>
          <linearGradient id={rightGradId} x1="30" y1="6" x2="16" y2="30" gradientUnits="userSpaceOnUse">
            <stop offset="0%" stopColor="#FFE0E5" />
            <stop offset="45%" stopColor="#E64D62" />
            <stop offset="100%" stopColor="#A51C30" />
          </linearGradient>
          <radialGradient id={knotGradId} cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor="#FFF1F3" />
            <stop offset="100%" stopColor="#E64D62" />
          </radialGradient>
        </defs>

        {/* Left sweeping tail curving inward and uniting at the base */}
        <path
          d="M8.5 8.5C5.6 13.8 6.8 21.3 13.4 25.4C15.5 26.7 17.5 27.6 18 29.8C15.2 26.9 11.4 23.2 11.2 17.7C11.1 14.3 12.6 11.6 15.1 10.3C12.7 9.4 10.2 8.9 8.5 8.5Z"
          fill={`url(#${leftGradId})`}
        />

        {/* Right sweeping tail mirroring and intertwining seamlessly into the left */}
        <path
          d="M27.5 8.5C30.4 13.8 29.2 21.3 22.6 25.4C20.5 26.7 18.5 27.6 18 29.8C20.8 26.9 24.6 23.2 24.8 17.7C24.9 14.3 23.4 11.6 20.9 10.3C23.3 9.4 25.8 8.9 27.5 8.5Z"
          fill={`url(#${rightGradId})`}
        />

        {/* Inner twin ribbon filaments meeting at the center convergence */}
        <path
          d="M12.8 12.4C13.6 18.4 16.2 22.2 18 26.2C19.8 22.2 22.4 18.4 23.2 12.4"
          stroke="#F7A1AE"
          strokeOpacity="0.85"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
        />

        {/* Luminous convergence point where the two tails meet */}
        <circle cx="18" cy="27.2" r="2" fill={`url(#${knotGradId})`} />
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 36 36"
      fill="none"
      aria-hidden="true"
      className={`shrink-0 ${className}`}
    >
      <defs>
        <linearGradient id={leftGradId} x1="6" y1="6" x2="20" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#F47284" />
          <stop offset="55%" stopColor="#C4253B" />
          <stop offset="100%" stopColor="#851324" />
        </linearGradient>
        <linearGradient id={rightGradId} x1="30" y1="6" x2="16" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFE0E5" />
          <stop offset="45%" stopColor="#E64D62" />
          <stop offset="100%" stopColor="#A51C30" />
        </linearGradient>
        <radialGradient id={knotGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor="#FFF1F3" />
          <stop offset="100%" stopColor="#E64D62" />
        </radialGradient>
      </defs>

      {/* Subtle Obsidian-Crimson Tile */}
      <rect width="36" height="36" rx="9" fill="#13070A" />
      <rect
        x="0.75"
        y="0.75"
        width="34.5"
        height="34.5"
        rx="8.25"
        stroke="#A51C30"
        strokeOpacity="0.38"
        strokeWidth="1.2"
      />

      {/* Left sweeping tail curving inward and uniting at the base */}
      <path
        d="M8.5 8.5C5.6 13.8 6.8 21.3 13.4 25.4C15.5 26.7 17.5 27.6 18 29.8C15.2 26.9 11.4 23.2 11.2 17.7C11.1 14.3 12.6 11.6 15.1 10.3C12.7 9.4 10.2 8.9 8.5 8.5Z"
        fill={`url(#${leftGradId})`}
      />

      {/* Right sweeping tail mirroring and intertwining seamlessly into the left */}
      <path
        d="M27.5 8.5C30.4 13.8 29.2 21.3 22.6 25.4C20.5 26.7 18.5 27.6 18 29.8C20.8 26.9 24.6 23.2 24.8 17.7C24.9 14.3 23.4 11.6 20.9 10.3C23.3 9.4 25.8 8.9 27.5 8.5Z"
        fill={`url(#${rightGradId})`}
      />

      {/* Inner twin ribbon filaments meeting at the center convergence */}
      <path
        d="M12.8 12.4C13.6 18.4 16.2 22.2 18 26.2C19.8 22.2 22.4 18.4 23.2 12.4"
        stroke="#F7A1AE"
        strokeOpacity="0.75"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />

      {/* Luminous convergence point where the two tails meet */}
      <circle cx="18" cy="27.2" r="2" fill={`url(#${knotGradId})`} />
    </svg>
  );
}
