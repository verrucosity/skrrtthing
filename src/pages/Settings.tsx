import { useState } from "react";
import { Download, ExternalLink } from "lucide-react";
import { Page } from "../components/layout/Page";
import { Card } from "../components/ui/Card";
import { Button } from "../components/ui/Button";
import { Input } from "../components/ui/Input";
import { Modal } from "../components/ui/Modal";
import { StatusDot, statusLabels } from "../components/ui/StatusDot";
import { useSettingsStore } from "../stores/settingsStore";
import { useConnectionStore } from "../stores/connectionStore";
import { useGoalStore } from "../stores/goalStore";
import { useTextOutputStore } from "../stores/textOutputStore";
import { useUpdateStore } from "../stores/updateStore";
import { useWizardStore } from "../stores/wizardStore";
import { missingScopes, validateToken } from "../services/twitch/api";
import { testStreamlabsToken } from "../services/streamlabs/socket";
import { openExternal } from "../lib/external";
import {
  DEFAULT_WEEKLY_TEMPLATE,
  DEFAULT_SATURDAY_TEMPLATE,
  DEFAULT_GIMBUS_TEMPLATE,
  renderWeeklyText,
  renderSaturdayText,
  renderGimbusText,
} from "../lib/textOutput";
import { completedGimbusGoals, GIMBUS_STEP } from "../lib/weeklyGoal";
import { formatPoints, formatTime } from "../lib/format";
import { isInSaturdayWindow } from "../lib/weeklyWindow";
import { APP_VERSION, checkForUpdatesVerbose } from "../hooks/useUpdateChecker";

type TestResult = { ok: boolean; message: string } | null;

export function Settings() {
  const updateChecking = useUpdateStore((s) => s.checking);
  const updateError = useUpdateStore((s) => s.error);

  return (
    <Page title="Settings" description="Your credentials stay right here on this machine, in the app's data folder.">
      <div className="space-y-4">
        <TwitchSection />
        <StreamlabsSection />
        <StartingPointSection />
        <SaturdayOverrideSection />
        <GimbusOverrideSection />
        <WeeklyOutputSection />
        <GeneralSection />
        <TestEventsSection />
        <UpdateSection
          checking={updateChecking}
          error={updateError}
          onCheck={() => void checkForUpdatesVerbose()}
        />
        <DangerSection />
      </div>
    </Page>
  );
}

function SectionStatus({ service }: { service: "twitch" | "streamlabs" }) {
  const state = useConnectionStore((s) => s[service]);
  return (
    <span className="flex items-center gap-2 text-xs text-zinc-400">
      <StatusDot status={state.status} />
      {statusLabels[state.status]}
    </span>
  );
}

function TestMessage({ result }: { result: TestResult }) {
  if (!result) return null;
  return (
    <p className={result.ok ? "text-xs text-emerald-400" : "text-xs text-red-400"}>
      {result.message}
    </p>
  );
}

function HelpLink({ href, children }: { href: string; children: string }) {
  return (
    <button
      onClick={() => openExternal(href)}
      className="inline-flex items-center gap-1 text-accent-hover hover:underline"
    >
      {children}
      <ExternalLink size={11} />
    </button>
  );
}

function TwitchSection() {
  const token = useSettingsStore((s) => s.twitchToken);
  const update = useSettingsStore((s) => s.update);
  const twitch = useConnectionStore((s) => s.twitch);
  const { connectTwitch, disconnectTwitch } = useConnectionStore.getState();
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult>(null);

  const connected = twitch.status === "connected" || twitch.status === "connecting";

  async function runTest() {
    setTesting(true);
    setResult(null);
    try {
      const info = await validateToken(token.trim());
      const missing = missingScopes(info);
      if (missing.length > 0) {
        setResult({
          ok: false,
          message: `Valid token for ${info.login}, but missing scopes: ${missing.join(", ")}`,
        });
      } else {
        const hours = Math.floor(info.expires_in / 3600);
        const expiry = info.expires_in === 0 ? "never expires" : `expires in ~${hours}h`;
        setResult({
          ok: true,
          message: `Connected as ${info.login}, got all the right scopes, token ${expiry}.`,
        });
      }
    } catch (err) {
      setResult({
        ok: false,
        message: err instanceof Error ? err.message : "Validation failed",
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Card title="Twitch" action={<SectionStatus service="twitch" />}>
      <div className="space-y-4">
        <Input
          label="User Access Token"
          secret
          value={token}
          onChange={(e) => update({ twitchToken: e.target.value })}
          placeholder="Paste a token with bits:read and channel:read:subscriptions"
          hint="We'll figure out your channel and client ID from the token automatically."
        />
        <p className="text-xs text-zinc-500">
          Need a token? You can create an app in the{" "}
          <HelpLink href="https://dev.twitch.tv/console/apps">
            Twitch developer console
          </HelpLink>{" "}
          and run an OAuth flow, or just use a generator like{" "}
          <HelpLink href="https://twitchtokengenerator.com">twitchtokengenerator.com</HelpLink>{" "}
          and check the scopes <code className="text-zinc-400">bits:read</code> and{" "}
          <code className="text-zinc-400">channel:read:subscriptions</code>.
        </p>
        <div className="flex items-center gap-2">
          {connected ? (
            <Button variant="secondary" onClick={disconnectTwitch}>
              Disconnect
            </Button>
          ) : (
            <Button variant="primary" onClick={() => void connectTwitch()} disabled={!token.trim()}>
              Connect
            </Button>
          )}
          <Button onClick={() => void runTest()} busy={testing} disabled={!token.trim()}>
            Test Connection
          </Button>
        </div>
        <TestMessage result={result} />
        {twitch.status === "error" && twitch.error && (
          <p className="text-xs text-red-400">{twitch.error}</p>
        )}
      </div>
    </Card>
  );
}

function StreamlabsSection() {
  const token = useSettingsStore((s) => s.streamlabsToken);
  const update = useSettingsStore((s) => s.update);
  const streamlabs = useConnectionStore((s) => s.streamlabs);
  const { connectStreamlabs, disconnectStreamlabs } = useConnectionStore.getState();
  const [testing, setTesting] = useState(false);
  const [result, setResult] = useState<TestResult>(null);

  const connected = streamlabs.status === "connected" || streamlabs.status === "connecting";

  async function runTest() {
    setTesting(true);
    setResult(null);
    try {
      await testStreamlabsToken(token.trim());
      setResult({ ok: true, message: "Socket connection succeeded." });
    } catch (err) {
      setResult({
        ok: false,
        message: err instanceof Error ? err.message : "Connection failed",
      });
    } finally {
      setTesting(false);
    }
  }

  return (
    <Card title="Streamlabs" action={<SectionStatus service="streamlabs" />}>
      <div className="space-y-4">
        <Input
          label="Socket API Token"
          secret
          value={token}
          onChange={(e) => update({ streamlabsToken: e.target.value })}
          placeholder="Paste your Streamlabs socket token"
          hint="Only needed if you want donations to count toward the goal."
        />
        <p className="text-xs text-zinc-500">
          You'll find it in the{" "}
          <HelpLink href="https://streamlabs.com/dashboard#/settings/api-settings">
            Streamlabs dashboard
          </HelpLink>
          , under Settings, then API Settings, then API Tokens, then Socket API Token.
        </p>
        <div className="flex items-center gap-2">
          {connected ? (
            <Button variant="secondary" onClick={disconnectStreamlabs}>
              Disconnect
            </Button>
          ) : (
            <Button variant="primary" onClick={connectStreamlabs} disabled={!token.trim()}>
              Connect
            </Button>
          )}
          <Button onClick={() => void runTest()} busy={testing} disabled={!token.trim()}>
            Test Connection
          </Button>
        </div>
        <TestMessage result={result} />
        {streamlabs.status === "error" && streamlabs.error && (
          <p className="text-xs text-red-400">{streamlabs.error}</p>
        )}
      </div>
    </Card>
  );
}

function StartingPointSection() {
  const weekPoints = useGoalStore((s) => s.week.points);
  const setPoints = useGoalStore((s) => s.setPoints);
  const weeklyStepOverride = useSettingsStore((s) => s.weeklyStepOverride);
  const update = useSettingsStore((s) => s.update);
  const [value, setValue] = useState(String(weekPoints));
  const [saved, setSaved] = useState(false);
  const [stepValue, setStepValue] = useState(weeklyStepOverride != null ? String(weeklyStepOverride) : "");

  const parsed = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;

  const parsedStep = Number(stepValue);
  const stepValid = stepValue.trim() === "" || (Number.isFinite(parsedStep) && parsedStep > 0);

  function apply() {
    if (!valid) return;
    setPoints(parsed);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  function applyStep() {
    if (!stepValid) return;
    update({ weeklyStepOverride: stepValue.trim() === "" ? null : parsedStep });
  }

  return (
    <Card title="Starting Point">
      <div className="space-y-4">
        <p className="text-xs text-zinc-500">
          Already have a goal going on Twitch? Set the counter to match instead of starting from
          zero. This just moves the counter directly, it won't touch your bits, subs or donation
          totals, and it shows up in the log as a manual adjustment.
        </p>
        <div className="flex items-end gap-2">
          <Input
            label="Current points"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setSaved(false);
            }}
            placeholder="0"
            inputMode="numeric"
          />
          <Button onClick={apply} disabled={!valid || parsed === weekPoints} variant="primary">
            Set
          </Button>
        </div>
        <p className="text-xs text-zinc-500">
          You're currently at <span className="font-mono text-zinc-300">{weekPoints}</span> points.
        </p>
        {saved && <p className="text-xs text-emerald-400">Counter updated.</p>}

        <div className="border-t border-edge pt-4">
          <div className="flex items-end gap-2">
            <Input
              label="Custom denominator (default 57)"
              value={stepValue}
              onChange={(e) => setStepValue(e.target.value)}
              onBlur={applyStep}
              placeholder="57"
              inputMode="numeric"
            />
            <Button onClick={applyStep} disabled={!stepValid} variant="secondary">
              {weeklyStepOverride == null ? "Set" : "Update"}
            </Button>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Replaces the normal 57-point step everywhere (target, stars, progress bar). Leave blank
            and set to use the default 57.
          </p>
        </div>
      </div>
    </Card>
  );
}

function SaturdayOverrideSection() {
  const saturday = useGoalStore((s) => s.saturday);
  const setSaturdayPoints = useGoalStore((s) => s.setSaturdayPoints);
  const saturdayForced = useSettingsStore((s) => s.saturdayForced);
  const saturdayStepOverride = useSettingsStore((s) => s.saturdayStepOverride);
  const update = useSettingsStore((s) => s.update);
  const [value, setValue] = useState(String(saturday.points));
  const [saved, setSaved] = useState(false);
  const [stepValue, setStepValue] = useState(
    saturdayStepOverride != null ? String(saturdayStepOverride) : "",
  );

  const parsed = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;

  const parsedStep = Number(stepValue);
  const stepValid = stepValue.trim() === "" || (Number.isFinite(parsedStep) && parsedStep > 0);

  function apply() {
    if (!valid) return;
    setSaturdayPoints(parsed);
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  function applyStep() {
    if (!stepValid) return;
    update({ saturdayStepOverride: stepValue.trim() === "" ? null : parsedStep });
  }

  return (
    <Card title="Saturday Override">
      <div className="space-y-4">
        <p className="text-xs text-zinc-500">
          If the Saturday window ever misfires (wrong time, wrong snapshot), these are your manual
          fallbacks. This doesn't touch bits, subs or donation totals.
        </p>

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-edge bg-raised px-3 py-2 text-xs text-zinc-300">
          <span>
            <span className="font-medium text-zinc-100">Force Saturday Mode</span>
            <br />
            <span className="text-zinc-500">
              Treats the Saturday goal as active right now, regardless of the actual time. Turn it
              off once the real window catches up.
            </span>
          </span>
          <input
            type="checkbox"
            checked={saturdayForced}
            onChange={(e) => update({ saturdayForced: e.target.checked })}
            className="h-4 w-4 shrink-0 accent-[#9147ff]"
          />
        </label>

        <div className="flex items-end gap-2">
          <Input
            label="Saturday points"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setSaved(false);
            }}
            placeholder="0"
            inputMode="numeric"
          />
          <Button onClick={apply} disabled={!valid || parsed === saturday.points} variant="primary">
            Set
          </Button>
        </div>
        <p className="text-xs text-zinc-500">
          Saturday is currently at{" "}
          <span className="font-mono text-zinc-300">{saturday.points}</span> points. Setting this
          directly skips the usual weekly-leftover / 3 snapshot math.
        </p>
        {saved && <p className="text-xs text-emerald-400">Saturday counter updated.</p>}

        <div className="border-t border-edge pt-4">
          <div className="flex items-end gap-2">
            <Input
              label="Custom denominator (default 19)"
              value={stepValue}
              onChange={(e) => setStepValue(e.target.value)}
              onBlur={applyStep}
              placeholder="19"
              inputMode="numeric"
            />
            <Button onClick={applyStep} disabled={!stepValid} variant="secondary">
              {saturdayStepOverride == null ? "Set" : "Update"}
            </Button>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Replaces the normal 19-point step for Saturday's target and stars. Leave blank and set
            to use the default 19.
          </p>
        </div>
      </div>
    </Card>
  );
}

function GimbusOverrideSection() {
  const points = useGoalStore((s) => s.gimbusPoints);
  const setGimbusPoints = useGoalStore((s) => s.setGimbusPoints);
  const active = useSettingsStore((s) => s.gimbusActive);
  const stepOverride = useSettingsStore((s) => s.gimbusStepOverride);
  const update = useSettingsStore((s) => s.update);
  // Starts empty on purpose: the counter moves live during a gauntlet, and a
  // prefilled box would let "Set" roll it back to an old number.
  const [value, setValue] = useState("");
  const [saved, setSaved] = useState(false);
  const [stepValue, setStepValue] = useState(stepOverride != null ? String(stepOverride) : "");
  // What the switch was flipped to, while it waits on "are you sure?".
  const [pendingActive, setPendingActive] = useState<boolean | null>(null);

  const parsed = Number(value);
  const valid = value.trim() !== "" && Number.isFinite(parsed) && parsed >= 0;

  const parsedStep = Number(stepValue);
  const stepValid = stepValue.trim() === "" || (Number.isFinite(parsedStep) && parsedStep > 0);

  const days = completedGimbusGoals(points, stepOverride ?? GIMBUS_STEP);

  function apply() {
    if (!valid) return;
    setGimbusPoints(parsed);
    setValue("");
    setSaved(true);
    setTimeout(() => setSaved(false), 2000);
  }

  function applyStep() {
    if (!stepValid) return;
    update({ gimbusStepOverride: stepValue.trim() === "" ? null : parsedStep });
  }

  return (
    <Card title="Gimbus Override">
      <div className="space-y-4">
        <p className="text-xs text-zinc-500">
          For the Gimbus Gauntlet. It counts up in hundreds and adds a star for each one, and every
          star is another day into the new year. It never resets on its own, not on Sunday and not
          on Saturday, and the Contribution Breakdown stops resetting while it's on.
        </p>

        <label className="flex cursor-pointer items-center justify-between gap-2 rounded-md border border-edge bg-raised px-3 py-2 text-xs text-zinc-300">
          <span>
            <span className="font-medium text-zinc-100">Gimbus Mode</span>
            <br />
            <span className="text-zinc-500">
              Everything that comes in counts toward Gimbus while this is on. Turn it off to go back
              to the normal weekly goal. The Gimbus count is saved.
            </span>
          </span>
          <input
            type="checkbox"
            checked={active}
            onChange={(e) => setPendingActive(e.target.checked)}
            className="h-4 w-4 shrink-0 accent-[#9147ff]"
          />
        </label>

        <div className="flex items-end gap-2">
          <Input
            label="Gimbus points"
            value={value}
            onChange={(e) => {
              setValue(e.target.value);
              setSaved(false);
            }}
            placeholder="0"
            inputMode="numeric"
          />
          <Button onClick={apply} disabled={!valid || parsed === points} variant="primary">
            Set
          </Button>
        </div>
        <p className="text-xs text-zinc-500">
          Gimbus is currently at <span className="font-mono text-zinc-300">{points}</span> points,
          that's <span className="font-mono text-zinc-300">{days}</span>{" "}
          {days === 1 ? "day" : "days"} into the new year. Set it to 0 to start a new gauntlet.
        </p>
        {saved && <p className="text-xs text-emerald-400">Gimbus counter updated.</p>}

        <div className="border-t border-edge pt-4">
          <div className="flex items-end gap-2">
            <Input
              label="Custom denominator (default 100)"
              value={stepValue}
              onChange={(e) => setStepValue(e.target.value)}
              onBlur={applyStep}
              placeholder="100"
              inputMode="numeric"
            />
            <Button onClick={applyStep} disabled={!stepValid} variant="secondary">
              {stepOverride == null ? "Set" : "Update"}
            </Button>
          </div>
          <p className="mt-2 text-xs text-zinc-500">
            Replaces the normal 100-point step for Gimbus targets, stars and days. Leave blank and
            set to use the default 100.
          </p>
        </div>
      </div>

      <Modal
        open={pendingActive !== null}
        title={pendingActive ? "Turn on Gimbus Mode?" : "Turn off Gimbus Mode?"}
        onClose={() => setPendingActive(null)}
        closeLabel="Cancel"
        actions={[
          {
            label: pendingActive ? "Yes, turn it on" : "Yes, turn it off",
            onClick: () => {
              if (pendingActive !== null) update({ gimbusActive: pendingActive });
              setPendingActive(null);
            },
          },
        ]}
      >
        {pendingActive ? (
          <p>
            Are you sure? Everything that comes in will count toward Gimbus, which is at{" "}
            {formatPoints(points)} points right now. The weekly and Saturday goals stop counting
            until you turn it off.
          </p>
        ) : (
          <p>
            Are you sure? New contributions will go back to the normal weekly and Saturday goals.
            Your Gimbus count of {formatPoints(points)} points is saved.
          </p>
        )}
      </Modal>
    </Card>
  );
}

function WeeklyOutputSection() {
  const enabled = useSettingsStore((s) => s.weeklyOutputEnabled);
  const path = useSettingsStore((s) => s.weeklyOutputPath);
  const template = useSettingsStore((s) => s.weeklyOutputTemplate);
  const saturdayTemplate = useSettingsStore((s) => s.saturdayOutputTemplate);
  const update = useSettingsStore((s) => s.update);
  const weekPoints = useGoalStore((s) => s.week.points);
  const saturday = useGoalStore((s) => s.saturday);
  const lastWriteAt = useTextOutputStore((s) => s.weeklyLastWriteAt);
  const writeError = useTextOutputStore((s) => s.weeklyError);
  const saturdayForced = useSettingsStore((s) => s.saturdayForced);
  const inWindow = isInSaturdayWindow() || saturdayForced;
  const gimbusPoints = useGoalStore((s) => s.gimbusPoints);
  const gimbusActive = useSettingsStore((s) => s.gimbusActive);
  const gimbusTemplate = useSettingsStore((s) => s.gimbusOutputTemplate);
  const gimbusStep = useSettingsStore((s) => s.gimbusStepOverride) ?? GIMBUS_STEP;

  return (
    <Card
      title="Goal Output"
      action={
        <label className="flex cursor-pointer items-center gap-2 text-xs text-zinc-400">
          Enabled
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => update({ weeklyOutputEnabled: e.target.checked })}
            className="h-4 w-4 accent-[#9147ff]"
          />
        </label>
      }
    >
      <div className="space-y-4">
        <p className="text-xs text-zinc-500">
          Writes the current goal to a single text file, updating every time it changes. In OBS,
          add a <span className="text-zinc-400">Text (GDI+)</span> source, turn on{" "}
          <span className="text-zinc-400">Read from file</span>, and point it at this file. During
          the Saturday 7pm to Sunday 7pm PT window it switches over to the Saturday goal, then
          switches back to the weekly goal once the window closes. Gimbus mode overrides both for
          as long as it's on.
        </p>
        <Input
          label="Output file"
          value={path}
          onChange={(e) => update({ weeklyOutputPath: e.target.value })}
          placeholder="C:\Users\you\Documents\skrrt-goal.txt"
        />
        <Input
          label="Weekly format"
          value={template}
          onChange={(e) => update({ weeklyOutputTemplate: e.target.value })}
          placeholder={DEFAULT_WEEKLY_TEMPLATE}
          hint="Placeholders: {current}, {current_decimal}, {target}, {remaining}, {stars}"
        />
        <Input
          label="Saturday format"
          value={saturdayTemplate}
          onChange={(e) => update({ saturdayOutputTemplate: e.target.value })}
          placeholder={DEFAULT_SATURDAY_TEMPLATE}
          hint="Placeholders: {current}, {target}, {stars}"
        />
        <Input
          label="Gimbus format"
          value={gimbusTemplate}
          onChange={(e) => update({ gimbusOutputTemplate: e.target.value })}
          placeholder={DEFAULT_GIMBUS_TEMPLATE}
          hint="Placeholders: {current}, {target}, {stars}, {days}"
        />
        <p className="text-xs text-zinc-500">
          Preview:{" "}
          <span className="break-all font-mono text-zinc-300">
            {gimbusActive
              ? renderGimbusText(gimbusPoints, gimbusTemplate, gimbusStep)
              : inWindow
                ? renderSaturdayText(saturday.points, saturdayTemplate)
                : renderWeeklyText(weekPoints, template)}
          </span>
          {gimbusActive ? (
            <span className="ml-2 text-emerald-400">(showing Gimbus goal now)</span>
          ) : inWindow ? (
            <span className="ml-2 text-emerald-400">(showing Saturday goal now)</span>
          ) : (
            <span className="ml-2 text-zinc-600">(showing weekly goal, Saturday takes over at 7pm PT)</span>
          )}
        </p>
        {enabled && writeError && <p className="text-xs text-red-400">{writeError}</p>}
        {enabled && !writeError && lastWriteAt && (
          <p className="text-xs text-emerald-400">Last written {formatTime(lastWriteAt)}</p>
        )}
      </div>
    </Card>
  );
}

function UpdateSection({
  checking,
  error,
  onCheck,
}: {
  checking: boolean;
  error: string | null;
  onCheck(): void;
}) {
  return (
    <Card
      title="Updates"
      action={<span className="text-xs text-zinc-500">v{APP_VERSION}</span>}
    >
      <div className="space-y-3">
        <p className="text-xs text-zinc-500">This checks GitHub for a newer version.</p>
        <Button onClick={onCheck} busy={checking} variant="secondary" className="w-full">
          <Download size={14} />
          Check for Updates
        </Button>
        {error && <p className="text-xs text-amber-400">{error}</p>}
      </div>
    </Card>
  );
}

function GeneralSection() {
  const autoConnect = useSettingsStore((s) => s.autoConnect);
  const update = useSettingsStore((s) => s.update);
  const showWizard = useWizardStore((s) => s.show);

  return (
    <Card title="General">
      <div className="space-y-4">
        <label className="flex cursor-pointer items-center justify-between text-sm">
          <span>
            <span className="block text-zinc-200">Connect on launch</span>
            <span className="block text-xs text-zinc-500">
              This reconnects to Twitch and Streamlabs automatically every time the app opens.
            </span>
          </span>
          <input
            type="checkbox"
            checked={autoConnect}
            onChange={(e) => update({ autoConnect: e.target.checked })}
            className="h-4 w-4 accent-[#9147ff]"
          />
        </label>
        <div className="flex items-center justify-between border-t border-edge pt-4">
          <span>
            <span className="block text-sm text-zinc-200">Setup wizard</span>
            <span className="block text-xs text-zinc-500">
              Want to go through the guided setup again for Twitch, Streamlabs or OBS? Run it
              anytime.
            </span>
          </span>
          <Button variant="secondary" onClick={showWizard}>
            Run Setup Wizard
          </Button>
        </div>
      </div>
    </Card>
  );
}

function TestEventsSection() {
  const addBits = useGoalStore((s) => s.addBits);
  const addSub = useGoalStore((s) => s.addSub);
  const addGiftSubs = useGoalStore((s) => s.addGiftSubs);
  const addDonation = useGoalStore((s) => s.addDonation);
  const [fired, setFired] = useState<string | null>(null);

  function fire(label: string, action: () => void) {
    action();
    setFired(label);
    setTimeout(() => setFired(null), 1500);
  }

  const tests: Array<{ label: string; onClick: () => void }> = [
    { label: "100 Bits (+0.17)", onClick: () => addBits(100, { user: "test_user" }) },
    { label: "150 Bits (+0.25)", onClick: () => addBits(150, { user: "test_user" }) },
    { label: "300 Bits (+0.50)", onClick: () => addBits(300, { user: "test_user" }) },
    { label: "450 Bits (+0.75)", onClick: () => addBits(450, { user: "test_user" }) },
    { label: "600 Bits (+1)", onClick: () => addBits(600, { user: "test_user" }) },
    { label: "Tier 1 Sub (+1)", onClick: () => addSub("1000", { user: "test_user" }) },
    { label: "Tier 2 Sub (+2)", onClick: () => addSub("2000", { user: "test_user" }) },
    { label: "Tier 3 Sub (+6)", onClick: () => addSub("3000", { user: "test_user" }) },
    {
      label: "5x Gifted Tier 1 (+5)",
      onClick: () => addGiftSubs("1000", 5, { user: "test_user" }),
    },
    { label: "$6 Donation (+1)", onClick: () => addDonation(600, { user: "test_user" }) },
  ];

  return (
    <Card title="Test Events">
      <div className="space-y-3">
        <p className="text-xs text-zinc-500">
          Fire off some fake contributions to check that the counter, Event Log and OBS text
          files are all updating right. No real bits, subs or money involved.
        </p>
        <p className="text-xs text-zinc-500">
          Every bit counts right away, so 100 bits shows up as +0.17 immediately, no waiting
          around for a full point.
        </p>
        <div className="grid grid-cols-2 gap-2">
          {tests.map((t) => (
            <Button key={t.label} variant="secondary" onClick={() => fire(t.label, t.onClick)}>
              {t.label}
            </Button>
          ))}
        </div>
        {fired && <p className="text-xs text-emerald-400">Sent: {fired}</p>}
      </div>
    </Card>
  );
}

function DangerSection() {
  const resetEverything = useGoalStore((s) => s.resetEverything);
  const [confirming, setConfirming] = useState(false);

  return (
    <Card title="Danger Zone">
      <div className="flex items-center justify-between gap-4">
        <p className="text-sm text-zinc-500">
          Wipe the counter, statistics, weekly history and event log. Settings are kept.
        </p>
        <Button
          variant="danger"
          onClick={() => {
            if (confirming) {
              resetEverything();
              setConfirming(false);
            } else {
              setConfirming(true);
              setTimeout(() => setConfirming(false), 3000);
            }
          }}
        >
          {confirming ? "Really reset?" : "Reset progress"}
        </Button>
      </div>
    </Card>
  );
}
