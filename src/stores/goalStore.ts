import { create } from "zustand";
import type { GoalData, LogEntry, SubTier } from "../types";
import { BITS_PER_POINT, CENTS_PER_POINT, SUB_POINTS, roundPoints } from "../lib/goal";
import { completedWeeklyGoals, SATURDAY_DIVISOR, WEEKLY_STEP, weeklyProgress } from "../lib/weeklyGoal";
import { isInSaturdayWindow, saturdayKey, weeklyKey } from "../lib/weeklyWindow";
import { formatUsd, formatPoints } from "../lib/format";
import { loadData, saveData } from "../lib/storage";
import { useSettingsStore } from "./settingsStore";

const LOG_LIMIT = 500;
const HISTORY_LIMIT = 104; // two years of weeks

/**
 * Whether the Saturday goal should be treated as active right now: either
 * the real time window, or the manual "Force Saturday Mode" override in
 * Settings (an escape hatch in case the time-based check ever misfires).
 */
function saturdayActive(now: Date): boolean {
  return isInSaturdayWindow(now) || useSettingsStore.getState().saturdayForced;
}

function emptyData(now = new Date()): GoalData {
  return {
    points: 0,
    stats: {
      totalBits: 0,
      totalSubs: 0,
      totalGiftSubs: 0,
      totalDonations: 0,
      totalDonationCents: 0,
      pointsFromBits: 0,
      pointsFromSubs: 0,
      pointsFromDonations: 0,
    },
    week: {
      start: weeklyKey(now),
      startPoints: 0,
      points: 0,
      bits: 0,
      subs: 0,
      donationCents: 0,
      pointsFromBits: 0,
      pointsFromSubs: 0,
      pointsFromDonations: 0,
    },
    saturday: {
      windowStart: null,
      points: 0,
    },
    gimbusPoints: 0,
    history: [],
    log: [],
  };
}

function tierLabel(tier: SubTier): string {
  return { "1000": "Tier 1", "2000": "Tier 2", "3000": "Tier 3" }[tier];
}

/**
 * Figures out whether the Saturday window just opened or just closed, and
 * returns the state changes for that transition (or null if nothing
 * changed). Opening the window takes a one-time snapshot: whatever the
 * weekly "left number" is right now gets divided by 3 once, and that's
 * where Saturday starts. Closing it just clears things out so next
 * Saturday starts clean.
 */
function syncSaturdayWindow(
  data: Pick<GoalData, "week" | "saturday">,
  now: Date,
): Partial<GoalData> | null {
  const inWindow = saturdayActive(now);

  if (inWindow) {
    const key = saturdayKey(now);
    if (data.saturday.windowStart === key) return null; // already snapshotted this window
    const weeklyStep = useSettingsStore.getState().weeklyStepOverride ?? WEEKLY_STEP;
    const weeklyLeft = weeklyProgress(data.week.points, weeklyStep).done;
    return {
      saturday: {
        windowStart: key,
        points: roundPoints(weeklyLeft / SATURDAY_DIVISOR),
      },
    };
  }

  if (data.saturday.windowStart !== null) {
    return { saturday: { windowStart: null, points: 0 } };
  }
  return null;
}

interface GoalStore extends GoalData {
  hydrated: boolean;
  hydrate(): Promise<void>;
  addBits(bits: number, meta?: { user?: string; via?: string }): void;
  addSub(tier: SubTier, meta?: { user?: string; isResub?: boolean; months?: number }): void;
  addGiftSubs(tier: SubTier, count: number, meta?: { user?: string }): void;
  addDonation(cents: number, meta?: { user?: string; formatted?: string }): void;
  rolloverIfNeeded(now?: Date): void;
  clearLog(): void;
  resetEverything(): void;
  setPoints(points: number): void;
  setSaturdayPoints(points: number): void;
  setGimbusPoints(points: number): void;
}

export const useGoalStore = create<GoalStore>((set, get) => {
  /** Apply a contribution: bump the counter, weekly window, Saturday window and log, then persist. */
  function apply(
    points: number,
    entry: Omit<LogEntry, "id" | "at" | "points">,
    patch: (data: GoalData) => Partial<GoalData>,
  ): void {
    const now = new Date();
    set((state) => {
      const satSync = syncSaturdayWindow(state, now);
      const afterSync = satSync ? { ...state, ...satSync } : state;
      const changes = patch(afterSync);

      // While Gimbus mode is on it takes over completely: the contribution
      // goes to the Gimbus counter, and both weekly and Saturday sit still.
      const inGimbus = useSettingsStore.getState().gimbusActive;

      // Once Saturday has actually been snapshotted for this window, a
      // contribution counts ONLY toward Saturday. Weekly freezes at
      // whatever it was when the window opened, it doesn't get this
      // contribution at all, not even after Saturday closes.
      const saturday = changes.saturday ?? afterSync.saturday;
      const inSnapshottedSaturday =
        !inGimbus && saturdayActive(now) && saturday.windowStart === saturdayKey(now);
      const saturdayNext = inSnapshottedSaturday
        ? { ...saturday, points: roundPoints(saturday.points + points) }
        : saturday;

      return {
        ...changes,
        points: inSnapshottedSaturday ? afterSync.points : roundPoints(afterSync.points + points),
        week: {
          ...afterSync.week,
          ...changes.week,
          points: inSnapshottedSaturday || inGimbus
            ? afterSync.week.points
            : roundPoints(afterSync.week.points + points),
        },
        saturday: saturdayNext,
        gimbusPoints: inGimbus ? roundPoints(afterSync.gimbusPoints + points) : afterSync.gimbusPoints,
        log: [
          { id: crypto.randomUUID(), at: now.toISOString(), points, ...entry },
          ...afterSync.log,
        ].slice(0, LOG_LIMIT),
      };
    });
    persist();
  }

  function persist(): void {
    const s = get();
    const data: GoalData = {
      points: s.points,
      stats: s.stats,
      week: s.week,
      saturday: s.saturday,
      gimbusPoints: s.gimbusPoints,
      history: s.history,
      log: s.log,
    };
    saveData(data);
  }

  return {
    ...emptyData(),
    hydrated: false,

    async hydrate() {
      const saved = await loadData<GoalData>();
      if (saved) {
        // The old Starting Point logic (before week.points became the
        // displayed number) could push week.points or the lifetime total
        // negative behind the scenes without it ever being visible. Clamp
        // both back to 0 on load so any old corruption self-heals instead
        // of showing up as a negative goal number.
        const points = Math.max(0, saved.points ?? 0);
        const week = { ...saved.week, points: Math.max(0, saved.week?.points ?? 0) };
        set({ ...emptyData(), ...saved, points, week });
      }
      set({ hydrated: true });
      get().rolloverIfNeeded();
    },

    addBits(bits, meta = {}) {
      if (bits <= 0) return;
      const points = roundPoints(bits / BITS_PER_POINT);
      const detailParts = [meta.user, meta.via].filter(Boolean);
      apply(
        points,
        {
          kind: "bits",
          label: `${bits.toLocaleString("en-US")} Bits`,
          detail: detailParts.join(" · ") || undefined,
        },
        (s) => ({
          stats: {
            ...s.stats,
            totalBits: s.stats.totalBits + bits,
            pointsFromBits: roundPoints(s.stats.pointsFromBits + points),
          },
          week: {
            ...s.week,
            bits: s.week.bits + bits,
            pointsFromBits: roundPoints((s.week.pointsFromBits ?? 0) + points),
          },
        }),
      );
    },

    addSub(tier, meta = {}) {
      const points = SUB_POINTS[tier];
      const label = meta.isResub ? `${tierLabel(tier)} Resub` : `${tierLabel(tier)} Sub`;
      const detailParts = [
        meta.user,
        meta.isResub && meta.months ? `${meta.months} months` : null,
      ].filter(Boolean);
      apply(
        points,
        { kind: "sub", label, detail: detailParts.join(" · ") || undefined },
        (s) => ({
          stats: {
            ...s.stats,
            totalSubs: s.stats.totalSubs + 1,
            pointsFromSubs: roundPoints(s.stats.pointsFromSubs + points),
          },
          week: {
            ...s.week,
            subs: s.week.subs + 1,
            pointsFromSubs: roundPoints((s.week.pointsFromSubs ?? 0) + points),
          },
        }),
      );
    },

    addGiftSubs(tier, count, meta = {}) {
      if (count <= 0) return;
      const points = SUB_POINTS[tier] * count;
      apply(
        points,
        {
          kind: "gift-sub",
          label: count === 1 ? `Gifted ${tierLabel(tier)} Sub` : `${count}x Gifted ${tierLabel(tier)} Subs`,
          detail: meta.user,
        },
        (s) => ({
          stats: {
            ...s.stats,
            totalSubs: s.stats.totalSubs + count,
            totalGiftSubs: s.stats.totalGiftSubs + count,
            pointsFromSubs: roundPoints(s.stats.pointsFromSubs + points),
          },
          week: {
            ...s.week,
            subs: s.week.subs + count,
            pointsFromSubs: roundPoints((s.week.pointsFromSubs ?? 0) + points),
          },
        }),
      );
    },

    addDonation(cents, meta = {}) {
      if (cents <= 0) return;
      const points = roundPoints(cents / CENTS_PER_POINT);
      const detailParts = [meta.user].filter(Boolean);
      apply(
        points,
        {
          kind: "donation",
          label: `Donation ${meta.formatted ?? formatUsd(cents)}`,
          detail: detailParts.join(" · ") || undefined,
        },
        (s) => ({
          stats: {
            ...s.stats,
            totalDonations: s.stats.totalDonations + 1,
            totalDonationCents: s.stats.totalDonationCents + cents,
            pointsFromDonations: roundPoints(s.stats.pointsFromDonations + points),
          },
          week: {
            ...s.week,
            donationCents: s.week.donationCents + cents,
            pointsFromDonations: roundPoints((s.week.pointsFromDonations ?? 0) + points),
          },
        }),
      );
    },

    /**
     * Runs on a timer and on hydrate. Handles the weekly stats window
     * rollover, and also checks whether the Saturday window needs to open
     * or close even when no contribution has come in to trigger it.
     */
    rolloverIfNeeded(now = new Date()) {
      const state = get();

      const satSync = syncSaturdayWindow(state, now);
      if (satSync) set(satSync);

      const key = weeklyKey(now);
      if (state.week.start === key) {
        if (satSync) persist();
        return;
      }

      // During a Gimbus Gauntlet the contribution breakdown keeps building
      // across weeks instead of starting over with the rest.
      const { gimbusActive } = useSettingsStore.getState();

      // Archive the finished week (skip completely empty ones) and start fresh.
      const history = [...state.history];
      if (state.week.points > 0) {
        history.unshift({
          start: state.week.start,
          points: state.week.points,
          goalsCompleted: completedWeeklyGoals(
            state.week.points,
            useSettingsStore.getState().weeklyStepOverride ?? WEEKLY_STEP,
          ),
        });
      }
      set({
        history: history.slice(0, HISTORY_LIMIT),
        week: {
          start: key,
          startPoints: state.points,
          points: 0,
          bits: 0,
          subs: 0,
          donationCents: 0,
          pointsFromBits: gimbusActive ? (state.week.pointsFromBits ?? 0) : 0,
          pointsFromSubs: gimbusActive ? (state.week.pointsFromSubs ?? 0) : 0,
          pointsFromDonations: gimbusActive ? (state.week.pointsFromDonations ?? 0) : 0,
        },
      });
      persist();
    },

    clearLog() {
      set({ log: [] });
      persist();
    },

    resetEverything() {
      set(emptyData());
      persist();
    },

    /**
     * Manually set the weekly goal counter to a specific value, e.g. when
     * first linking a channel that already has an existing goal in
     * progress, or correcting it mid-week. This is the number the goal
     * widget actually displays. Logs the change so it's visible in the
     * Event Log, but doesn't touch stats (bits/subs/donations totals)
     * since this isn't a real contribution, just a correction. Also nudges
     * the lifetime total by the same delta so it stays consistent, and
     * clears any Saturday snapshot so it gets recomputed fresh off the
     * corrected number next time the window is active.
     */
    setPoints(points) {
      if (!Number.isFinite(points) || points < 0) return;
      const rounded = roundPoints(points);
      set((state) => {
        const delta = roundPoints(rounded - state.week.points);
        return {
          points: roundPoints(state.points + delta),
          week: { ...state.week, points: rounded },
          saturday: { windowStart: null, points: 0 },
          log: [
            {
              id: crypto.randomUUID(),
              at: new Date().toISOString(),
              kind: "manual" as const,
              label: "Manual adjustment",
              detail: `Set to ${formatPoints(rounded)}`,
              points: delta,
            },
            ...state.log,
          ].slice(0, LOG_LIMIT),
        };
      });
      persist();
    },

    /**
     * Manually set the Saturday counter directly, bypassing the automatic
     * weekly-leftover/3 snapshot. Doesn't touch the weekly counter or
     * stats. Marks the window as already-snapshotted for right now so the
     * next sync doesn't immediately overwrite it with a fresh /3 snapshot.
     */
    setSaturdayPoints(points) {
      if (!Number.isFinite(points) || points < 0) return;
      const rounded = roundPoints(points);
      set((state) => {
        const delta = roundPoints(rounded - state.saturday.points);
        return {
          saturday: { windowStart: saturdayKey(new Date()), points: rounded },
          log: [
            {
              id: crypto.randomUUID(),
              at: new Date().toISOString(),
              kind: "manual" as const,
              label: "Manual adjustment (Saturday)",
              detail: `Set to ${formatPoints(rounded)}`,
              points: delta,
            },
            ...state.log,
          ].slice(0, LOG_LIMIT),
        };
      });
      persist();
    },

    /**
     * Manually set the Gimbus counter, e.g. to pick up a gauntlet that's
     * already in progress or to start a new one at 0. Doesn't touch the
     * weekly, Saturday or lifetime numbers.
     */
    setGimbusPoints(points) {
      if (!Number.isFinite(points) || points < 0) return;
      const rounded = roundPoints(points);
      set((state) => {
        const delta = roundPoints(rounded - state.gimbusPoints);
        return {
          gimbusPoints: rounded,
          log: [
            {
              id: crypto.randomUUID(),
              at: new Date().toISOString(),
              kind: "manual" as const,
              label: "Manual adjustment (Gimbus)",
              detail: `Set to ${formatPoints(rounded)}`,
              points: delta,
            },
            ...state.log,
          ].slice(0, LOG_LIMIT),
        };
      });
      persist();
    },
  };
});
