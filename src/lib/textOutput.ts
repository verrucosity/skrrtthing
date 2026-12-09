import { invoke } from "@tauri-apps/api/core";
import {
  completedGimbusGoals,
  gimbusStars,
  gimbusTarget,
  saturdayStars,
  saturdayTarget,
  weeklyStars,
  weeklyTarget,
  GIMBUS_STEP,
  SATURDAY_STEP,
  WEEKLY_STEP,
} from "./weeklyGoal";
import { formatPoints, formatPointsFixed } from "./format";
import { inTauri } from "./env";

export const DEFAULT_WEEKLY_TEMPLATE = "{current} / {target} {stars}";
export const DEFAULT_SATURDAY_TEMPLATE = "{current} / {target} {stars}";
export const DEFAULT_GIMBUS_TEMPLATE = "{current} / {target} {stars}";

/**
 * Render the weekly goal text. `points` already carries fractional bits and
 * cents directly (see goalStore), so {current} always reflects every
 * contribution exactly, down to the cent/bit. A star gets added every time
 * the target crosses another step (57 by default, or the custom override).
 *
 * Placeholders: {current}, {current_decimal}, {target}, {remaining}, {stars}.
 */
export function renderWeeklyText(points: number, template: string, step: number = WEEKLY_STEP): string {
  const target = weeklyTarget(points, step);
  return (template || DEFAULT_WEEKLY_TEMPLATE)
    .replaceAll("{current}", formatPoints(points))
    .replaceAll("{current_decimal}", formatPointsFixed(points))
    .replaceAll("{target}", String(target))
    .replaceAll("{remaining}", formatPoints(target - points))
    .replaceAll("{stars}", weeklyStars(points, step))
    .trimEnd();
}

/**
 * Render the Saturday goal text (only active Sat 7pm - Sun 7pm PT).
 * `saturdayPoints` is the independent Saturday counter from goalStore, not
 * derived live from the weekly total, so this stays exact even after the
 * one-time divide-by-3 snapshot. A star gets added every time Saturday's
 * own target crosses another step (19 by default, or the custom override).
 *
 * Placeholders: {current}, {target}, {stars}.
 */
export function renderSaturdayText(
  saturdayPoints: number,
  template: string,
  step: number = SATURDAY_STEP,
): string {
  const target = saturdayTarget(saturdayPoints, step);
  return (template || DEFAULT_SATURDAY_TEMPLATE)
    .replaceAll("{current}", formatPoints(saturdayPoints))
    .replaceAll("{target}", String(target))
    .replaceAll("{stars}", saturdayStars(saturdayPoints, step))
    .trimEnd();
}

/**
 * Render the Gimbus Gauntlet text (only while Gimbus mode is on). A star gets
 * added every time the counter crosses another step (100 by default, or the
 * custom override), and {days} is that same count as a number.
 *
 * Placeholders: {current}, {target}, {stars}, {days}.
 */
export function renderGimbusText(
  gimbusPoints: number,
  template: string,
  step: number = GIMBUS_STEP,
): string {
  return (template || DEFAULT_GIMBUS_TEMPLATE)
    .replaceAll("{current}", formatPoints(gimbusPoints))
    .replaceAll("{target}", formatPoints(gimbusTarget(gimbusPoints, step)))
    .replaceAll("{stars}", gimbusStars(gimbusPoints, step))
    .replaceAll("{days}", String(completedGimbusGoals(gimbusPoints, step)))
    .trimEnd();
}

/** Write via the Rust side. A no-op outside Tauri (browser dev mode). */
export async function writeTextFile(path: string, contents: string): Promise<void> {
  if (!inTauri) return;
  await invoke("write_text_file", { path, contents });
}
