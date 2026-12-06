import { describe, it, expect } from 'vitest';
import type { ConnectionInfo } from '../../src/shared/ipc-contract';
import type { RuntimeStatus } from '../../src/shared/runtime-status';
import { boardsOf, boardStateOf, transportsOfBoard } from '../../src/renderer/shell/devices';

/**
 * The interface layer knows boards only (`devices.ts`).
 *
 * ── Why this layer exists ──
 *
 * → The physical board and the connection are two layers (contract
 *   `docs/spec/02-board-pack.md` section 10.2) — a board has three
 *   connections (ADB / serial / SSH), so the interface groups them by board.
 * → The user was explicit on 2026-11-16: "support the selection of a board
 *   only, do not put the connections in there."
 *   → The interface layer knows boards only → the host picks the connection.
 *
 * → `device_key` is "which board" — every connection of the same board
 *   carries the same value.
 */
function conn(
  id: string,
  deviceKey: string,
  overrides: Partial<ConnectionInfo> = {},
): ConnectionInfo {
  return {
    id,
    label: id,
    transport: 'adb',
    boardPack: 'rk3588-atk',
    deviceKey,
    current: false,
    synthetic: false,
    target: '',
    capabilities: { exec: true, pty: false, files: true, exitCode: true },
    ...overrides,
  };
}

describe('Grouping by board', () => {
  it('a shipped board and a user-added board keep separate deletion rights', () => {
    const boards = boardsOf([
      conn('shipped', 'SHIPPED'),
      conn('mine', 'MY-BOARD', { deletable: true }),
    ]);
    expect(boards.map((board) => [board.deviceKey, board.deletable])).toEqual([
      ['SHIPPED', false],
      ['MY-BOARD', true],
    ]);
  });

  it('the several connections of one board collapse into one board', () => {
    const boards = boardsOf([
      conn('board-adb', 'atk-01', { label: 'Board · ADB' }),
      conn('board-serial', 'atk-01', { label: 'Board · Serial', transport: 'serial' }),
      conn('board-ssh', 'atk-01', { label: 'Board · SSH', transport: 'ssh' }),
      conn('guest', 'guest', { label: 'Guest', transport: 'ssh' }),
    ]);
    expect(boards.map((b) => b.deviceKey)).toEqual(['atk-01', 'guest']);
    expect(boards[0]?.connectionCount).toBe(3);
  });

  it('the current board comes first (the person choosing sees the board they are on)', () => {
    const boards = boardsOf([
      conn('guest', 'guest', { label: 'Guest', transport: 'ssh' }),
      conn('board-adb', 'atk-01', { label: 'Board · ADB', current: true }),
    ]);
    expect(boards.map((b) => b.deviceKey)).toEqual(['atk-01', 'guest']);
    expect(boards[0]?.current).toBe(true);
    expect(boards[1]?.current).toBe(false);
  });

  it('the board pack is the model of the board', () => {
    const boards = boardsOf([
      conn('board-adb', 'atk-01', { boardPack: 'rk3588-atk' }),
      conn('fake-board', 'fake-board', { boardPack: 'rk3588-atk' }),
    ]);
    expect(boards.map((b) => b.boardPack)).toEqual(['rk3588-atk', 'rk3588-atk']);
  });

  it('a connection without a board pack is not a board (the local machine and the guest are not boards)', () => {
    const boards = boardsOf([
      conn('local', 'local', { boardPack: null, transport: 'local' }),
      conn('guest', 'guest', { boardPack: null, transport: 'ssh' }),
      conn('board-adb', 'atk-01', { boardPack: 'rk3588-atk' }),
    ]);
    // Only a connection bound to a board pack is a board — the same measure as at
    // runtime (`src/main/tags/runtime.ts`)
    expect(boards.map((b) => b.deviceKey)).toEqual(['atk-01']);
  });

  it('a board has exactly one "current" — two claims to be current mean the data is inconsistent', () => {
    const boards = boardsOf([
      conn('board-adb', 'atk-01', { current: true }),
      conn('board-ssh', 'atk-01', { current: true }),
    ]);
    // Only the first one counts (the second one is never guessed at)
    expect(boards[0]?.current).toBe(true);
    expect(boards.length).toBe(1);
  });

  it('no connection gives an empty array (not a board without connections)', () => {
    expect(boardsOf([])).toEqual([]);
  });
});

/**
 * **The fake board is not a second physical board** (`AGENTS.md` §8 ✓).
 *
 * → The interface has to label it as synthetic data on every screen ✓ →
 *   the picker knows which board is the synthetic one ✓ and lists it
 *   **after** every real board ✓.
 */
describe('The synthetic board (fake-board)', () => {
  it('is marked as synthetic and is listed after every real board', () => {
    const boards = boardsOf([
      conn('fake', 'fake-board', { synthetic: true, boardPack: 'fake-pack' }),
      conn('a', 'ATK-DLRK3588'),
      conn('b', 'RPI-5'),
    ]);
    expect(boards.map((b) => b.deviceKey)).toEqual(['ATK-DLRK3588', 'RPI-5', 'fake-board']);
    expect(boards[2]?.synthetic).toBe(true);
    expect(boards[0]?.synthetic).toBe(false);
  });

  it('a board that does not say it is synthetic is a real board (the field may be missing)', () => {
    const boards = boardsOf([conn('a', 'ATK-DLRK3588', { synthetic: undefined })]);
    expect(boards[0]?.synthetic).toBe(false);
  });

  it('the current board still comes first even when it is the synthetic one', () => {
    const boards = boardsOf([
      conn('a', 'ATK-DLRK3588'),
      conn('fake', 'fake-board', { synthetic: true, boardPack: 'fake-pack', current: true }),
    ]);
    expect(boards.map((b) => b.deviceKey)).toEqual(['fake-board', 'ATK-DLRK3588']);
  });
});

/**
 * **Every state has its own sentence** — the picker names the state of the
 * board: sampling / sampling paused / connection failed / not connected /
 * no board detected.
 */
describe('The state of a board (boardStateOf)', () => {
  const ATK = boardsOf([conn('serial-1', 'ATK-DLRK3588', { current: true, transport: 'serial' })])[0]!;

  it('sampling on that board says Sampling (the zh-Hans sentence below)', () => {
    const runtime: RuntimeStatus = { state: 'running', profileId: 'serial-1' };
    expect(boardStateOf(ATK, runtime, [conn('serial-1', 'ATK-DLRK3588', { current: true })])).toEqual({
      label: { 'zh-Hans': '采样中', en: 'Sampling' },
      tone: 'ok',
    });
  });

  it('a paused sampling says Sampling paused (the person paused it)', () => {
    const runtime: RuntimeStatus = { state: 'paused', profileId: 'serial-1' };
    expect(boardStateOf(ATK, runtime, [conn('serial-1', 'ATK-DLRK3588', { current: true })])).toEqual({
      label: { 'zh-Hans': '采样已暂停', en: 'Sampling paused' },
      tone: 'warn',
    });
  });

  it('a runtime error on that board says Connection failed (danger — not the same as "never connected")', () => {
    const runtime: RuntimeStatus = { state: 'error', profileId: 'serial-1' };
    expect(boardStateOf(ATK, runtime, [conn('serial-1', 'ATK-DLRK3588', { current: true })])).toEqual({
      label: { 'zh-Hans': '连接失败', en: 'Connection failed' },
      tone: 'danger',
    });
  });

  it('an error on another board does not stain this board (stays not connected)', () => {
    const runtime: RuntimeStatus = { state: 'error', profileId: 'other-conn' };
    const connections = [
      conn('serial-1', 'ATK-DLRK3588', { current: true }),
      conn('other-conn', 'OTHER-BOARD'),
    ];
    expect(boardStateOf(ATK, runtime, connections).label['zh-Hans']).toBe('未连接');
    expect(boardStateOf(ATK, runtime, connections).tone).toBe('muted');
  });

  it('no sampling at all says not connected (never a made-up state)', () => {
    expect(boardStateOf(ATK, { state: 'idle' }, [conn('serial-1', 'ATK-DLRK3588', { current: true })]).label['zh-Hans']).toBe('未连接');
  });
});

describe('The transports of a board', () => {
  it('lists the transports of that board only, without duplicates, in connection order', () => {
    const connections = [
      conn('serial-1', 'ATK-DLRK3588', { transport: 'serial' }),
      conn('adb-1', 'ATK-DLRK3588', { transport: 'adb' }),
      conn('ssh-1', 'ATK-DLRK3588', { transport: 'ssh' }),
      conn('other', 'OTHER-BOARD', { transport: 'adb' }),
    ];
    expect(transportsOfBoard('ATK-DLRK3588', connections)).toEqual(['serial', 'adb', 'ssh']);
    expect(transportsOfBoard('OTHER-BOARD', connections)).toEqual(['adb']);
    expect(transportsOfBoard('NOBODY', connections)).toEqual([]);
  });

  it('two connections of the same transport are listed once', () => {
    const connections = [
      conn('adb-1', 'ATK-DLRK3588', { transport: 'adb' }),
      conn('adb-2', 'ATK-DLRK3588', { transport: 'adb' }),
    ];
    expect(transportsOfBoard('ATK-DLRK3588', connections)).toEqual(['adb']);
  });
});
