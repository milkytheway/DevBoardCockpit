import { describe, it, expect } from 'vitest';
import { selectDevice } from '../../../src/main/profiles/device-select';
import type { ConnectionProfile } from '../../../src/main/profiles/schema';
import type { RuntimeStatus } from '../../../src/shared/runtime-status';

/**
 * **Picking a board = the host picks the connection** (the board itself and
 * the connection are two layers — contract `spec/02` §10.2).
 *
 * Why the host picks:
 *
 * → The interface **lists only the boards** (the operator said so explicitly
 *   on 2026-11-16: "only the selection of a board is supported, do not put
 *   the connections into it").
 * → One board has **three connections, ADB / serial / SSH**, and **only the
 *   host knows which one works**.
 * → The interface picks → **it does not silently do something else** →
 *   **when it cannot connect it has to say so**.
 *
 * Three rules:
 *
 * | # | Rule | Why |
 * |---|---|---|
 * | 1 | **already on that board → it does not connect again** | **a pointless connection loses the readings** — the sampler restarts |
 * | 2 | **the connections of that board are tried one by one** | **the operator clicks a board, not a channel** → the host picks one that works |
 * | 3 | **none of them works → it reports an error** | **it does not silently switch to another board** |
 */

/** A connection profile (**only the fields that are used here**) */
function profile(id: string, deviceKey: string, label = id): ConnectionProfile {
  return {
    id,
    label,
    transport: 'adb',
    board_pack: 'rk3588-atk',
    device_key: deviceKey,
    options: {},
  };
}

const ATK: ConnectionProfile[] = [
  profile('board-adb', 'atk-01', 'board · ADB'),
  profile('board-serial', 'atk-01', 'board · serial'),
  profile('board-ssh', 'atk-01', 'board · SSH'),
  profile('fake-board', 'fake-board', 'fake board · synthetic data'),
];

/** One record of "starting the runtime" — it asserts which connections the host really tried */
interface Attempt {
  profileId: string;
  status: RuntimeStatus;
}

function runtime(
  results: Record<string, RuntimeStatus>,
  current: string | null = null,
  opts: { paused?: boolean } = {},
): { attempts: Attempt[]; deps: Parameters<typeof selectDevice>[2] } {
  const attempts: Attempt[] = [];
  return {
    attempts,
    deps: {
      currentProfileId: () => current,
      // → **The pause is visible to the selector** ✓ (a paused runtime on this
      //   board is **not** "already on it" ✓ — it must be restarted ✓)
      ...(opts.paused ? { isPaused: () => true } : {}),
      start: async (p: ConnectionProfile) => {
        const status = results[p.id] ?? { state: 'error', detail: `no result was arranged for ${p.id}` };
        attempts.push({ profileId: p.id, status });
        return status;
      },
    },
  };
}

describe('picking a board', () => {
  it('**a board → the host picks its first connection** (**the operator clicks a board, not a channel**)', async () => {
    const rt = runtime({ 'board-adb': { state: 'running' } });
    const result = await selectDevice(ATK, 'atk-01', rt.deps);
    expect(result).toEqual({ ok: true, profileId: 'board-adb', reused: false });
    expect(rt.attempts.map((a) => a.profileId)).toEqual(['board-adb']);
  });

  it('**already on that board → it does not connect again** (a pointless connection loses the readings)', async () => {
    const rt = runtime({}, 'board-ssh');
    const result = await selectDevice(ATK, 'atk-01', rt.deps);
    expect(result).toEqual({ ok: true, profileId: 'board-ssh', reused: true });
    // **It was never started** — the sampler was not restarted
    expect(rt.attempts).toEqual([]);
  });

  it('**the first one cannot be reached → the next one is tried** (**the board has other channels**)', async () => {
    const rt = runtime({
      'board-adb': { state: 'error', detail: 'adb: device not found' },
      'board-serial': { state: 'error', detail: 'the serial port COM3 does not exist' },
      'board-ssh': { state: 'running' },
    });
    const result = await selectDevice(ATK, 'atk-01', rt.deps);
    expect(result).toEqual({ ok: true, profileId: 'board-ssh', reused: false });
    expect(rt.attempts.map((a) => a.profileId)).toEqual([
      'board-adb',
      'board-serial',
      'board-ssh',
    ]);
  });

  it('**none of them works → it reports an error** (**it does not silently switch to another board**)', async () => {
    const rt = runtime({
      'board-adb': { state: 'error', detail: 'adb: device not found' },
    });
    const result = await selectDevice(ATK, 'atk-01', rt.deps);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.reason).toBe('connect_failed');
    // **It states that every one of them was tried** — not a vague "it failed"
    expect(result.detail).toContain('board-adb');
    expect(result.detail).toContain('board-ssh');
  });

  it('**there is no such device → not_found** (**it does not guess**)', async () => {
    const rt = runtime({});
    const result = await selectDevice(ATK, 'atk-99', rt.deps);
    expect(result).toEqual({ ok: false, reason: 'not_found', detail: 'no such device: atk-99' });
    expect(rt.attempts).toEqual([]);
  });

  it('**a fake board is a board as well** (**its connections are its own**)', async () => {
    const rt = runtime({ 'fake-board': { state: 'running' } });
    const result = await selectDevice(ATK, 'fake-board', rt.deps);
    expect(result).toEqual({ ok: true, profileId: 'fake-board', reused: false });
  });

  it('**a profile without `device_key` is filed under its own name** (**the old way of one board and one link**)', async () => {
    const legacy: ConnectionProfile = {
      id: 'legacy-ssh',
      label: 'the old connection',
      transport: 'ssh',
      board_pack: 'rk3588-atk',
      options: {},
    };
    const rt = runtime({ 'legacy-ssh': { state: 'running' } });
    const result = await selectDevice([legacy], 'legacy-ssh', rt.deps);
    expect(result).toEqual({ ok: true, profileId: 'legacy-ssh', reused: false });
  });

  /**
   * **The runtime is paused on this board → it is NOT "already on it"** ✓
   *
   * → The person paused the sampling on purpose (to open a terminal on the
   *   same serial port ✓) → picking the board again means "sample again" ✓ →
   *   answering "reused" would leave the runtime paused forever ✗ and the
   *   person would wonder why the panels stay empty ✗.
   */
  it('**a paused runtime on this board → it is restarted** (not "already on it")', async () => {
    const rt = runtime(
      { 'board-adb': { state: 'running' } },
      'board-serial',
      { paused: true },
    );
    const result = await selectDevice(ATK, 'atk-01', rt.deps);
    expect(result).toEqual({ ok: true, profileId: 'board-adb', reused: false });
    // **It was really started** — the pause was left
    expect(rt.attempts.map((a) => a.profileId)).toEqual(['board-adb']);
  });

  /**
   * **`avoidProfileIds` are tried last** ✓ — **never silently another board** ✓
   *
   * → The resume knows which connection it must not take first (the terminal
   *   the person just opened sits on it ✓ — a serial port carries one thing
   *   at a time ✓) → that connection is moved to the **end** of the
   *   candidates ✓ → the board is still the same board ✓ (an excluded
   *   candidate that then works is still this board ✓ — the order changes ✓,
   *   never the board ✗).
   */
  it('**avoided connections are tried last** (the order changes, the board does not)', async () => {
    const rt = runtime({
      'board-adb': { state: 'error', detail: 'adb: device not found' },
      'board-ssh': { state: 'error', detail: 'the host does not answer' },
      'board-serial': { state: 'running' },
    });
    const result = await selectDevice(ATK, 'atk-01', { ...rt.deps, avoidProfileIds: ['board-serial'] });
    expect(result).toEqual({ ok: true, profileId: 'board-serial', reused: false });
    // **The avoided one came last** — the adb and the ssh connection had
    // their chance first
    expect(rt.attempts.map((a) => a.profileId)).toEqual([
      'board-adb',
      'board-ssh',
      'board-serial',
    ]);
  });

  it('**an avoided connection that is the only one → it is still used** (avoided, not excluded)', async () => {
    const onlySerial: ConnectionProfile[] = ATK.filter((p) => p.id === 'board-serial');
    const rt = runtime({ 'board-serial': { state: 'running' } });
    const result = await selectDevice(onlySerial, 'atk-01', {
      ...rt.deps,
      avoidProfileIds: ['board-serial'],
    });
    expect(result).toEqual({ ok: true, profileId: 'board-serial', reused: false });
    expect(rt.attempts.map((a) => a.profileId)).toEqual(['board-serial']);
  });

  /**
   * **A running runtime on the connection that is avoided → the sampling is moved** ✓
   *
   * → "Sample on another connection" (the person wants the sampled serial port
   *   for a terminal ✓) is a resume with that connection avoided ✓.
   * → "Already on it → do not connect again" used to answer first ✗: the
   *   runtime stayed on the avoided connection ✗, the port was never released
   *   ✗ and the terminal that was opened right after failed with `PORT_BUSY`
   *   ✗ — the opposite of what the action says (measured on the real board on
   *   2026-12-06: nothing moved).
   * → So: **the others are tried first** ✓, and the avoided one is taken again
   *   only when none of them works ✓ (the board keeps sampling ✗ never
   *   another board ✗).
   */
  it('**a running runtime on the avoided connection → the sampling moves to another connection of the board**', async () => {
    const rt = runtime({ 'board-adb': { state: 'running' } }, 'board-serial');
    const result = await selectDevice(ATK, 'atk-01', {
      ...rt.deps,
      avoidProfileIds: ['board-serial'],
    });
    expect(result).toEqual({ ok: true, profileId: 'board-adb', reused: false });
    // **The avoided one was not started again** — the other one worked
    expect(rt.attempts.map((a) => a.profileId)).toEqual(['board-adb']);
  });

  it('**… and when none of the others works, the avoided one is taken back** (the board keeps sampling, it is not left in error)', async () => {
    const rt = runtime(
      {
        'board-adb': { state: 'error', detail: 'adb: device not found' },
        'board-ssh': { state: 'error', detail: 'the host does not answer' },
        'board-serial': { state: 'running' },
      },
      'board-serial',
    );
    const result = await selectDevice(ATK, 'atk-01', {
      ...rt.deps,
      avoidProfileIds: ['board-serial'],
    });
    expect(result).toEqual({ ok: true, profileId: 'board-serial', reused: false });
    expect(rt.attempts.map((a) => a.profileId)).toEqual(['board-adb', 'board-ssh', 'board-serial']);
  });

  it('**a running runtime on a connection that is not the avoided one → it is not connected again** (the rule of "already on it" still stands)', async () => {
    const rt = runtime({}, 'board-ssh');
    const result = await selectDevice(ATK, 'atk-01', {
      ...rt.deps,
      avoidProfileIds: ['board-serial'],
    });
    expect(result).toEqual({ ok: true, profileId: 'board-ssh', reused: true });
    expect(rt.attempts).toEqual([]);
  });
});
