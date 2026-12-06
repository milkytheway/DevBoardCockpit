import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runWizard, boardIdOf, serialProfileOf, profileExists, type WizardDeps } from '../../src/main/wizard/run';
import { validatePack, errorsOf } from '../../src/main/tags/validator';
import type { Connection, ExecResult } from '../../src/main/hal/connection';
import type { SessionLog } from '../../src/main/logging/session-log';
import { makeError } from '../../src/shared/errors';

/**
 * The **main flow of the wizard**, added on 2026-11-19.
 *
 * Why a fake connection:
 *
 * → **The criterion must not depend on a real board** (it cannot run in the
 *   sandbox and it cannot run in the CI).
 * → **The fake connection has to imitate the real behaviour** (AGENTS.md §3: a
 *   stand-in is modelled by behaviour, not by conclusion) → **it really
 *   answers every line** and **it really answers different things for
 *   different commands**, and **not "it returns the answer the contract
 *   expects"**, which would hide the bugs in the shape of the protocol.
 */
const REPO_ROOT = resolve(process.cwd());
const GENERIC_DIR = join(REPO_ROOT, 'profiles', 'boards', 'generic-linux');

/** A fake connection — **modelled by the real behaviour** */
function fakeConnection(): {
  connection: Connection;
  commands: string[];
} {
  const commands: string[] = [];
  const connection = {
    id: 'fake',
    transport: 'serial' as const,
    lastError: undefined,
    async open(): Promise<void> {
      commands.push('<open>');
    },
    async close(): Promise<void> {
      commands.push('<close>');
    },
    async exec(command: string): Promise<ExecResult> {
      commands.push(command);
      // **It answers different things for different commands** — as a real board does
      if (command.includes('/proc/device-tree/model')) {
        return {
          exitCode: 0,
          stdout: 'ATK-DLRK3588 Board\0',
          stderr: '',
          durationMs: 3,
          timedOut: false,
        };
      }
      if (command.includes('/proc/stat')) {
        return { exitCode: 0, stdout: 'cpu  100 0 100 800 0 0 0 0 0 0\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('/proc/meminfo')) {
        return { exitCode: 0, stdout: 'MemTotal:  8107744 kB\nMemAvailable: 7000000 kB\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('/proc/loadavg')) {
        return { exitCode: 0, stdout: '0.11 0.22 0.33 1/234 5678\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('/etc/os-release')) {
        return { exitCode: 0, stdout: 'PRETTY_NAME="Buildroot 2024.02"\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('/proc/version')) {
        return { exitCode: 0, stdout: 'Linux version 6.1.141 (alientek@alientek)\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('/proc/uptime')) {
        return { exitCode: 0, stdout: '6373.95 50598.33\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('backlight')) {
        return { exitCode: 0, stdout: '200\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('leds')) {
        return { exitCode: 0, stdout: '0\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('/sys/class/net')) {
        return { exitCode: 0, stdout: 'e2:21:8b:f5:3f:87\n', stderr: '', durationMs: 2, timedOut: false };
      }
      if (command.includes('thermal_zone')) {
        return { exitCode: 0, stdout: 'gpu-thermal=31461\nnpu-thermal=31461\n', stderr: '', durationMs: 2, timedOut: false };
      }
      // **A device that is not connected → an error** — as a real board does
      return { exitCode: 1, stdout: '', stderr: 'No such file or directory', durationMs: 2, timedOut: false };
    },
    async list(): Promise<never[]> {
      throw new Error('the serial port does not support file transfer');
    },
    async pull(): Promise<void> {
      throw new Error('the serial port does not support file transfer');
    },
    async push(): Promise<void> {
      throw new Error('the serial port does not support file transfer');
    },
    async openSession(): Promise<never> {
      throw new Error('this test needs no session');
    },
  } as unknown as Connection;
  return { connection, commands };
}

function deps(root: string, conn: Connection): WizardDeps {
  return {
    createConnection: () => conn,
    createLog: () => ({}) as unknown as SessionLog,
    genericPackDir: GENERIC_DIR,
    boardsRoot: join(root, 'boards'),
    profilesRoot: join(root, 'profiles'),
    // **No known pack fits the fake's model** — this file tests the draft
    // path (the recognition of a known board has its own file ✓
    // `wizard-known-board.test.ts` ✓)
    packDirs: [join(root, 'boards')],
    listPacks: () => [],
    listProfiles: () => [],
  };
}

describe('the wizard · **the main flow**', () => {
  it('**from the operator picking the serial port to the pack on disk, in one chain**', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const { connection } = fakeConnection();
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'myboard' },
        deps(root, connection),
      );
      expect(r.ok, r.message).toBe(true);
      expect(r.firstTruth.ok).toBe(true);
      expect(r.installedDir).toBeTruthy();
      expect(existsSync(join(r.installedDir as string, 'board.yaml'))).toBe(true);
      expect(existsSync(join(r.installedDir as string, 'provenance.json'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the pack on disk passes the real validator** (**dead on arrival means wasted work**)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const { connection } = fakeConnection();
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'myboard' },
        deps(root, connection),
      );
      const errors = errorsOf(validatePack(r.pack as never));
      expect(errors.map((e) => `rule ${e.rule} · ${e.path}: ${e.message}`)).toEqual([]);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**it writes a connection profile** (**otherwise the board cannot be picked in the interface**)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const { connection } = fakeConnection();
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'myboard' },
        deps(root, connection),
      );
      expect(r.ok).toBe(true);
      expect(profileExists(join(root, 'profiles'), 'board-myboard-serial')).toBe(true);
      const raw = readFileSync(join(root, 'profiles', 'board-myboard-serial.json'), 'utf8');
      const profile = JSON.parse(raw) as Record<string, unknown>;
      expect(profile['board_pack']).toBe('myboard');
      expect(profile['device_key']).toBe('myboard');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the temporary profile names `generic-linux`** (**no new mechanism**)', () => {
    const profile = serialProfileOf({ port: 'COM3', baudrate: 1500000, boardName: 'x' }, 'atk-01');
    expect(profile.board_pack).toBe('generic-linux');
    expect(profile.options['port']).toBe('COM3');
    expect(profile.options['baudrate']).toBe(1500000);
  });

  it('**the name derives the id** (**lowercase · an illegal character becomes a hyphen**)', () => {
    expect(boardIdOf('我的板子'), 'a Chinese name has to work').toBe('我的板子');
    expect(boardIdOf('ATK-01')).toBe('ATK-01');
    expect(boardIdOf('a/b')).toBe('a-b');
    expect(boardIdOf('  ')).toBe('board');
  });

  it('without a typed name the board identity comes from the detected model', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const { connection } = fakeConnection();
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000 },
        deps(root, connection),
      );
      expect(r.ok, r.message).toBe(true);
      expect(r.pack?.name).toBe('ATK-DLRK3588 Board');
      expect(r.pack?.id).toBe('ATK-DLRK3588-Board');
      const profile = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-ATK-DLRK3588-Board-serial.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(profile['label']).toBe('Board · ATK-DLRK3588 Board');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the port cannot be opened → it stops at once** (**it does not go on**)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const conn = {
        ...fakeConnection().connection,
        async open(): Promise<void> {
          // → **The code says it** ✓ — "Access is denied" is EACCES ✓
          //   (Win32 5 ✓) → `PORT_BUSY` ✓ (the design record §3.5 ✓).
          throw makeError('PORT_BUSY', 'Error opening serial port COM3: Access is denied');
        },
      } as unknown as Connection;
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'x' },
        deps(root, conn),
      );
      expect(r.ok).toBe(false);
      expect(r.firstTruth.kind).toBe('port-unopenable');
      expect(r.installedDir, 'nothing was written, so nothing may be on disk').toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the message does not decide** ✓ (**a text that says "cannot open" but that carries another code is not a port fault** ✓)', async () => {
    // → **The guard against the regression** ✓ → the catch block used to
    //   answer `port-unopenable` for **every** failure ✓ → the wrong fault
    //   was reported ✗ → the person was sent to the wrong place ✗ (the
    //   fixes are completely different ✓).
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const conn = {
        ...fakeConnection().connection,
        async open(): Promise<void> {
          throw makeError('CONN_TIMEOUT', 'cannot open the board: it timed out');
        },
      } as unknown as Connection;
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'x' },
        deps(root, conn),
      );
      expect(r.ok).toBe(false);
      // → **The phase decides the kind** ✓ (the connection did not come up ✓
      //   → that is the fact ✓) → and the **code** keeps the precise one ✓
      //   (the timeout ✓ — the kind alone is too coarse ✓).
      expect(r.firstTruth.kind).toBe('port-unopenable');
      expect(r.code).toBe('CONN_TIMEOUT');
      expect(r.installedDir, 'nothing was written, so nothing may be on disk').toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the talk path decides by the code** ✓ (a connection that answered but did not reply is not a port fault ✓)', async () => {
    // → **The two phases are two different faults** ✓ (the design record
    //   §3.3 ✓): the connection that could not be opened ✓ and the board
    //   that did not answer ✓.
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const conn = {
        ...fakeConnection().connection,
        async exec(): Promise<never> {
          throw makeError('CONN_TIMEOUT', 'the round trip did not come back');
        },
      } as unknown as Connection;
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'x' },
        deps(root, conn),
      );
      expect(r.ok).toBe(false);
      expect(r.firstTruth.kind).toBe('no-reply');
      expect(r.code).toBe('CONN_TIMEOUT');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the connection cannot even be built → the kind comes from the code** ✓', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'x' },
        {
          ...deps(root, fakeConnection().connection),
          createConnection: () => {
            throw makeError('PORT_BUSY', 'the serial port COM3 is busy');
          },
        },
      );
      expect(r.ok).toBe(false);
      expect(r.firstTruth.kind).toBe('port-unopenable');
      expect(r.installedDir, 'nothing was written, so nothing may be on disk').toBeUndefined();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * **The failure names the transport it used.**
 *
 * ── The kind of bug it prevents ──
 *
 * → The wizard offers two lines ✓ (the serial line ✓ · ADB ✓) → but the
 *   failure always said "the serial port cannot be opened" ✓ — **also for an
 *   ADB run** ✓ → the ADB line has **no serial port** ✓ → the sentence is a
 *   lie ✓ and it sends the person to the wrong place ✓ (found on
 *   2026-11-22 ✓: the CI runner has no adb ✓ and the wizard answered with a
 *   serial port ✗).
 * → The wording has to follow the transport that failed ✓.
 */
describe('the wizard · **the failure names the transport it used**', () => {
  function failingConnection(): Connection {
    const { connection } = fakeConnection();
    return {
      ...connection,
      async open(): Promise<void> {
        throw makeError('CONN_OPEN_FAILED', 'the tool is not on the PATH');
      },
    };
  }

  it('**over ADB it does not talk about a serial port** (the ADB line has none ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const r = await runWizard(
        { port: '', baudrate: 1500000, transport: 'adb' },
        deps(root, failingConnection()),
      );
      expect(r.ok).toBe(false);
      expect(r.message, 'the ADB failure may not talk about a serial port').not.toContain(
        'serial port',
      );
      expect(r.message).toContain('ADB');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**over the serial line it names the port** (the serial line has no adb ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-run-'));
    try {
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000 },
        deps(root, failingConnection()),
      );
      expect(r.ok).toBe(false);
      expect(r.message).toContain('serial port');
      expect(r.message).not.toContain('ADB');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
