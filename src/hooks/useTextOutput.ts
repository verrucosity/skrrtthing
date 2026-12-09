import { useEffect } from "react";
import { useGoalStore } from "../stores/goalStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useTextOutputStore } from "../stores/textOutputStore";
import { renderWeeklyText, renderSaturdayText, renderGimbusText, writeTextFile } from "../lib/textOutput";
import { isInSaturdayWindow } from "../lib/weeklyWindow";
import { WEEKLY_STEP, SATURDAY_STEP, GIMBUS_STEP } from "../lib/weeklyGoal";

const REFRESH_MS = 5000;

async function sync(): Promise<void> {
  const state = useGoalStore.getState();
  const settings = useSettingsStore.getState();
  const status = useTextOutputStore.getState();

  // One file: shows the Gimbus goal while Gimbus mode is on. Otherwise the
  // Saturday goal during its window (Sat 7pm - Sun 7pm PT, or anytime
  // "Force Saturday Mode" is on), and the weekly goal the rest of the time.
  if (settings.weeklyOutputEnabled && settings.weeklyOutputPath.trim()) {
    const text = settings.gimbusActive
      ? renderGimbusText(
          state.gimbusPoints,
          settings.gimbusOutputTemplate,
          settings.gimbusStepOverride ?? GIMBUS_STEP,
        )
      : isInSaturdayWindow() || settings.saturdayForced
        ? renderSaturdayText(
            state.saturday.points,
            settings.saturdayOutputTemplate,
            settings.saturdayStepOverride ?? SATURDAY_STEP,
          )
        : renderWeeklyText(state.week.points, settings.weeklyOutputTemplate, settings.weeklyStepOverride ?? WEEKLY_STEP);
    try {
      await writeTextFile(settings.weeklyOutputPath.trim(), text);
      status.recordSuccess();
    } catch (err) {
      status.recordWeeklyError(typeof err === "string" ? err : String(err));
    }
  }
}

/**
 * Keeps the OBS text file in sync: writes immediately when the counter or
 * output settings change, and refreshes every few seconds. The file itself
 * switches content at the Saturday window boundary (Sat 7pm - Sun
 * 7pm PT) rather than writing to a second file.
 */
export function useTextOutput(): void {
  useEffect(() => {
    const unsubGoal = useGoalStore.subscribe((state, prev) => {
      if (
        state.week.points !== prev.week.points ||
        state.saturday !== prev.saturday ||
        state.gimbusPoints !== prev.gimbusPoints
      ) {
        void sync();
      }
    });
    const unsubSettings = useSettingsStore.subscribe((state, prev) => {
      if (
        state.weeklyOutputEnabled !== prev.weeklyOutputEnabled ||
        state.weeklyOutputPath !== prev.weeklyOutputPath ||
        state.weeklyOutputTemplate !== prev.weeklyOutputTemplate ||
        state.saturdayOutputTemplate !== prev.saturdayOutputTemplate ||
        state.saturdayForced !== prev.saturdayForced ||
        state.weeklyStepOverride !== prev.weeklyStepOverride ||
        state.saturdayStepOverride !== prev.saturdayStepOverride ||
        state.gimbusActive !== prev.gimbusActive ||
        state.gimbusOutputTemplate !== prev.gimbusOutputTemplate ||
        state.gimbusStepOverride !== prev.gimbusStepOverride
      ) {
        void sync();
      }
    });
    const timer = setInterval(() => void sync(), REFRESH_MS);
    void sync();

    return () => {
      unsubGoal();
      unsubSettings();
      clearInterval(timer);
    };
  }, []);
}
