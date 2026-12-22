/**
 * Round half away from zero. `Math.round` sends -2.5 to -2 and the reference
 * sends it to -3; the difference is one pixel on every shape drawn off the left
 * or top edge.
 */
export function roundAway(value: number): number {
  // Subtracting from 0 keeps -0 out of points and rects.
  return value < 0 ? 0 - Math.floor(-value + 0.5) : Math.floor(value + 0.5);
}

/** Clamp, with NaN landing on the lower bound so a bad input cannot spread. */
export function clamp(value: number, low: number, high: number): number {
  return value > low ? (value < high ? value : high) : low;
}

/** Clamp to whole numbers. */
export function clampInt(value: number, low: number, high: number): number {
  return Math.trunc(clamp(value, low, high));
}
