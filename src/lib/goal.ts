import type { SubTier } from "../types";

export const BITS_PER_POINT = 600;
export const CENTS_PER_POINT = 600; // $6.00

export const SUB_POINTS: Record<SubTier, number> = {
  "1000": 1,
  "2000": 2,
  "3000": 6,
};

/**
 * Clean up floating-point noise (like 0.1 + 0.2 = 0.30000000000000004)
 * without discarding real precision. One bit and one cent are each exactly
 * 1/600 of a point, so every stored value is snapped to a whole number of
 * those. Rounding to a fixed number of decimals instead lets repeating ones
 * drift, so that 300 donations of $2 add up to 99.9999 and miss the goal.
 * Only display formatting (formatPoints, formatPointsFixed in format.ts)
 * rounds to 2 decimal places for showing.
 */
export function roundPoints(n: number): number {
  return Math.round(n * BITS_PER_POINT) / BITS_PER_POINT;
}
