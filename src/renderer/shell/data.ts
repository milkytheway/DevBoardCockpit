import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  CardInstanceInfo,
  ConnectionInfo,
  PermissionActor,
  PermissionRow,
} from '../../shared/ipc-contract';
import type { LayoutState, LayoutUnit, ViewDensity } from '../../shared/layout';
import { defaultUnit, withDensity, withUnits } from '../../shared/layout';
import type { RuntimeStatus } from '../../shared/runtime-status';
import type { TagReading } from '../../shared/tag-reading';
import type { AppErrorPayload, ErrorCode } from '../../shared/errors';
import { CardBroker } from '../cards/broker';
import { errorText } from './error-text';
import { envelopeOf } from './error-envelope';
import { ErrorDedup } from './error-dedup';
import { isSuppressed, suppressCode } from './error-suppression';
import { pick, type Locale } from './i18n';
import type { ActivityEntry, ActivityLevel, TerminalTab } from './types';

/**
 * The shell's data layer.
 *
 * ── one hook per thing, each owning its own subscription ──
 *
 * The shell used to hold 22 `useState`s and one big wiring effect. Splitting
 * the data out means each piece of live data has exactly one owner and one
 * place where it is refreshed.
 *
 * ── the rule that matters: **the layout is never re-read after boot** ──
 *
 * Reading the layout back from disk overwrites whatever the user just
 * dragged. The card list and the layout are separate files with separate
 * lifetimes: the card list changes when the card directory changes, the
 * layout changes when the user drags. Merging them is how "I moved a card
 * and it jumped back" happens.
 */

/**
 * Hands a failure to the one place where failures are shown.
 *
 * → It carries the **envelope** ✓ (the code ✓ · the message ✓ · the detail
 *   ✓ · the scope ✓) and not a sentence ✓ — because the sentence is written
 *   by the **layer that knows the facts** ✓ and the pop-up needs the facts
 *   ✓ (the scope tells it *what* the failure is about ✓).
 * → Before the envelope the channel carried a single string ✓ → the pop-up
 *   had no code to show ✗ and no scope to merge on ✗ (the design record §7 ✓).
 */
export type ReportError = (envelope: AppErrorPayload) => void;

/** Keep the latest callback without making effects depend on it. */
function useLatest<T>(value: T): { current: T } {
  const ref = useRef(value);
  ref.current = value;
  return ref;
}

/**
 * Connection profiles.
 *
 * → **Read at boot, then re-read when the host says so** ✓: the set of
 *   connections changes while the application runs (the automatic repair
 *   writes the repaired profile ✓ · the settings save ✓ · the wizard ✓ · a
 *   deletion ✓) and **which one is current** changes when the runtime starts
 *   or switches ✓ → the host **pushes** `connections:changed` ✓ and the list
 *   is fetched again ✓ — no polling ✓ (finding N1 ✓: the boot-time fetch
 *   alone left the board picker on its not-connected sentence for 87 s
 *   while the board was
 *   already sampling ✗ — measured on the real board, 2026-12-05 ✓).
 */
export function useConnections(reportError: ReportError): {
  connections: ConnectionInfo[];
  refresh: () => void;
} {
  const [connections, setConnections] = useState<ConnectionInfo[]>([]);
  const report = useLatest(reportError);

  const refresh = useCallback(() => {
    const api = window.cockpit;
    if (!api) return;
    void api
      .connectionsList()
      .then((list) => setConnections(list))
      .catch((cause: unknown) => report.current(envelopeOf(cause)));
  }, [report]);

  useEffect(() => {
    const api = window.cockpit;
    if (!api) return undefined;
    refresh();
    // → **One event, one re-fetch** ✓ (the event carries the reason ✓, the
    //   fetched list carries the facts ✓).
    const off = api.onConnectionsChanged(() => refresh());
    return off;
  }, [refresh]);

  return { connections, refresh };
}

/**
 * **The runtime is on a different connection** → what hangs off it is read
 * again.
 *
 * → The card instances carry the new connection id ✓ and the host re-bound
 *   the cells of the work area to it ✓ → both are read again ✓ (without it
 *   the cards of the main area disappear ✗ — found on 2026-11-22 ✓).
 * → **And the connection list** ✓ — its `current` flag follows the runtime ✓
 *   → the board picker names the connected board ✓ without any click ✓.
 * → This covers the **start-up race** ✓: the `connections:changed` event of
 *   the automatic repair fires before the renderer is listening ✓ (the
 *   window is still loading ✓) → the first status answer names the profile ✓
 *   → the list is fetched anyway ✓.
 */
export function useRuntimeProfileRefresh(
  runtimeProfileId: string | null,
  refreshCards: () => void,
  refreshLayout: () => void,
  refreshConnections: () => void,
): void {
  const lastProfileId = useRef<string | null>(null);
  useEffect(() => {
    if (lastProfileId.current === runtimeProfileId) return;
    lastProfileId.current = runtimeProfileId;
    refreshCards();
    refreshLayout();
    refreshConnections();
  }, [runtimeProfileId, refreshCards, refreshConnections, refreshLayout]);
}

/** Runtime status: once at boot, then polled (the host has no push for it). */
/**
 * **The unified permission area** (the table on the settings page ✓ ·
 * ADR-D47 ✓).
 *
 * → **Read once** ✓ (**when the settings page opens** ✓ — **not polled** ✓ —
 *   **it hardly ever changes** ✓)
 * → **Changing one entry reads it again** ✓ (**the change is visible at
 *   once** ✓).
 */
export function usePermissions(reportError: ReportError): {
  rows: PermissionRow[];
  set: (actor: PermissionActor, op: string, allowed: boolean) => void;
} {
  const [rows, setRows] = useState<PermissionRow[]>([]);
  const report = useLatest(reportError);

  const refresh = useCallback(() => {
    const api = window.cockpit;
    if (!api) return;
    void api
      .permissionsList()
      .then((list) => setRows(list))
      .catch((cause: unknown) => report.current(envelopeOf(cause)));
  }, [report]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  const set = useCallback(
    (actor: PermissionActor, op: string, allowed: boolean) => {
      const api = window.cockpit;
      if (!api) return;
      void api
        .permissionsSet(actor, op, allowed)
        .then(refresh)
        .catch((cause: unknown) => report.current(envelopeOf(cause)));
    },
    [refresh, report],
  );

  return { rows, set };
}

export function useRuntime(pollMs = 3000): RuntimeStatus {
  const [runtime, setRuntime] = useState<RuntimeStatus>({ state: 'idle' });
  useEffect(() => {
    const api = window.cockpit;
    if (!api) return undefined;
    let disposed = false;
    void api
      .tagsStatus()
      .then((status) => {
        if (!disposed) setRuntime(status);
      })
      .catch(() => undefined);
    const timer = window.setInterval(() => {
      void api
        .tagsStatus()
        .then((status) => {
          if (!disposed) setRuntime(status);
        })
        .catch(() => undefined);
    }, pollMs);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [pollMs]);
  return runtime;
}

/**
 * The installed cards.
 *
 * Refreshed when the card directory changes — and **only** the card list:
 * the layout is not touched here (see `useLayout`).
 */
export function useCards(reportError: ReportError): {
  cards: CardInstanceInfo[];
  refresh: () => void;
} {
  const [cards, setCards] = useState<CardInstanceInfo[]>([]);
  const report = useLatest(reportError);

  const refresh = useCallback(() => {
    const api = window.cockpit;
    if (!api) return;
    void api
      .cardsList()
      .then((list) => setCards(list))
      .catch((cause: unknown) => report.current(envelopeOf(cause)));
  }, [report]);

  useEffect(() => {
    const api = window.cockpit;
    if (!api) return undefined;
    refresh();
    const off = api.onCardsChanged(() => refresh());
    return off;
  }, [refresh]);

  return { cards, refresh };
}

/** The grid the main area uses (mirrors `CardGrid`'s COLUMNS). */
const GRID_COLUMNS = 12;

/**
 * The first free spot for a card of `w×h`.
 *
 * Cards are placed one after another from left to right, top to bottom, so
 * clicking three cards in the library does not stack them all on (0, 0).
 */
function firstFreeSpot(
  units: readonly LayoutUnit[],
  w: number,
  h: number,
): { x: number; y: number } {
  const overlaps = (x: number, y: number): boolean =>
    units.some((u) => x < u.x + u.w && x + w > u.x && y < u.y + u.h && y + h > u.y);
  for (let y = 0; y < 200; y += 1) {
    for (let x = 0; x <= GRID_COLUMNS - w; x += 1) {
      if (!overlaps(x, y)) return { x, y };
    }
  }
  return { x: 0, y: 0 };
}

/**
 * The layout: what is placed in the main area.
 *
 * **Read once at boot, then patched.** A refresh of the card list must not
 * bring the layout back from disk — that is how a dragged card jumps back.
 */
export function useLayout(reportError: ReportError): {
  layout: LayoutState | null;
  units: LayoutUnit[];
  density: ViewDensity;
  placeCard: (card: CardInstanceInfo) => void;
  removeCard: (card: CardInstanceInfo) => void;
  setUnits: (units: LayoutUnit[]) => void;
  setDensity: (density: ViewDensity) => void;
  /** Reads the layout again ✓ (the board changed ✓ → the cells were re-bound ✓) */
  refresh: () => void;
  /**
   * **The host puts the default cards back** ✓ (`layoutResetDefault` ✓) and
   * the returned state becomes the layout ✓. Resolves `null` when the host
   * refused — the failure went to the one exit ✓.
   */
  resetToDefault: () => Promise<LayoutState | null>;
} {
  const [layout, setLayout] = useState<LayoutState | null>(null);
  const layoutRef = useRef<LayoutState | null>(null);
  const report = useLatest(reportError);

  /** Reads the layout again ✓ (the board changed ✓ → the cells were re-bound ✓) */
  const refresh = useCallback(() => {
    const api = window.cockpit;
    if (!api) return;
    void api
      .layoutGet()
      .then((loaded) => {
        layoutRef.current = loaded;
        setLayout(loaded);
      })
      .catch((cause: unknown) => report.current(envelopeOf(cause)));
  }, [report]);

  useEffect(() => {
    const api = window.cockpit;
    if (!api) return undefined;
    let disposed = false;
    void api
      .layoutGet()
      .then((loaded) => {
        if (disposed) return;
        layoutRef.current = loaded;
        setLayout(loaded);
      })
      .catch((cause: unknown) => report.current(envelopeOf(cause)));
    return () => {
      disposed = true;
    };
  }, [report]);

  const persist = useCallback(
    (next: LayoutState) => {
      layoutRef.current = next;
      setLayout(next);
      const api = window.cockpit;
      if (!api) return;
      void api.layoutSet(next).catch((cause: unknown) => {
        report.current(envelopeOf(cause));
      });
    },
    [report],
  );

  const setUnits = useCallback(
    (units: LayoutUnit[]) => {
      const current = layoutRef.current;
      if (current === null) return;
      persist(withUnits(current, units));
    },
    [persist],
  );

  const setDensity = useCallback(
    (density: ViewDensity) => {
      const current = layoutRef.current;
      if (current === null) return;
      persist(withDensity(current, density));
    },
    [persist],
  );

  /** The key of a card in the layout: `(cardId, connectionId)`. */
  const keyOf = (card: CardInstanceInfo): string =>
    `${card.cardId}::${card.connectionId ?? ''}`;

  const placeCard = useCallback(
    (card: CardInstanceInfo) => {
      const current = layoutRef.current;
      if (current === null) return;
      const key = keyOf(card);
      if (current.units.some((u) => `${u.cardId}::${u.connectionId ?? ''}` === key)) return;
      // **The default cell has one home** (`defaultUnit` in
      // shared/layout.ts): the size comes from the layout.w/h the card
      // declares — the author's wish; the position takes the first free spot,
      // so that three cards do not stack on (0, 0).
      const unit = defaultUnit(card.cardId, card.connectionId, card.layout);
      persist(withUnits(current, [...current.units, { ...unit, ...firstFreeSpot(current.units, unit.w, unit.h) }]));
    },
    [persist],
  );

  const removeCard = useCallback(
    (card: CardInstanceInfo) => {
      const current = layoutRef.current;
      if (current === null) return;
      const key = keyOf(card);
      persist(
        withUnits(
          current,
          current.units.filter((u) => `${u.cardId}::${u.connectionId ?? ''}` !== key),
        ),
      );
    },
    [persist],
  );

  const resetToDefault = useCallback((): Promise<LayoutState | null> => {
    const api = window.cockpit;
    if (!api) return Promise.resolve(null);
    return api
      .layoutResetDefault()
      .then((loaded) => {
        // **The host's answer is the layout now** ✓ (the same write path as
        // a drag ✓ — one owner, no second copy ✓).
        layoutRef.current = loaded;
        setLayout(loaded);
        return loaded;
      })
      .catch((cause: unknown) => {
        report.current(envelopeOf(cause));
        return null;
      });
  }, [report]);

  return {
    layout,
    units: layout?.units ?? [],
    density: layout?.density ?? 'comfortable',
    placeCard,
    removeCard,
    setUnits,
    setDensity,
    refresh,
    resetToDefault,
  };
}

/** The activity stream: what the host did, newest first. */
export function useActivity(limit = 200): {
  activity: ActivityEntry[];
  log: (level: ActivityLevel, message: string) => void;
} {  const [activity, setActivity] = useState<ActivityEntry[]>([]);
  const idRef = useRef(0);

  const log = useCallback(
    (level: ActivityLevel, message: string) => {
      idRef.current += 1;
      const entry: ActivityEntry = { id: idRef.current, at: Date.now(), level, message };
      setActivity((previous) => [entry, ...previous].slice(0, limit));
    },
    [limit],
  );

  return { activity, log };
}

/**
 * The moment each terminal session was first seen ✓.
 *
 * → The session rows of the sidebar name the **opening time** (`HH:MM` ✓)
 *   instead of a hex id ✓ → but the session objects carry no time and the
 *   opening happens inside the terminal hook ✓ → so the shell records the
 *   moment a session id first shows up ✓ — the render that notices the
 *   session is the moment it opened ✓ (`HH:MM` precision ✓).
 * → A session that was closed and re-opened gets a **new** id ✓ → the map
 *   never lies about an old session ✓.
 */
export function useSessionOpenedAt(sessions: readonly TerminalTab[]): Record<string, number> {
  const openedAtRef = useRef(new Map<string, number>());
  for (const session of sessions) {
    if (!openedAtRef.current.has(session.sessionId)) {
      openedAtRef.current.set(session.sessionId, Date.now());
    }
  }
  // A plain object read: the map is a ref, the render that saw the session
  // is the one that shows its time.
  const result: Record<string, number> = {};
  for (const [id, at] of openedAtRef.current) result[id] = at;
  return result;
}

/* ══════════════════════════════════════════════════════════════════
   The one exit — every failure comes out of here
   ══════════════════════════════════════════════════════════════════ */

/**
 * The codes a **link that opened again** clears.
 *
 * → The rule of the design record §7.2 ✓: "the same merge key pops up once
 *   per session ✓ · until an operation of that kind **succeeded** once ✓" ✓ →
 *   and for a dropped link the success is **the link opening again** ✓ — not
 *   a command that happened to run ✓.
 * → So the list holds the codes that describe **the link or the path to the
 *   board** ✓ — the port that is busy ✓ the host that is unreachable ✓ the
 *   device that is offline ✓ the credential that was refused ✓ — and **not**
 *   the codes that describe **one request** ✓ (`CONN_BUSY` ✓ — another
 *   command was running ✓ · the runtime sampling fine does not make the
 *   connection idle ✓).
 */
export const CONNECTION_CODES: readonly ErrorCode[] = [
  'CONN_OPEN_FAILED',
  'CONN_CLOSED',
  'CONN_TIMEOUT',
  'PORT_BUSY',
  'FILE_TRANSFER_FAILED',
  'SERIAL_PORT_NOT_FOUND',
  'SSH_AUTH_NO_CREDENTIAL',
  'SSH_AUTH_REJECTED',
  'SSH_HOST_UNREACHABLE',
  'SSH_HOST_KEY_MISMATCH',
  'ADB_TOOL_MISSING',
  'ADB_DEVICE_OFFLINE',
  'ADB_DEVICE_UNAUTHORIZED',
  'device_absent',
  'timeout',
];

/**
 * Let the connection failures of that board show again ✓.
 *
 * → The design record §7.2 ✓: a merge key pops up **once per session** ✓ —
 *   "until an operation of that kind succeeded once" ✓ → and for a dropped
 *   link the success is **the link opening again** ✓ (not a command that
 *   happened to run ✓).
 * → The ids are **both** the board ✓ and the connection ✓ — the merge key is
 *   whichever the failing layer knew ✓ (the board ✓ when it knew it ✓ · the
 *   connection ✓ when it did not ✓) → so both are cleared ✓.
 * → With **no** id at all ✓ (the runtime runs on something that is not a
 *   board ✓) the code is cleared **everywhere** ✓ — the success was not
 *   about a board ✓.
 */
export function clearConnectionFailures(
  succeed: (code: ErrorCode, boardId?: string) => void,
  boardId: string | null,
  profileId: string | null,
): void {
  const ids = [boardId, profileId].filter((id): id is string => id !== null);
  for (const code of CONNECTION_CODES) {
    if (ids.length === 0) {
      succeed(code);
      continue;
    }
    for (const id of ids) succeed(code, id);
  }
}

/**
 * What the merge rule decided about a failure ✓.
 *
 * | Verdict | What it means |
 * |---|---|
 * | `shown` | the pop-up opens ✓ (and the failure is remembered ✓) |
 * | `muted` | the user asked not to see this class of failure again ✓ (§7.3 ✓) |
 * | `duplicate` | this failure was already shown ✓ (§7.2 ✓) |
 */
export type ErrorVerdict = 'shown' | 'muted' | 'duplicate';

/**
 * The merge rule ✓ (the design record §7.2 ✓).
 *
 * → **The list of the muted codes wins** ✓ → the pop-up does not open ✓.
 * → **Then the memory of the shown failures** ✓ → the same code on the same
 *   board does not open it a second time ✓ (`ErrorDedup` ✓ · the merge key
 *   is the code plus the board ✓).
 * → **Then the pop-up opens** ✓ and the failure is remembered ✓.
 *
 * → The muted list is a **parameter** ✓ and not read here ✓ — the caller
 *   owns the storage ✓ (the shell ✓) → so this stays testable ✓.
 */
export function admitError(
  envelope: AppErrorPayload,
  dedup: ErrorDedup,
  isMuted: (code: ErrorCode) => boolean,
): ErrorVerdict {
  if (isMuted(envelope.code)) return 'muted';
  if (dedup.alreadyShown(envelope)) return 'duplicate';
  dedup.markShown(envelope);
  return 'shown';
}

/**
 * The line the activity log gets ✓.
 *
 * → It carries the **code** ✓ · **the localised sentence** ✓ (`errorText`
 *   ✓ — the wording the pop-up shows too ✓) · **the raw message** ✓ — the
 *   code is what a person or an agent looks for ✓, the sentence is what the
 *   person can read ✓, and the raw message carries the parameters (the
 *   port, the host) ✓ that the sentence deliberately leaves out ✓.
 * → The log is written **whatever the pop-up does** ✓ (§7.3 ✓: the mute
 *   hides the pop-up ✓ · never the fact ✓).
 */
export function errorLogLine(envelope: AppErrorPayload, locale: Locale = 'zh-Hans'): string {
  return `${envelope.code} · ${pick(errorText(envelope.code), locale)} · ${envelope.message}`;
}

/** The exit the shell draws ✓. */
export interface ErrorExit {
  /** The failure the pop-up shows — `null` when there is none ✓ */
  envelope: AppErrorPayload | null;
  /** The one door every failure comes through ✓ */
  report: ReportError;
  /** The pop-up goes away ✓ */
  close: () => void;
  /** Mute a class of failure ✓ (the list is written down ✓) */
  suppress: (code: ErrorCode) => void;
  /** A success of that kind — the failure of that kind may show again ✓ */
  succeed: (code: ErrorCode, boardId?: string) => void;
}

/**
 * The one exit of the shell ✓.
 *
 * → **Both paths go through it** ✓: the failure of an IPC call ✓ (the hooks
 *   below hand it over ✓) and the failure the host pushes over
 *   `IPC.errorReport` ✓ (a workflow step that failed ✓ · a card whose host
 *   call threw ✓ · a terminal whose link dropped ✓) → one pop-up serves both
 *   ✓ (the design record §7.4 ✓) → and the merge rule therefore applies to
 *   both ✓ (otherwise the same failure would pop up twice ✓ — once from each
 *   path ✓).
 * → The **memory of the shown failures lives here** ✓ → it survives the
 *   re-renders ✓ and it dies with the window ✓ (once per session ✓).
 */
export function useErrorExit(
  log: (level: ActivityLevel, message: string) => void,
  locale: Locale = 'zh-Hans',
): ErrorExit {
  /**
   * The failures that are waiting to be shown ✓ (**a queue** ✓).
   *
   * → The pop-up shows **one** at a time ✓ → a failure that arrives while
   *   another one is open must **not replace it** ✓ (the one that was
   *   replaced was already marked as shown ✓ → it would never be seen ✓ and
   *   it would never come back ✗).
   * → So they wait their turn ✓ → closing the pop-up brings the next one ✓.
   */
  const [queue, setQueue] = useState<AppErrorPayload[]>([]);
  const envelope = queue.length > 0 ? (queue[0] as AppErrorPayload) : null;
  // → The memory is created once ✓ — a new instance per render would forget
  //   everything the render before it showed ✗.
  const dedupRef = useRef<ErrorDedup | null>(null);
  if (dedupRef.current === null) dedupRef.current = new ErrorDedup();
  const dedup = dedupRef.current;

  const report = useCallback(
    (failure: AppErrorPayload) => {
      // → **The log first** ✓ — the fact is recorded even when the pop-up
      //   stays shut ✓ (§7.3 ✓).
      log('error', errorLogLine(failure, locale));
      if (admitError(failure, dedup, isSuppressed) !== 'shown') return;
      // → **It waits its turn** ✓ (the pop-up shows one at a time ✓).
      setQueue((waiting) => [...waiting, failure]);
    },
    [dedup, log, locale],
  );

  // → The failures the host pushes ✓ → the same door ✓.
  useEffect(() => {
    const api = window.cockpit;
    if (!api || typeof api.onError !== 'function') return undefined;
    return api.onError((payload: AppErrorPayload) => report(payload));
  }, [report]);

  // → Closing the pop-up brings the next failure ✓ (the queue ✓).
  const close = useCallback(() => setQueue((waiting) => waiting.slice(1)), []);

  const suppress = useCallback((code: ErrorCode) => {
    suppressCode(code);
    // → The pop-up goes away with the mute ✓ — the user asked for silence ✓.
    // → **And the waiting failures of that code go with it** ✓ (they would
    //   never be shown ✓ — the user asked for silence ✓).
    setQueue((waiting) => waiting.filter((failure) => failure.code !== code));
  }, []);

  const succeed = useCallback(
    (code: ErrorCode, boardId?: string) => {
      dedup.clearFor(code, boardId);
    },
    [dedup],
  );

  return { envelope, report, close, suppress, succeed };
}

/**
 * The tag stream: the latest reading for every tag plus a short history.
 *
 * The detail panel needs **raw host data**, not the pretty value the cards
 * draw: the same `TagReading` the main process puts into the store (status,
 * reason, at, seq). The history is renderer memory only — the host has no
 * "read history" IPC, and adding one is a main/contract change.
 */
export interface TagStream {
  /** Latest reading per tag, sorted by tag name. */
  readings: TagReading[];
  latestFor: (tag: string) => TagReading | undefined;
  historyFor: (tag: string) => readonly TagReading[];
  /** Total number of stored samples across every tag. */
  sampleCount: number;
}

export function useTagStream(limitPerTag = 120): TagStream {
  const latestRef = useRef(new Map<string, TagReading>());
  const historyRef = useRef(new Map<string, TagReading[]>());
  const [version, setVersion] = useState(0);

  useEffect(() => {
    const api = window.cockpit;
    if (!api) return undefined;
    let disposed = false;
    const push = (reading: TagReading): void => {
      if (disposed) return;
      latestRef.current.set(reading.tag, reading);
      const history = historyRef.current.get(reading.tag) ?? [];
      history.push(reading);
      if (history.length > limitPerTag) history.splice(0, history.length - limitPerTag);
      historyRef.current.set(reading.tag, history);
      // One bump per batch is enough for React to re-render; a burst of
      // pushes in the same tick is rare (the sampler groups its reads).
      setVersion((value) => value + 1);
    };
    void api
      .tagsReadings()
      .then((list) => {
        for (const reading of list) push(reading);
      })
      .catch(() => undefined);
    const off = api.onTagChanged(push);
    return () => {
      disposed = true;
      off();
    };
  }, [limitPerTag]);

  const readings = useMemo(
    () => [...latestRef.current.values()].sort((a, b) => a.tag.localeCompare(b.tag)),
    // `version` is the render trigger: the maps are mutable refs.
    [version],
  );

  const latestFor = useCallback((tag: string) => latestRef.current.get(tag), []);
  const historyFor = useCallback(
    (tag: string): readonly TagReading[] => historyRef.current.get(tag) ?? [],
    [],
  );
  const sampleCount = useMemo(
    () => [...historyRef.current.values()].reduce((sum, list) => sum + list.length, 0),
    [version],
  );

  return { readings, latestFor, historyFor, sampleCount };
}

/**
 * The card broker: the only channel between a card and the host.
 *
 * Its behaviour is a security boundary (see `cards/broker.ts`) — this hook
 * only owns its lifetime.
 */
export function useBroker(): CardBroker | null {
  const [broker, setBroker] = useState<CardBroker | null>(null);
  useEffect(() => {
    const api = window.cockpit;
    if (!api) return undefined;
    const cardBroker = new CardBroker(api);
    setBroker(cardBroker);
    const onMessage = (event: MessageEvent): void => cardBroker.handleMessage(event);
    window.addEventListener('message', onMessage);
    return () => {
      window.removeEventListener('message', onMessage);
      cardBroker.dispose();
      setBroker(null);
    };
  }, []);
  return broker;
}
