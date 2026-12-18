// A SMALL RING BUFFER OF PLAYER EVENTS (gap 4, 18 Dec).
//
// Today the debug overlay shows ONE string: `lastLoadReason`. When a bug
// happens, the reason that started it has already been overwritten by the next
// load. A support report has no story, and a replay has nothing to replay.
//
// This module is the fixed-size list that keeps the story: the last 200 events,
// oldest drops out. It is memory only — no disk write, no network. Callers pass
// a short reason, never a signed URL or a token (host only, like `failure.ts`).
//
// The session machine (step 5) will push every transition here through its
// reducer. For now `markLoadReason` pushes the same reasons in debug builds,
// and the overlay shows the last few.
//
// No imports, so `scripts/check-event-log.ts` runs this under plain `tsx`.

/** How many events the log keeps. Oldest drop out first. */
export const EVENT_LOG_CAP = 200;

/** Longest reason / detail kept, characters. Keeps memory small on a low-end phone. */
export const EVENT_TEXT_MAX = 80;

export interface PlayerEvent {
  /** Time of the event, ms epoch. */
  at: number;
  /** Short name of what happened, e.g. 'quality-reload', 'retry'. */
  reason: string;
  /** Phase before -> after, once the state machine exists, e.g. 'opening->playing'. */
  phase?: string;
  /** Attempt number of the request this event belongs to, when known. */
  revision?: number;
  /** Optional short extra fact. No URLs, no tokens. */
  detail?: string;
}

export interface PlayerEventInput {
  reason: string;
  phase?: string;
  revision?: number;
  detail?: string;
  /** Injected by tests; defaults to `Date.now()`. */
  at?: number;
}

export interface EventLog {
  /** Add one event. At capacity, the oldest event drops out. */
  push(event: PlayerEventInput): void;
  /** The last `count` events, oldest first. Default: all. */
  recent(count?: number): PlayerEvent[];
  /** Every kept event, oldest first. A copy; the caller cannot mutate the log. */
  all(): PlayerEvent[];
  /** Remove every event. */
  clear(): void;
  /** Number of events kept now. */
  size(): number;
  /** The capacity this log was made with. */
  capacity(): number;
}

function clip(text: string, max: number): string {
  const t = text.trim();
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

export function createEventLog(cap: number = EVENT_LOG_CAP): EventLog {
  const limit = Math.max(1, Math.floor(cap));
  const items: PlayerEvent[] = [];

  return {
    push(input) {
      const reason = clip(input.reason, EVENT_TEXT_MAX);
      const event: PlayerEvent = {
        at: typeof input.at === 'number' ? input.at : Date.now(),
        reason: reason || 'event',
        ...(input.phase ? { phase: clip(input.phase, EVENT_TEXT_MAX) } : {}),
        ...(typeof input.revision === 'number' ? { revision: input.revision } : {}),
        ...(input.detail ? { detail: clip(input.detail, EVENT_TEXT_MAX) } : {}),
      };
      if (items.length >= limit) items.shift();
      items.push(event);
    },
    recent(count) {
      if (count == null) return items.slice();
      const n = Math.max(0, Math.floor(count));
      if (n === 0) return [];
      return items.slice(-Math.min(n, items.length));
    },
    all() {
      return items.slice();
    },
    clear() {
      items.length = 0;
    },
    size() {
      return items.length;
    },
    capacity() {
      return limit;
    },
  };
}

/** The one shared log for the running app. Memory only. */
export const playerEventLog: EventLog = createEventLog();
