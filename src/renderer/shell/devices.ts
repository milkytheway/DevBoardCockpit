import type { ConnectionInfo, TransportKind } from '../../shared/ipc-contract';
import type { RuntimeStatus } from '../../shared/runtime-status';
import type { ReadingTone } from './format';
import type { Localised } from './i18n';

/**
 * **The interface layer only knows boards** (the board and its connections
 * are two layers ✓ — contract `spec/02` §10.2 ✓).
 *
 * ── Why this layer exists ──
 *
 * → A board has **three connections: ADB / serial / SSH** ✓ → **they are the
 *   same board** ✓
 * → The interface has to make the user think in **boards** ✓, not in
 *   **channels** ✓.
 * → The user was explicit on 2026-11-16: **only board selection, do not put
 *   the connections in there** ✓
 *   → **The menu lists boards only** ✓ → **the host picks the connection** ✓.
 *
 * ── Four rules (**all of them "never guess"** ✓) ──
 *
 * | # | Rule | Why |
 * |---|---|---|
 * | 1 | **The name of the device is its `device_key`** ✓ | **Do not invent a name** ✗ — the three connections carry different labels (`Board · ADB` / `Board · Serial` / `Board · SSH` ✓) → **picking one of them is an invention** ✗ → **use its identity** ✓ |
 * | 2 | **A connection without a board pack is not a board** ✓ | **The local machine and the guest are not boards** ✓ — the same measure as at runtime ✓ (`tags/runtime.ts` ✓) |
 * | 3 | **The current board comes first** ✓ | The person choosing a board **first sees which one they are using** ✓ |
 * | 4 | **A board has exactly one "current"** ✓ | Two things claiming to be current means **the data is inconsistent** ✓ → **only the first one counts** ✓ (**never guess who the second one is** ✓) |
 */

/** A board (**this is all the interface sees** ✓ — **the connections are not listed** ✓) */
export interface Board {
  /** **The identity of this board** ✓ (**its name is the same** ✓ — not invented ✓) */
  deviceKey: string;
  /** **The board pack** (**the model of this board** ✓) */
  boardPack: string;
  /** **The current runtime uses this board** ✓ */
  current: boolean;
  /** **How many connections this board has** ✓ (**information only** ✓ — **the interface does not let the user pick a connection** ✓) */
  connectionCount: number;
  /** A user-added board can be removed; a shipped board cannot. */
  deletable: boolean;
  /**
   * **The fake board** (`AGENTS.md` §8 ✓ — the interface labels it as
   * synthetic data on every screen ✓). A board whose connections do not say
   * they are synthetic is a real board ✓.
   */
  synthetic: boolean;
}

/**
 * Groups the connections by board.
 *
 * → **Only the connections bound to a board pack are kept** ✓ (**the local
 *   machine and the guest are not boards** ✓)
 * → **The current board comes first** ✓, the rest keep the input order ✓ —
 *   and **the synthetic board comes after every real board** ✓ (`AGENTS.md`
 *   §8 ✓: the real boards are listed first, the fake one last ✓).
 * → **The name of a board is its `device_key`** ✓ (**not invented** ✓).
 */
export function boardsOf(connections: readonly ConnectionInfo[]): Board[] {
  const byKey = new Map<string, Board>();
  for (const connection of connections) {
    // **A connection without a board pack is not a board** ✓ (the local machine / the guest ✓ — they are "machines", not "boards" ✓)
    if (connection.boardPack === null) continue;
    const entry = byKey.get(connection.deviceKey);
    if (entry === undefined) {
      byKey.set(connection.deviceKey, {
        deviceKey: connection.deviceKey,
        boardPack: connection.boardPack,
        current: connection.current,
        connectionCount: 1,
        deletable: connection.deletable === true,
        synthetic: connection.synthetic === true,
      });
      continue;
    }
    // **Only the first `current` counts** ✓ (**two places claiming to be "current" means the data is confused** ✓)
    if (!entry.current && connection.current) entry.current = true;
    entry.connectionCount += 1;
    entry.deletable = entry.deletable && connection.deletable === true;
    // **One synthetic connection makes the whole board synthetic** ✓ (all of
    // its connections are the application's own invention ✓).
    entry.synthetic = entry.synthetic || connection.synthetic === true;
  }

  const boards = [...byKey.values()];
  // **The current board comes first** ✓; among the rest **the real boards
  // come before the synthetic one** ✓ (the fake board is last ✓).
  const currentFirst = boards.filter((board) => board.current);
  const rest = boards.filter((board) => !board.current);
  const real = rest.filter((board) => !board.synthetic);
  const synthetic = rest.filter((board) => board.synthetic);
  return [...currentFirst, ...real, ...synthetic];
}

/** How a sentence about the state of one board reads, and how loud it is. */
export interface BoardStateText {
  label: Localised;
  tone: ReadingTone;
}

const BOARD_STATES = {
  sampling: { 'zh-Hans': '采样中', en: 'Sampling' },
  paused: { 'zh-Hans': '采样已暂停', en: 'Sampling paused' },
  failed: { 'zh-Hans': '连接失败', en: 'Connection failed' },
  notConnected: { 'zh-Hans': '未连接', en: 'Not connected' },
} satisfies Record<string, Localised>;

/**
 * The state of one board, from the runtime's point of view ✓.
 *
 * → **Sampling / Sampling paused / Connection failed** — the runtime names
 *   the connection it sits on (`profileId`) → only when that connection
 *   belongs to **this board** does its state describe this board (a failure
 *   on another board must not stain this one).
 * → Everything else is **not connected** — the sampling is not on (never a
 *   made-up state).
 */
export function boardStateOf(
  board: Board,
  runtime: RuntimeStatus | undefined,
  connections: readonly ConnectionInfo[],
): BoardStateText {
  const onConnection =
    runtime?.profileId === undefined
      ? undefined
      : connections.find((connection) => connection.id === runtime.profileId);
  const onThisBoard =
    onConnection !== undefined &&
    onConnection.boardPack !== null &&
    onConnection.deviceKey === board.deviceKey;
  if (onThisBoard && runtime !== undefined) {
    switch (runtime.state) {
      case 'running':
        return { label: BOARD_STATES.sampling, tone: 'ok' };
      case 'paused':
        return { label: BOARD_STATES.paused, tone: 'warn' };
      case 'error':
        return { label: BOARD_STATES.failed, tone: 'danger' };
      default:
        break;
    }
  }
  return { label: BOARD_STATES.notConnected, tone: 'muted' };
}

/**
 * The transports of one board, in connection order, without duplicates ✓.
 *
 * → A non-current board row shows these as its hint (Serial · ADB · SSH —
 *   the ways this board can be reached).
 */
export function transportsOfBoard(
  deviceKey: string,
  connections: readonly ConnectionInfo[],
): TransportKind[] {
  const seen: TransportKind[] = [];
  for (const connection of connections) {
    if (connection.boardPack === null || connection.deviceKey !== deviceKey) continue;
    if (!seen.includes(connection.transport)) seen.push(connection.transport);
  }
  return seen;
}

/**
 * The transport the composite names for a board ✓.
 *
 * → The connection the runtime sits on ✓ (that is the one being sampled ✓) →
 *   otherwise the board's current connection ✓ → otherwise its first one ✓ →
 *   `null` when the board has no connection at all ✓.
 */
export function boardTransportOf(
  board: Board,
  runtime: RuntimeStatus | undefined,
  connections: readonly ConnectionInfo[],
): TransportKind | null {
  const own = connections.filter(
    (connection) => connection.boardPack !== null && connection.deviceKey === board.deviceKey,
  );
  const runtimeConnection =
    runtime?.profileId === undefined
      ? undefined
      : own.find((connection) => connection.id === runtime.profileId);
  const current = own.find((connection) => connection.current);
  return (runtimeConnection ?? current ?? own[0])?.transport ?? null;
}
