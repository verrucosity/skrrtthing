import { createSubscription, TwitchApiError } from "./api";
import type {
  BitsUseEvent,
  EventSubMessage,
  GiftEvent,
  ResubEvent,
  SubscribeEvent,
  TwitchAuth,
  TwitchEvent,
} from "./types";
import type { ConnectionStatus } from "../../types";

const EVENTSUB_URL = "wss://eventsub.wss.twitch.tv/ws";

/** Topics we listen to. All are broadcaster-scoped, version 1. */
const TOPICS = [
  "channel.bits.use",
  "channel.subscribe",
  "channel.subscription.gift",
  "channel.subscription.message",
];

const POWER_UP_LABELS: Record<string, string> = {
  gigantify_an_emote: "Gigantify",
  celebration: "Celebration",
  message_effect: "Message Effect",
};

export interface EventSubCallbacks {
  onStatus(status: ConnectionStatus, error?: string): void;
  onEvent(event: TwitchEvent): void;
}

/**
 * EventSub over websocket: connect, receive a session id in the welcome
 * message, register subscriptions against it via Helix, then consume
 * notifications. Handles keepalive timeouts, Twitch-initiated reconnects
 * and dropped connections with backoff.
 */
export class TwitchEventSub {
  private ws: WebSocket | null = null;
  private auth: TwitchAuth | null = null;
  private keepaliveTimer: ReturnType<typeof setTimeout> | null = null;
  private keepaliveMs = 40_000;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempts = 0;
  private intentionalClose = false;
  private seenMessageIds = new Set<string>();
  private recentSubUsers = new Map<string, number>();

  constructor(private callbacks: EventSubCallbacks) {}

  /**
   * Twitch can fire both channel.subscribe and channel.subscription.message
   * for the same underlying resub (each with a different message_id, so the
   * seenMessageIds check alone doesn't catch it), double-counting one sub
   * as two. If the same user already triggered a sub event in the last few
   * minutes, treat this one as the duplicate and skip it.
   */
  private isDuplicateSubEvent(userName: string): boolean {
    const now = Date.now();
    const windowMs = 5 * 60 * 1000;
    for (const [user, at] of this.recentSubUsers) {
      if (now - at > windowMs) this.recentSubUsers.delete(user);
    }
    const last = this.recentSubUsers.get(userName);
    this.recentSubUsers.set(userName, now);
    return last !== undefined && now - last <= windowMs;
  }

  connect(auth: TwitchAuth): void {
    this.teardown();
    this.auth = auth;
    this.intentionalClose = false;
    this.reconnectAttempts = 0;
    this.callbacks.onStatus("connecting");
    this.open(EVENTSUB_URL);
  }

  disconnect(): void {
    this.intentionalClose = true;
    this.teardown();
    this.callbacks.onStatus("disconnected");
  }

  private open(url: string, replacing?: WebSocket | null): void {
    const ws = new WebSocket(url);
    ws.onmessage = (raw) => {
      let msg: EventSubMessage;
      try {
        msg = JSON.parse(raw.data as string) as EventSubMessage;
      } catch {
        return;
      }
      // Only the active (or soon-to-be-active) socket resets the watchdog.
      const takingOver =
        !!replacing && replacing === this.ws && msg.metadata.message_type === "session_welcome";
      if (ws === this.ws || takingOver) {
        this.handleMessage(msg, ws, replacing);
      } else if (msg.metadata.message_type === "session_welcome") {
        ws.close(); // a leftover from a connection we already moved on from
      }
    };
    ws.onclose = () => {
      if (ws !== this.ws) return; // an old socket we already replaced
      this.clearKeepalive();
      if (!this.intentionalClose) this.scheduleReconnect();
    };
    ws.onerror = () => {
      // onclose fires afterwards and owns the reconnect.
    };
    if (!replacing) {
      this.ws = ws;
      this.armKeepalive(); // also covers a connection that never says hello
    }
  }

  private handleMessage(
    msg: EventSubMessage,
    ws: WebSocket,
    replacing?: WebSocket | null,
  ): void {
    this.armKeepalive();

    switch (msg.metadata.message_type) {
      case "session_welcome": {
        const session = msg.payload.session;
        if (!session) return;
        if (session.keepalive_timeout_seconds) {
          this.keepaliveMs = session.keepalive_timeout_seconds * 1000 + 10_000;
        }
        if (replacing) {
          // Twitch-initiated reconnect: the new socket is live, drop the old one.
          replacing.onclose = null;
          replacing.close();
          this.ws = ws;
          this.clearReconnect();
          this.reconnectAttempts = 0;
          this.callbacks.onStatus("connected");
        } else {
          void this.subscribeAll(session.id, ws);
        }
        break;
      }
      case "session_keepalive":
        break;
      case "session_reconnect": {
        const url = msg.payload.session?.reconnect_url;
        if (url) this.open(url, this.ws);
        break;
      }
      case "notification":
        this.handleNotification(msg);
        break;
      case "revocation": {
        const type = msg.payload.subscription?.type ?? "a subscription";
        this.fail(`Twitch revoked ${type}, reconnect with a fresh token`);
        break;
      }
    }
  }

  private async subscribeAll(sessionId: string, ws: WebSocket): Promise<void> {
    if (!this.auth) return;
    const condition = { broadcaster_user_id: this.auth.broadcasterId };
    try {
      for (const type of TOPICS) {
        await createSubscription(this.auth, sessionId, type, "1", condition);
      }
      if (ws !== this.ws) return; // that connection is already gone
      this.reconnectAttempts = 0;
      this.callbacks.onStatus("connected");
    } catch (err) {
      if (ws !== this.ws) return;
      // A rejected token won't fix itself. Anything else (internet not quite
      // back, Twitch having a moment) is worth another try.
      if (err instanceof TwitchApiError && (err.status === 401 || err.status === 403)) {
        this.fail(err.message);
        return;
      }
      this.clearKeepalive();
      this.dropSocket();
      this.scheduleReconnect();
    }
  }

  private handleNotification(msg: EventSubMessage): void {
    const id = msg.metadata.message_id;
    if (this.seenMessageIds.has(id)) return; // Twitch may redeliver
    this.seenMessageIds.add(id);
    if (this.seenMessageIds.size > 500) {
      const oldest = this.seenMessageIds.values().next().value;
      if (oldest) this.seenMessageIds.delete(oldest);
    }

    const event = msg.payload.event;
    if (!event) return;

    switch (msg.metadata.subscription_type) {
      case "channel.bits.use": {
        const e = event as unknown as BitsUseEvent;
        this.callbacks.onEvent({
          type: "bits",
          bits: e.bits,
          user: e.user_name ?? undefined,
          via: e.power_up ? (POWER_UP_LABELS[e.power_up.type] ?? "Power-up") : undefined,
        });
        break;
      }
      case "channel.subscribe": {
        const e = event as unknown as SubscribeEvent;
        if (e.is_gift) break; // counted by channel.subscription.gift
        if (this.isDuplicateSubEvent(e.user_name)) break;
        this.callbacks.onEvent({ type: "sub", tier: e.tier, user: e.user_name, isResub: false });
        break;
      }
      case "channel.subscription.message": {
        const e = event as unknown as ResubEvent;
        if (this.isDuplicateSubEvent(e.user_name)) break;
        this.callbacks.onEvent({
          type: "sub",
          tier: e.tier,
          user: e.user_name,
          isResub: true,
          months: e.cumulative_months,
        });
        break;
      }
      case "channel.subscription.gift": {
        const e = event as unknown as GiftEvent;
        this.callbacks.onEvent({
          type: "gift",
          tier: e.tier,
          total: e.total,
          user: e.is_anonymous ? "Anonymous" : (e.user_name ?? undefined),
        });
        break;
      }
    }
  }

  private armKeepalive(): void {
    this.clearKeepalive();
    this.keepaliveTimer = setTimeout(() => {
      // No keepalive within the window: the connection is dead. Drop it here
      // instead of waiting for the browser to notice.
      this.dropSocket();
      if (!this.intentionalClose) this.scheduleReconnect();
    }, this.keepaliveMs);
  }

  private clearKeepalive(): void {
    if (this.keepaliveTimer) clearTimeout(this.keepaliveTimer);
    this.keepaliveTimer = null;
  }

  private scheduleReconnect(): void {
    if (!this.auth || this.reconnectTimer) return;
    const delay = Math.min(30_000, 1000 * 2 ** this.reconnectAttempts);
    this.reconnectAttempts += 1;
    // Never give up, an outage in the middle of a long stream has to recover
    // on its own. After a few tries, say so while still retrying.
    if (this.reconnectAttempts > 8) {
      this.callbacks.onStatus("error", "Lost connection to Twitch, still trying to reconnect");
    } else {
      this.callbacks.onStatus("connecting");
    }
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      this.dropSocket();
      if (!this.intentionalClose) this.open(EVENTSUB_URL);
    }, delay);
  }

  private clearReconnect(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.reconnectTimer = null;
  }

  private fail(message: string): void {
    this.teardown();
    this.callbacks.onStatus("error", message);
  }

  private teardown(): void {
    this.clearKeepalive();
    this.clearReconnect();
    this.dropSocket();
  }

  private dropSocket(): void {
    if (this.ws) {
      this.ws.onclose = null;
      this.ws.onmessage = null;
      this.ws.close();
      this.ws = null;
    }
  }
}
