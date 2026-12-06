import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { runWizard, profileIdOf, type WizardDeps } from '../../src/main/wizard/run';
import { runWizardForHost } from '../../src/main/wizard/wiring';
import { listPacksIn } from '../../src/main/tags/binding';
import { ERROR_CODES } from '../../src/shared/errors';
import type { Connection, ExecResult } from '../../src/main/hal/connection';
import type { ConnectionProfile } from '../../src/main/profiles/schema';
import type { SessionLog } from '../../src/main/logging/session-log';

/**
 * **The wizard can be run again** — and it recognises the board it already
 * knows — added 2026-12-06.
 *
 * Why this had to be added (**measured on a real board**, 2026-12-05):
 *
 * → Wizard run 1 over the serial line instantiated a **new** pack
 *   `ATK-DLRK3588-Board` ✗ while the shipped pack `rk3588-atk` already
 *   matches that model ✗ → the same physical board appeared **twice** in the
 *   picker ✗, and the new entry was the worse one of the two ✗.
 * → Wizard run 2 for the same board over ADB **failed** ✗: a pack was
 *   already there → the install refused it ✗ → the throw escaped the wizard ✗
 *   → the interface said "**the board did not respond**" ✗ with four serial
 *   hints ✗ and a pop-up with the code `UNCLASSIFIED` ✗ — three lies for one
 *   disk state ✓.
 */

const REPO_ROOT = resolve(process.cwd());
const GENERIC_DIR = join(REPO_ROOT, 'profiles', 'boards', 'generic-linux');
/** The ids the application ships (they may never be produced again by the wizard ✓) */
const SHIPPED_PROFILE_IDS = ['board-adb', 'board-serial', 'board-ssh', 'local', 'ubuntu-ssh'];

/**
 * A fake connection — **modelled by the real behaviour** (AGENTS.md §3 ✓).
 *
 * → The model is one **no shipped pack matches** ✓ (`Mystery-Board X1` ✓) →
 *   the tests of this file exercise the **draft** path ✓ (the reuse of a
 *   pack ✓ · the profiles per transport ✓) without the recognition of A3
 *   getting in the way ✓.
 */
function fakeConnection(): Connection {
  const answer = (command: string): string | undefined => {
    if (command.includes('/proc/device-tree/model')) return 'Mystery-Board X1\n';
    if (command.includes('/proc/stat')) return 'cpu  100 0 100 800 0 0 0 0 0 0\n';
    if (command.includes('/proc/meminfo')) return 'MemTotal:  8107744 kB\n';
    if (command.includes('/proc/loadavg')) return '0.11 0.22 0.33 1/234 5678\n';
    if (command.includes('/etc/os-release')) return 'PRETTY_NAME="Buildroot 2024.02"\n';
    if (command.includes('/proc/version')) return 'Linux version 6.1.141\n';
    if (command.includes('/proc/uptime')) return '6373.95 50598.33\n';
    return undefined;
  };
  return {
    id: 'fake',
    transport: 'serial',
    lastError: undefined,
    async open(): Promise<void> {},
    async close(): Promise<void> {},
    async exec(command: string): Promise<ExecResult> {
      const out = answer(command);
      if (out !== undefined) return { exitCode: 0, stdout: out, stderr: '', durationMs: 2, timedOut: false };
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
}

/** The dependencies of one run — the listing functions are substituted ✓ (no real pack fits the model ✓) */
function deps(root: string, conn: Connection): WizardDeps {
  return {
    createConnection: () => conn,
    createLog: () => ({}) as unknown as SessionLog,
    genericPackDir: GENERIC_DIR,
    boardsRoot: join(root, 'boards'),
    profilesRoot: join(root, 'profiles'),
    packDirs: [join(REPO_ROOT, 'profiles', 'boards'), join(root, 'boards')],
    listPacks: () => [],
    listProfiles: () => [],
  };
}

const SERIAL_INPUT = { port: 'COM3', baudrate: 1500000, boardName: 'myboard' };

describe('running the wizard again · **the same board does not fail the second time** (N3)', () => {
  it('**a second run for the same board reuses the draft pack** (**never overwritten · never a failure** ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-rerun-'));
    try {
      const conn = fakeConnection();
        const first = await runWizard(SERIAL_INPUT, deps(root, conn));
        expect(first.ok, first.message).toBe(true);
        expect(first.packOrigin, 'the first run makes the draft').toBe('new');

      // The person edits the pack — **the wizard must not swallow that** ✓
      const provenancePath = join(root, 'boards', 'myboard', 'provenance.json');
      const provenance = JSON.parse(readFileSync(provenancePath, 'utf8')) as Record<string, unknown>;
      provenance['edited-by-the-person'] = true;
      writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`, 'utf8');

      // The same board again — **it must not fail, and it must not overwrite** ✓
      const second = await runWizard(SERIAL_INPUT, deps(root, conn));
      expect(second.ok, `the second run failed: ${second.message}`).toBe(true);
      const after = JSON.parse(readFileSync(provenancePath, 'utf8')) as Record<string, unknown>;
      expect(after['edited-by-the-person'], 'the pack of the person stays as it is').toBe(true);
      expect(second.installedDir).toBe(first.installedDir);
      // → The outcome says **where the pack came from** ✓ (the page shows it ✓
      //   — "it was reused", not "it landed just now" ✗).
      expect(second.packOrigin).toBe('reused');
      // The profile is still written against the existing pack ✓
      expect(existsSync(join(root, 'profiles', 'board-myboard-serial.json'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the same board over another transport gets its own profile — under the same device_key** ✓', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-rerun-'));
    try {
      const conn = fakeConnection();
      expect((await runWizard(SERIAL_INPUT, deps(root, conn))).ok).toBe(true);
      expect(
        (await runWizard({ ...SERIAL_INPUT, transport: 'adb', port: '', baudrate: 0 }, deps(root, conn)))
          .ok,
        'the ADB run for a board the wizard already knows must not fail',
      ).toBe(true);
      // **Two profiles** ✓ — one per transport ✓ (the ADB run of 2026-12-05
      // wrote over the serial profile ✗ → the serial line was gone ✗)
      const serial = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-myboard-serial.json'), 'utf8'),
      ) as Record<string, unknown>;
      const adb = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-myboard-adb.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(serial['device_key']).toBe('myboard');
      expect(adb['device_key'], 'one board — the same device_key over every transport ✓').toBe('myboard');
      expect(serial['transport']).toBe('serial');
      expect(adb['transport']).toBe('adb');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the same board and transport run again updates that profile in place** (**idempotent** ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-rerun-'));
    try {
      const conn = fakeConnection();
      expect((await runWizard(SERIAL_INPUT, deps(root, conn))).ok).toBe(true);
      expect(
        (await runWizard({ ...SERIAL_INPUT, baudrate: 115200 }, deps(root, conn))).ok,
      ).toBe(true);
      const profile = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-myboard-serial.json'), 'utf8'),
      ) as Record<string, unknown>;
      const options = profile['options'] as Record<string, unknown>;
      // **The same id, the new values** ✓ — the run updated it, it did not
      // pile up a second copy ✓
      expect(profile['id']).toBe('board-myboard-serial');
      expect(options['baudrate']).toBe(115200);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the profile ids never collide with the shipped ones** ✓', () => {
    for (const key of ['adb', 'serial', 'ssh', 'local', 'ubuntu-ssh', 'myboard']) {
      for (const transport of ['serial', 'adb'] as const) {
        const id = profileIdOf(key, transport);
        expect(SHIPPED_PROFILE_IDS, `${id} must not be a shipped id`).not.toContain(id);
        expect(id, 'the transport is always named (stable across re-runs ✓)').toContain(`-${transport}`);
      }
    }
    expect(profileIdOf('ATK-DLRK3588', 'serial')).toBe('board-ATK-DLRK3588-serial');
  });

  it('**a failure of a step on disk carries a real code — it is not "the board said nothing"** ✓ (N3d)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-disk-'));
    try {
      // The profiles directory **is a file** → every write to it fails ✓
      writeFileSync(join(root, 'profiles'), 'not a directory', 'utf8');
      const r = await runWizard(SERIAL_INPUT, deps(root, fakeConnection()));
      // → **The wizard returns its outcome** ✓ — the throw of the disk step
      //   used to escape ✗ → the interface said "the board did not respond" ✗.
      expect(r.ok).toBe(false);
      expect(r.firstTruth.kind, 'a write failure is not a reply problem').toBe('disk-failed');
      expect(r.code, 'a real code of the closed table — never UNCLASSIFIED').toBeDefined();
      expect(ERROR_CODES as readonly string[]).toContain(r.code);
      expect(r.code).not.toBe('UNCLASSIFIED');
      expect(r.message).not.toContain('said nothing');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the wiring gives the disk failure its own kind** ✓ (**the panel may not show the serial hints** ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-disk-'));
    try {
      writeFileSync(join(root, 'profiles'), 'not a directory', 'utf8');
      const r = await runWizardForHost(
        { port: 'COM3', baudrate: 1500000, boardName: 'myboard' },
        {
          appRoot: REPO_ROOT,
          userProfilesDir: join(root, 'profiles'),
          userBoardsDir: join(root, 'boards'),
          userDataDir: root,
          createConnection: () => fakeConnection(),
          createLog: () => ({}) as unknown as SessionLog,
        },
      );
      expect(r.ok).toBe(false);
      expect(r.kind, 'the wiring maps the disk failure to its own kind — not "no-reply" ✗').toBe(
        'disk-failed',
      );
      expect(r.code).toBeDefined();
      expect(r.code).not.toBe('UNCLASSIFIED');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the wiring carries where the pack came from** ✓ (the page says what happened ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-origin-'));
    try {
      const opts = {
        appRoot: REPO_ROOT,
        userProfilesDir: join(root, 'profiles'),
        userBoardsDir: join(root, 'boards'),
        userDataDir: root,
        createConnection: () => fakeConnection(),
        createLog: () => ({}) as unknown as SessionLog,
      };
      const first = await runWizardForHost(
        { port: 'COM3', baudrate: 1500000, boardName: 'myboard' },
        opts,
      );
      expect(first.ok, first.message).toBe(true);
      expect(first.packOrigin, 'the first run makes the draft').toBe('new');
      const second = await runWizardForHost(
        { port: 'COM3', baudrate: 1500000, boardName: 'myboard' },
        opts,
      );
      expect(second.ok, second.message).toBe(true);
      expect(second.packOrigin, 'the second run reuses it').toBe('reused');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

/**
 * **The wizard recognises the board it already knows** (N2) — the shipped
 * packs carry a `match` ✓ (`profiles/boards/rk3588-atk` ✓:
 * `substring ATK-DLRK3588` ✓) → the wizard reads the same model the runtime
 * reads ✓ → **one** match = the board is known ✓ → **no draft pack** ✓ and
 * the profile binds to the known pack ✓, under the `device_key` the existing
 * profiles of that pack already use ✓ (`ATK-DLRK3588` ✓).
 *
 * → The lists are **injected** ✓ (`WizardDeps.listPacks` ✓
 *   `WizardDeps.listProfiles` ✓) → the tests substitute them ✓ — and the two
 *   tests that use the **real** shipped pack prove the acceptance case ✓
 *   ("for the shipped board the wizard creates no pack" ✓).
 */
describe('a board the application already knows · **one match binds, it does not draft** (N2)', () => {
  /** The dependencies over the **real** shipped packs and profiles ✓ */
  function realDeps(root: string, conn: Connection): WizardDeps {
    return {
      ...deps(root, conn),
      packDirs: [join(REPO_ROOT, 'profiles', 'boards'), join(root, 'boards')],
      listPacks: (dirs) => listPacksIn(dirs),
      listProfiles: () => shippedProfiles(),
    };
  }

  /** The shipped profiles, read the way the application reads them ✓ */
  function shippedProfiles(): ConnectionProfile[] {
    const dir = join(REPO_ROOT, 'profiles', 'targets');
    return SHIPPED_PROFILE_IDS.map((id) =>
      JSON.parse(readFileSync(join(dir, `${id}.json`), 'utf8')) as ConnectionProfile,
    );
  }

  it('**the shipped board gets no draft pack — the profile binds to the shipped one, under its device_key** ✓', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-known-'));
    try {
      const conn = fakeConnection();
      // The fake answers `ATK-DLRK3588 Board` here — **exactly what the real
      // board answered** in the measured run of 2026-12-05 ✓.
      const known = {
        ...conn,
        async exec(command: string): Promise<ExecResult> {
          if (command.includes('/proc/device-tree/model')) {
            return { exitCode: 0, stdout: 'ATK-DLRK3588 Board\n', stderr: '', durationMs: 2, timedOut: false };
          }
          return conn.exec(command);
        },
      } as unknown as Connection;
      const r = await runWizard({ port: 'COM3', baudrate: 1500000 }, realDeps(root, known));
      expect(r.ok, r.message).toBe(true);
      // **No new pack** ✓ — the same physical board must not appear twice ✗
      expect(r.installedDir, 'the pack is the shipped one').toContain('rk3588-atk');
      expect(existsSync(join(root, 'boards', 'ATK-DLRK3588-Board')), 'no draft pack is instantiated').toBe(false);
      expect(r.boardId, 'the device_key the shipped profiles already use').toBe('ATK-DLRK3588');
      // → The outcome says **nothing new was made** ✓ (the page shows it ✓).
      expect(r.packOrigin).toBe('matched');
      // The profile: bound to the shipped pack, under the shipped key ✓
      const profile = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-ATK-DLRK3588-serial.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(profile['board_pack']).toBe('rk3588-atk');
      expect(profile['device_key']).toBe('ATK-DLRK3588');
      // The panel still reports what was probed ✓
      expect(r.reports?.length ?? 0).toBeGreaterThan(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**zero matches → the draft from the generic recipe (as before)** ✓', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-known-'));
    try {
      const r = await runWizard({ port: 'COM3', baudrate: 1500000 }, realDeps(root, fakeConnection()));
      expect(r.ok, r.message).toBe(true);
      expect(r.installedDir).toContain('Mystery-Board-X1');
      expect(existsSync(join(root, 'boards', 'Mystery-Board-X1', 'board.yaml'))).toBe(true);
      const profile = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-Mystery-Board-X1-serial.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(profile['board_pack'], 'the draft binds to the draft pack').toBe('Mystery-Board-X1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**several matches → the draft wins (never a guess)** ✓', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-known-'));
    try {
      // Two packs claim the model (`Mystery` ✓ — both fit `Mystery-Board X1` ✓)
      // → **never guess** ✓ (the same rule as the runtime binding ✓
      //   `resolvePack` ✓) → the draft of the generic recipe ✓
      const pack = (id: string) => ({ id, match: { mode: 'substring', models: ['Mystery'] } });
      const two = [pack('mystery-a'), pack('mystery-b')] as never[];
      const d = { ...realDeps(root, fakeConnection()), listPacks: () => two };
      const r = await runWizard({ port: 'COM3', baudrate: 1500000 }, d);
      expect(r.ok, r.message).toBe(true);
      expect(r.installedDir).not.toContain('mystery-a');
      expect(r.installedDir).not.toContain('mystery-b');
      expect(existsSync(join(root, 'boards', 'Mystery-Board-X1', 'board.yaml'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**a name the person typed always makes a draft** ✓ (**the person decided** ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-known-'));
    try {
      const r = await runWizard(
        { port: 'COM3', baudrate: 1500000, boardName: 'bench-01' },
        realDeps(root, fakeConnection()),
      );
      expect(r.ok, r.message).toBe(true);
      expect(existsSync(join(root, 'boards', 'bench-01', 'board.yaml'))).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**a draft pack made earlier is reused on the next run** ✓ (**A2 and A3 compose** ✓)', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-known-'));
    try {
      const conn = fakeConnection();
      expect((await runWizard({ port: 'COM3', baudrate: 1500000 }, realDeps(root, conn))).ok).toBe(true);
      // The draft pack exists now — but it carries **no `match`** ✓ (the
      // instantiation writes none ✓) → the next run matches nothing again ✓
      // → the draft path again ✓ → **the pack is reused** ✓
      expect(
        (await runWizard({ port: 'COM3', baudrate: 1500000 }, realDeps(root, conn))).ok,
        'the second run must not fail on the pack it made itself',
      ).toBe(true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('**the device_key falls back to the model-derived id when no profile names one** ✓', async () => {
    const root = mkdtempSync(join(tmpdir(), 'wiz-known-'));
    try {
      // A pack matches (`mystery-match` ✓) — but **no profile of the machine
      // names that pack** ✓ (the list is empty ✓) → there is no key to adopt
      // → **the model-derived id is the device_key** ✓.
      const one = [{ id: 'mystery-match', match: { mode: 'substring', models: ['Mystery'] } }] as never[];
      const d = { ...realDeps(root, fakeConnection()), listPacks: () => one, listProfiles: () => [] as ConnectionProfile[] };
      const r = await runWizard({ port: 'COM3', baudrate: 1500000 }, d);
      expect(r.ok, r.message).toBe(true);
      expect(r.boardId).toBe('Mystery-Board-X1');
      const profile = JSON.parse(
        readFileSync(join(root, 'profiles', 'board-Mystery-Board-X1-serial.json'), 'utf8'),
      ) as Record<string, unknown>;
      expect(profile['board_pack'], 'the profile still binds to the matched pack').toBe('mystery-match');
      expect(profile['device_key']).toBe('Mystery-Board-X1');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
