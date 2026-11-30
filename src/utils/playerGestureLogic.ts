export type DesktopClickZone = 'left' | 'center' | 'right';
export type MobileSwipeZone = 'volume' | 'brightness';

export const DESKTOP_LEFT_ZONE_MAX = 0.3;
export const DESKTOP_RIGHT_ZONE_MIN = 0.7;

export const MIN_BRIGHTNESS = 0.2;
export const MAX_BRIGHTNESS = 1.5;
export const DEFAULT_BRIGHTNESS = 1.0;

export const MIN_VOLUME = 0;
export const MAX_VOLUME = 1;

export const HOLD_SPEED_DELAY_MS = 280;
export const HOLD_PLAYBACK_RATE = 2;
export const SEEK_STEP_SECONDS = 10;
export const SEEK_ACCUMULATE_WINDOW_MS = 900;
export const SWIPE_ACTIVATION_THRESHOLD_PX = 14;

export function resolveDesktopClickZone(normalizedX: number): DesktopClickZone {
  const clamped = Math.max(0, Math.min(1, normalizedX));
  if (clamped < DESKTOP_LEFT_ZONE_MAX) return 'left';
  if (clamped > DESKTOP_RIGHT_ZONE_MIN) return 'right';
  return 'center';
}

export function resolveMobileSwipeZone(normalizedX: number): MobileSwipeZone {
  const clamped = Math.max(0, Math.min(1, normalizedX));
  return clamped < 0.5 ? 'volume' : 'brightness';
}

/**
 * Maps screen client coordinates into visual [0, 1] player coordinates,
 * accounting for 90-degree clockwise CSS landscape rotation on portrait phones.
 */
export function mapSurfaceCoordinates(params: {
  clientX: number;
  clientY: number;
  rect: { left: number; top: number; width: number; height: number };
  isCssRotated: boolean;
}): { normalizedX: number; normalizedY: number } {
  const { clientX, clientY, rect, isCssRotated } = params;
  if (rect.width <= 0 || rect.height <= 0) {
    return { normalizedX: 0.5, normalizedY: 0.5 };
  }

  if (isCssRotated) {
    // 90deg clockwise rotation:
    // visual left -> right maps to screen top -> bottom (clientY)
    // visual top -> bottom maps to screen right -> left (rect.left + rect.width - clientX)
    const normalizedX = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
    const normalizedY = Math.max(
      0,
      Math.min(1, (rect.left + rect.width - clientX) / rect.width)
    );
    return { normalizedX, normalizedY };
  }

  const normalizedX = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  const normalizedY = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
  return { normalizedX, normalizedY };
}

/**
 * Computes visual vertical (upward positive) and horizontal (rightward positive)
 * movement deltas in pixels, properly rotated for 90deg clockwise CSS fullscreen.
 */
export function computeVisualSwipeDeltas(params: {
  startX: number;
  startY: number;
  currentX: number;
  currentY: number;
  isCssRotated: boolean;
}): { deltaRightPx: number; deltaUpPx: number } {
  const dx = params.currentX - params.startX;
  const dy = params.currentY - params.startY;
  if (params.isCssRotated) {
    // Under 90deg clockwise rotation:
    // moving visually right => screen Y increases (+dy)
    // moving visually up => screen X increases (+dx)
    return {
      deltaRightPx: dy,
      deltaUpPx: dx,
    };
  }
  return {
    deltaRightPx: dx,
    deltaUpPx: -dy,
  };
}

export function isVerticalSwipeGesture(
  deltaRightPx: number,
  deltaUpPx: number,
  thresholdPx = SWIPE_ACTIVATION_THRESHOLD_PX
): boolean {
  const absUp = Math.abs(deltaUpPx);
  const absRight = Math.abs(deltaRightPx);
  return absUp >= thresholdPx && absUp > absRight * 1.15;
}

export function computeAdjustedVolume(
  startVolume: number,
  deltaUpPx: number,
  fullRangePx = 180
): number {
  const safeRange = Math.max(60, fullRangePx);
  const next = startVolume + deltaUpPx / safeRange;
  return Math.round(Math.max(MIN_VOLUME, Math.min(MAX_VOLUME, next)) * 100) / 100;
}

export function computeAdjustedBrightness(
  startBrightness: number,
  deltaUpPx: number,
  fullRangePx = 180
): number {
  const safeRange = Math.max(60, fullRangePx);
  const span = MAX_BRIGHTNESS - MIN_BRIGHTNESS;
  const next = startBrightness + (deltaUpPx / safeRange) * span;
  return Math.round(Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, next)) * 100) / 100;
}

export function brightnessToPercent(brightness: number): number {
  const clamped = Math.max(MIN_BRIGHTNESS, Math.min(MAX_BRIGHTNESS, brightness));
  return Math.round(clamped * 100);
}

export function accumulateSeekDelta(
  currentAccumulated: number,
  stepSeconds: number
): number {
  if (currentAccumulated === 0) return stepSeconds;
  // If user switches seek direction, reset cleanly to the new step
  if (Math.sign(currentAccumulated) !== Math.sign(stepSeconds)) {
    return stepSeconds;
  }
  return currentAccumulated + stepSeconds;
}

export function formatSeekBadgeLabel(deltaSeconds: number): string {
  const rounded = Math.round(deltaSeconds);
  const sign = rounded >= 0 ? '+' : '-';
  const abs = Math.abs(rounded);
  return `${sign}${abs} ${abs === 1 ? 'second' : 'seconds'}`;
}
