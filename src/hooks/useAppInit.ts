import { useEffect, useRef, useState } from "react";
import { useGoalStore } from "../stores/goalStore";
import { useSettingsStore } from "../stores/settingsStore";
import { useConnectionStore } from "../stores/connectionStore";
import { useFeedbackStore } from "../stores/feedbackStore";

/**
 * One-time startup: hydrate persisted state, auto-connect if configured,
 * and keep checking for the Saturday rollover while the app runs.
 */
export function useAppInit(): boolean {
  const [ready, setReady] = useState(false);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;

    void (async () => {
      // Settings go first: loading the goal data can run a weekly rollover,
      // which has to know whether Gimbus or forced Saturday mode is on.
      await useSettingsStore.getState().hydrate();
      await Promise.all([
        useGoalStore.getState().hydrate(),
        useFeedbackStore.getState().hydrate(),
      ]);

      const settings = useSettingsStore.getState();
      if (settings.autoConnect) {
        const conn = useConnectionStore.getState();
        if (settings.twitchToken) void conn.connectTwitch();
        if (settings.streamlabsToken) conn.connectStreamlabs();
      }
      setReady(true);
    })();

    const interval = setInterval(() => {
      useGoalStore.getState().rolloverIfNeeded();
    }, 30_000);
    return () => clearInterval(interval);
  }, []);

  return ready;
}
