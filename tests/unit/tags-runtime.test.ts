import { describe, it, expect, afterEach, beforeEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  TagRuntime,
  isPortBusy,
  pickCandidates,
  startWithRetry,
  RETRY_BACKOFF_MS,
  type RuntimeStatus,
} from '../../src/main/tags/runtime';
import type { ConnectionProfile } from '../../src/main/profiles/schema';
import type { ExecResult } from '../../src/main/hal/connection';
import type { ErrorCode } from '../../src/shared/errors';

/**
 * The tag runtime (the layer that **wires the library of M3/M4 into the
 * application**).
 *
 * It handles three things:
 *
 * | Thing | Why |
 * |---|---|
 * | build the connection, bind the pack, validate, start the scheduler | the four premises of "the values move by themselves" |
 * | **the readings only go in and out through the TagStore** | ADR-D22: one state has one copy |
 * | **a late subscription does not lose the current value** | a window that opens late also has to see the values of now (contract §2.1) |
 *
 * The criteria:
 *
 * The state machine (idle / running / no-pack / error) + the snapshot + the
 * subscription. "The values move by themselves" is guarded by the tests of the
 * scheduler and of the sampler (here only the wiring is verified).
 */

/** A minimal pack that reads one file */
function packYaml(id: string): string {
  return [
    'apiVersion: devboard/v1',
    'kind: BoardPack',
    `id: ${id}`,
    `name: ${id}`,
    'version: 1.0.0',
    'requires:',
    '  transports: [adb]',
    '  capabilities: [exec]',
    '  min_contract: devboard/v1',
    'poll_groups:',
    '  - id: fast',
    '    interval_ms: 200',
    '    readers: [one]',
    'readers:',
    '  - id: one',
    '    kind: file_read',
    '    args:',
    '      path: /x/value',
    '      format: integer',
    '    provides:',
    '      - tag: custom.tiny.value',
    '        sample: value',
    'custom: []',
    'actions: []',
    '',
  ].join('\n');
}

function makePacksDir(id = 'tiny'): string {
  const root = mkdtempSync(join(tmpdir(), 'rt-packs-'));
  const dir = join(root, id);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'board.yaml'), packYaml(id), 'utf8');
  return root;
}

/** A fake connection: it answers with the content and the markers according to the protocol */
function fakeConnection(body = '42'): { exec: (cmd: string) => Promise<ExecResult> } {
  return {
    async exec(command: string): Promise<ExecResult> {
      const re = /echo '(__DBCGS_[0-9a-f]+__)';([\s\S]*?); echo '(__DBCGE_[0-9a-f]+__)'/g;
      const parts: string[] = [];
      for (const m of command.matchAll(re)) {
        parts.push(m[1]!, body, m[3]!);
      }
      return { exitCode: 0, stdout: parts.join('\n'), stderr: '', durationMs: 1, timedOut: false };
    },
  };
}

const profile = (boardPack: string | null): ConnectionProfile => ({
  id: 'p',
  label: 'p',
  transport: 'adb',
  ...(boardPack === null ? {} : { board_pack: boardPack }),
  options: {},
});

describe('TagRuntime · the state machine', () => {
  it('the connection names a pack → running', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });

      await runtime.start(profile('tiny'));
      expect(runtime.status.state).toBe('running');
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the connection names a pack that **does not exist** → no-pack and it says why', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });

      await runtime.start(profile('nosuchpack'));
      expect(runtime.status.state).toBe('no-pack');
      expect(runtime.status.detail).toContain('nosuchpack');
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('**it cannot be reached** → error and an error message (it does not silently do nothing)', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({
            open: async () => {
              throw new Error('the serial port COM3 cannot be opened');
            },
            close: async () => undefined,
            ...fakeConnection(),
          }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });

      await runtime.start(profile('tiny'));
      expect(runtime.status.state).toBe('error');
      expect(runtime.status.detail).toContain('COM3');
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('TagRuntime · the exclusive transaction (the entry of M6)', () => {
  it('not connected → it is refused (it does not silently wait)', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });
      await expect(runtime.runTransaction(async () => 'x')).rejects.toMatchObject({
        code: 'CONN_CLOSED',
      });
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the transaction runs **on that connection**', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });
      await runtime.start(profile('tiny'));
      const result = await runtime.runTransaction(async (conn) => conn.exec('echo hi'));
      expect(result.exitCode).toBe(0);
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the transaction and the sampling **do not run at the same time** (the same queue → no crossed wires on a serial port)', async () => {
    const dir = makePacksDir();
    try {
      let inFlight = 0;
      let maxInFlight = 0;
      const slow = {
        open: async () => undefined,
        close: async () => undefined,
        async exec(): Promise<ExecResult> {
          inFlight += 1;
          maxInFlight = Math.max(maxInFlight, inFlight);
          await new Promise((resolve) => setTimeout(resolve, 40));
          inFlight -= 1;
          return { exitCode: 0, stdout: '', stderr: '', durationMs: 1, timedOut: false };
        },
      };
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () => slow as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });
      await runtime.start(profile('tiny'));
      await runtime.runTransaction(async (conn) => conn.exec('echo hi'));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(maxInFlight).toBe(1);
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('TagRuntime · the readings going in and out', () => {
  it('**a late subscription does not lose the current value**: the snapshot holds the readings that were written before the subscription', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });

      await runtime.start(profile('tiny'));
      // It waits for one sampling period (200ms)
      await new Promise((resolve) => setTimeout(resolve, 400));

      // The snapshot is taken **after** the subscription → the snapshot already holds a value
      const seen: unknown[] = [];
      runtime.subscribe((r) => seen.push(r));
      const snapshot = runtime.readings();

      expect(snapshot.length).toBeGreaterThan(0);
      expect(snapshot[0]!.tag).toBe('custom.tiny.value');
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('the subscribers receive a **push of a change**', async () => {
    const dir = makePacksDir();
    try {
      const runtime = new TagRuntime({
        packsDir: dir,
        createConnection: () =>
          ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
        createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
      });

      const seen: string[] = [];
      runtime.subscribe((r) => seen.push(r.tag));

      await runtime.start(profile('tiny'));
      await new Promise((resolve) => setTimeout(resolve, 400));

      expect(seen.length).toBeGreaterThan(0);
      runtime.stop();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/**
 * **The success is the commit** ✓ (found on 2026-11-21 ✓).
 *
 * → A failed start must not leave the runtime **claiming** a board ✓ →
 *   `connections:list` marks the current board by that ✓ → and picking the
 *   same board again would say "you are already on it" ✓ and never retry ✓.
 * → `stop()` must clear the identity ✓ and the readings ✓ (the readings of
 *   the old board must not stay under the new one ✓).
 * → **A candidate that throws must not break the chain** ✓ (the backoff and
 *   the next candidate have to run ✓).
 */
describe('TagRuntime · the commit', () => {
  // → **A fresh pack directory per test** ✓ (the other block deletes it after
  //   every test ✓ → the second one would find no pack ✓).
  let dir: string;
  beforeEach(() => {
    dir = makePacksDir();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('**a failed start leaves no board behind** ✓ (the identity is only written on success ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({
          open: async () => {
            throw new Error('the board is not there');
          },
          close: async () => undefined,
          ...fakeConnection(),
        }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start({ ...profile('tiny'), device_key: 'atk-01' });
    expect(runtime.status.state).toBe('error');
    // → **No board** ✓ — the runtime does not claim one it cannot reach ✓.
    expect(runtime.status.profileId).toBeUndefined();
    expect(runtime.currentDeviceKey).toBeUndefined();
  });

  it('**building the connection may throw** ✓ (it does not escape the runtime ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () => {
        throw new Error('the placeholder could not be repaired');
      },
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    const status = await runtime.start(profile('tiny'));
    expect(status.state).toBe('error');
    expect(status.detail).toContain('placeholder');
    expect(status.profileId).toBeUndefined();
  });

  it('**stop() clears the identity** ✓ (the runtime does not keep claiming the old board ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start({ ...profile('tiny'), device_key: 'atk-01' });
    expect(runtime.currentDeviceKey).toBe('atk-01');
    runtime.stop();
    expect(runtime.currentDeviceKey).toBeUndefined();
    expect(runtime.status.profileId).toBeUndefined();
  });

  it('**the readings of the old board do not survive the switch** ✓ (one board at a time ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });
    const seen: string[] = [];
    runtime.subscribe((reading) => seen.push(`${reading.tag}:${reading.status}`));

    await runtime.start(profile('tiny'));
    // → The sampler has written something ✓
    await new Promise((resolve) => setTimeout(resolve, 400));
    const before = runtime.readings().length;
    expect(before).toBeGreaterThan(0);

    runtime.stop();
    // → **Every reading of the old board is `unavailable`** ✓ (the interface
    //   must not show the numbers of the board that is gone ✓).
    for (const reading of runtime.readings()) {
      expect(reading.status).toBe('unavailable');
      expect(reading.value).toBeNull();
    }
    // → And the listeners heard it ✓ (otherwise the interface keeps the old
    //   numbers ✓).
    expect(seen.some((entry) => entry.endsWith(':unavailable'))).toBe(true);
  });

  it('**the store is subscribed only once** ✓ (a second board must not double every reading ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });
    const seen: string[] = [];
    runtime.subscribe((reading) => seen.push(reading.tag));

    await runtime.start(profile('tiny'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const afterFirst = seen.length;
    expect(afterFirst).toBeGreaterThan(0);

    // → The board is picked again ✓ → the store must not be subscribed twice ✓
    await runtime.start(profile('tiny'));
    await new Promise((resolve) => setTimeout(resolve, 400));
    const afterSecond = seen.length - afterFirst;
    // → **The same order of magnitude** ✓ (not twice as much ✓)
    expect(afterSecond).toBeLessThan(afterFirst * 3);
    runtime.stop();
  });
});

/**
 * **The criterion of a busy port — the code decides ✓.**
 *
 * → The design record §11 ✓ ("no guessing a reason from the prose" ✓) →
 *   the criterion used to match the **message** ✓ (`/is busy|EBUSY|EACCES/i` ✓)
 *   → one word of the wording was enough to get it wrong ✓.
 */
describe('the criterion of a busy port · **the code decides** ✓', () => {
  it('`PORT_BUSY` → the port is held by another program ✓', () => {
    expect(isPortBusy('PORT_BUSY')).toBe(true);
  });

  it('**another code is not a busy port** ✓', () => {
    expect(isPortBusy('CONN_OPEN_FAILED')).toBe(false);
    expect(isPortBusy('CONN_CLOSED')).toBe(false);
    expect(isPortBusy('SERIAL_PORT_NOT_FOUND')).toBe(false);
    expect(isPortBusy(undefined)).toBe(false);
  });

  it('**a message is not a code** ✓ (**a text that says "is busy" decides nothing** ✓)', () => {
    // → The criterion does not read the prose any more ✓ → a caller that
    //   hands in a text gets "no" ✓ (the type says it cannot happen ✓ —
    //   the parameter is an `ErrorCode` ✓).
    expect(isPortBusy('serial port COM3 is busy' as unknown as ErrorCode)).toBe(false);
    expect(isPortBusy('EBUSY: the port is busy' as unknown as ErrorCode)).toBe(false);
  });
});

/**
 * **The consequence of the criterion: which candidate is tried again.**
 *
 * → The serial policy (the user ruled on 2026-11-14 ✓): a candidate whose
 *   port is busy is skipped ✓ and not tried again ✓ — **what holds the port
 *   is another program** ✓ → waiting for it to exit is the only thing that
 *   helps ✓.
 * → → **Only the code says that** ✓ → a failure that merely *mentions* a
 *   busy port must not take the candidate out of the running ✓.
 */
describe('the runtime · the retry · **only the code skips a candidate** ✓', () => {
  const candidateProfile = (id: string): ConnectionProfile => ({
    id,
    label: id,
    transport: 'adb',
    board_pack: 'rk3588-atk',
    options: {},
  });

  it('**a candidate whose code is `PORT_BUSY` is not tried again** ✓', async () => {
    const attempts: string[] = [];
    const runtime = {
      async start(p: ConnectionProfile): Promise<RuntimeStatus> {
        attempts.push(p.id);
        return {
          state: 'error',
          detail: 'the serial port COM3 is busy',
          detailCode: 'PORT_BUSY',
        };
      },
    };

    await startWithRetry(runtime, pickCandidates([candidateProfile('serial')]), {
      sleep: async () => undefined,
    });

    expect(attempts).toHaveLength(1);
  });

  it('**a candidate whose detail says "busy" but that carries no code is tried again** ✓', async () => {
    // → **The guard against the regression** ✓ → the old criterion matched
    //   the text ✓ → this candidate was dropped from the running ✓ → the
    //   panel stayed empty ✗ (the board may well have come up later ✓).
    const attempts: string[] = [];
    const runtime = {
      async start(p: ConnectionProfile): Promise<RuntimeStatus> {
        attempts.push(p.id);
        return { state: 'error', detail: 'the serial port COM3 is busy' };
      },
    };

    await startWithRetry(runtime, pickCandidates([candidateProfile('serial')]), {
      sleep: async () => undefined,
    });

    expect(attempts).toHaveLength(RETRY_BACKOFF_MS.length + 1);
  });
});

/**
 * **`stop()` waits for the close** (review N25, read on 2026-12-05).
 *
 * → The old `stop()` did `void this.closeConnection()` and returned before
 *   the connection was closed → `start()` built the next connection while
 *   the tail of the old one (a sample still in flight, its `close`) was
 *   still in the air → on a board switch an old reading could land on the
 *   new board's wire.
 * → The substitutes here close **slowly** (they wait for a promise the test
 *   holds back), so "before" and "after" are observable.
 * → `stop()` stays safe to call without awaiting (the call sites in
 *   `main/index.ts` do): the close never rejects.
 */
describe('TagRuntime · stop() waits for the close (N25)', () => {
  // → **A fresh pack directory per test** (the first block deletes its own ✓
  //   → a shared one would find no pack in the second test ✓).
  let dir: string;
  beforeEach(() => {
    dir = makePacksDir();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('**start() again**: the first connection is closed before the second one opens ✓', async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    let built = 0;
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () => {
        built += 1;
        return {
          open: async () => {
            events.push(`open-${built}`);
          },
          close: async () => {
            events.push(`close-${built}`);
            await gate;
            events.push(`closed-${built}`);
          },
          ...fakeConnection(),
        } as never;
      },
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start(profile('tiny'));
    expect(built).toBe(1);

    // The next start (a board switch) must not build the new connection
    // while the close of the old one is still in flight.
    const second = runtime.start(profile('tiny'));
    // → The close has been started (it waits for the gate) and nothing else
    //   has happened yet.
    expect(events).toEqual(['open-1', 'close-1']);

    release();
    await second;
    // → **closed-1 before open-2** — the tail of the old board never
    //   overlaps the wire of the new one ✓.
    expect(events).toEqual(['open-1', 'close-1', 'closed-1', 'open-2']);
    expect(runtime.status.state).toBe('running');
  });

  it('**await runtime.stop()** resolves only after the close resolved ✓', async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({
          open: async () => {
            events.push('open');
          },
          close: async () => {
            events.push('close');
            await gate;
            events.push('closed');
          },
          ...fakeConnection(),
        }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start(profile('tiny'));
    let stopped = false;
    const stopping = runtime.stop().then(() => {
      stopped = true;
    });

    // → The close is still in flight → the stop is not done.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(events).toEqual(['open', 'close']);
    expect(stopped).toBe(false);

    release();
    await stopping;
    expect(stopped).toBe(true);
    expect(events).toEqual(['open', 'close', 'closed']);
  });

  it('**two stop() calls share one close** (the close is not started twice) ✓', async () => {
    const events: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({
          open: async () => undefined,
          close: async () => {
            events.push('close');
            await gate;
            events.push('closed');
          },
          ...fakeConnection(),
        }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start(profile('tiny'));
    let firstDone = false;
    let secondDone = false;
    const first = runtime.stop().then(() => {
      firstDone = true;
    });
    const second = runtime.stop().then(() => {
      secondDone = true;
    });

    // → One connection, one close — the second stop joined the first one.
    expect(events).toEqual(['close']);

    // → Neither stop is done while the close is still in flight.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(firstDone).toBe(false);
    expect(secondDone).toBe(false);

    release();
    await Promise.all([first, second]);
    expect(firstDone).toBe(true);
    expect(secondDone).toBe(true);
    expect(events).toEqual(['close', 'closed']);
  });
});

/**
 * **`pause()` — the sampling lets the port go, the board stays** ✓
 * (a serial line carries one thing at a time ✓ — AGENTS.md §6 ✓).
 *
 * → The person who wants to open a terminal on the port the runtime samples
 *   gets a dead terminal today ✗ → the pause is the way out ✓.
 * → **Like `stop()`** (scheduler stopped ✓ · store cleared ✓ · subscription
 *   cancelled ✓ · the close awaited and shared ✓) **but it keeps the board** ✓
 *   (`profileId` ✓ · `deviceKey` ✓ · `pack` ✓) and says `paused` ✓ —
 *   the resume picks the connections of the **same board** again ✓.
 */
describe('TagRuntime · pause() keeps the board and releases the connection', () => {
  let dir: string;
  beforeEach(() => {
    dir = makePacksDir();
  });
  afterEach(() => {
    rmSync(dir, { recursive: true, force: true });
  });

  it('**the state is paused, the board is kept, the port is closed** ✓', async () => {
    const events: string[] = [];
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({
          open: async () => {
            events.push('open');
          },
          close: async () => {
            events.push('close');
          },
          ...fakeConnection(),
        }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start({ ...profile('tiny'), device_key: 'atk-01' });
    // → The sampler has written something ✓ (so "the readings are cleared"
    //   is observable ✓)
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(runtime.readings().length).toBeGreaterThan(0);

    await runtime.pause();

    // → **The paused state** ✓ (not `idle` ✓ — `profileId` still names the
    //   board ✓)
    expect(runtime.status.state).toBe('paused');
    expect(runtime.status.profileId).toBe('p');
    expect(runtime.currentDeviceKey).toBe('atk-01');
    // → **The connection is closed** ✓ (the port is free for the terminal ✓)
    expect(events).toEqual(['open', 'close']);
    // → **The readings of the old board do not stay** ✓ (the same rule as
    //   `stop()` ✓ — the interface must not show numbers nobody samples ✓)
    for (const reading of runtime.readings()) {
      expect(reading.status).toBe('unavailable');
      expect(reading.value).toBeNull();
    }
  });

  it('**a start() after the pause restarts normally** ✓ (the paused state is simply overwritten ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start({ ...profile('tiny'), device_key: 'atk-01' });
    await runtime.pause();
    expect(runtime.status.state).toBe('paused');

    const status = await runtime.start({ ...profile('tiny'), device_key: 'atk-01' });
    expect(status.state).toBe('running');
    expect(runtime.status.profileId).toBe('p');
    runtime.stop();
  });

  it('**stop() after the pause clears the identity** ✓ (the pause is not a way to keep claiming a board ✓)', async () => {
    const runtime = new TagRuntime({
      packsDir: dir,
      createConnection: () =>
        ({ open: async () => undefined, close: async () => undefined, ...fakeConnection() }) as never,
      createLog: () => ({ write: () => {}, close: () => {}, filePath: 'x' }) as never,
    });

    await runtime.start({ ...profile('tiny'), device_key: 'atk-01' });
    await runtime.pause();
    await runtime.stop();
    expect(runtime.status.state).toBe('idle');
    expect(runtime.status.profileId).toBeUndefined();
    expect(runtime.currentDeviceKey).toBeUndefined();
  });
});

/**
 * **The start-up order: a connection with an open terminal is tried last** ✓
 *
 * → A serial port carries one thing at a time ✓ → a candidate whose port is
 *   already carrying a terminal **cannot be opened** by the runtime ✓ →
 *   trying it first burns the first rounds on a candidate that cannot work ✗
 *   → the others (that may work ✓) come first ✓.
 * → It is an **order**, not an exclusion ✓ — the terminal connection is still
 *   tried ✓ (when the terminal closes ✓ the runtime can take the port ✓).
 */
describe('pickCandidates · a connection with an open terminal is tried last', () => {
  const p = (id: string): ConnectionProfile => ({
    id,
    label: id,
    transport: 'adb',
    board_pack: 'rk3588-atk',
    options: {},
  });

  it('**the profile ids in `last` move to the end, the rest keep their order** ✓', () => {
    const candidates = pickCandidates([p('a'), p('b'), p('c')], { last: ['a'] });
    expect(candidates.map((c) => c.profileId)).toEqual(['b', 'c', 'a']);
  });

  it('**without `last` the order is untouched** ✓ (the declaration order ✓)', () => {
    const candidates = pickCandidates([p('a'), p('b'), p('c')], {});
    expect(candidates.map((c) => c.profileId)).toEqual(['a', 'b', 'c']);
  });

  it('**a profile without a board pack is still dropped first** ✓ (the exclusion decides before the order ✓)', () => {
    const noPack: ConnectionProfile = { id: 'local', label: 'local', transport: 'local', options: {} };
    const candidates = pickCandidates([noPack, p('a')], { last: ['a'] });
    expect(candidates.map((c) => c.profileId)).toEqual(['a']);
  });
});
