import { join } from 'node:path';
import type { ConnectionProfile } from '../profiles/schema';
import { loadProfiles } from '../profiles/loader';
import { createConnection } from '../hal/registry';
import type { Connection } from '../hal/connection';
import { loadSettings, resolveAdbPath } from '../util/settings';
import type { WizardRunResult } from '../../shared/ipc-contract';
import { SessionLog } from '../logging/session-log';
import { listPacksIn } from '../tags/binding';
import { runWizard, type WizardDeps, type WizardResult } from './run';

/**
 * The wiring of the wizard on the main side — added 2026-11-19.
 *
 * ── Why it is a file of its own (and not stuffed into `index.ts`) ──
 *
 * → `index.ts` already is a thousand-line wiring board → stuffing the
 *   details of the wizard in there means it keeps growing
 * → This part has dependencies of its own (the session log · the
 *   connection factory · the two directories) → they are collected
 *   here → `index.ts` calls one function ✓.
 *
 * ── ⚠️ It writes into the directories of the user ──
 *
 * → It writes the connection profile ✓ (the user data directory ✓ ·
 *   `userProfilesDir()` ✓)
 * → It writes the board pack ✓ (the user data directory ✓ ·
 *   `userBoardsDir()` ✓)
 * → So it is host-only ✓ — a card and an agent cannot get at it ✓
 *   (the IPC contract ✓).
 */

/** The dependencies of the wiring (injectable ✓ — easy to test ✓) */
export interface WizardWiringOptions {
  /** The root of the application (the built-in packs are here ✓) */
  appRoot: string;
  /** The directory of the connection profiles of the user ✓ */
  userProfilesDir: string;
  /** The directory of the board packs of the user ✓ */
  userBoardsDir: string;
  /** The user data directory (the session logs are here ✓) */
  userDataDir: string;
  /**
   * The directory of the **bundled** platform-tools ✓
   *
   * → In the product it is `resources/platform-tools` ✓ → the packaged
   *   application injects it ✓ (the working directory of a packaged
   *   application is wherever the user started it from ✗).
   */
  bundledAdbDir?: string;
  /**
   * Build the connection ✓ (the real one by default ✓)
   *
   * → It **may return a promise** ✓ → the resolution of the adb **starts a
   *   process** ✓ → it cannot be synchronous ✓.
   */
  createConnection?: (
    profile: ConnectionProfile,
    log: SessionLog,
  ) => Connection | Promise<Connection>;
  /** Build the session log ✓ */
  createLog?: (label: string, transport: string) => SessionLog;
}

/** The dependencies of one wizard run ✓ */
export function wizardDeps(opts: WizardWiringOptions): WizardDeps {
  const settings = loadSettings(join(opts.appRoot, 'profiles', 'settings.json'));
  return {
    createConnection:
      opts.createConnection ??
      (async (profile, log) => {
        // → **The adb path is resolved lazily** ✓ → **only for an adb
        //   connection** ✓ → a **serial** wizard does not pay for the probe
        //   ✗ (the probe starts a process ✗ → it would delay the wizard for
        //   nothing ✗).
        if (profile.transport !== 'adb') {
          return createConnection(profile, log);
        }
        const resolution = await resolveAdbPath(settings, {
          ...(opts.bundledAdbDir === undefined ? {} : { bundledDir: opts.bundledAdbDir }),
        });
        return createConnection(profile, log, { adbPath: resolution.path });
      }),
    createLog:
      opts.createLog ??
      ((label, transport) =>
        new SessionLog({
          label,
          transport,
          dataDir: opts.userDataDir,
        })),
    genericPackDir: join(opts.appRoot, 'profiles', 'boards', 'generic-linux'),
    boardsRoot: opts.userBoardsDir,
    profilesRoot: opts.userProfilesDir,
    // → **The known packs** ✓ — the built-in directory first ✓ · the user's
    //   last ✓ (on the same id the user's wins ✓ — the same order the runtime
    //   reads them in ✓ · `listPacksIn` ✓) → the wizard recognises a board
    //   the application already knows ✓.
    packDirs: [join(opts.appRoot, 'profiles', 'boards'), opts.userBoardsDir],
    listPacks: listPacksIn,
    // → **The known profiles** ✓ — the merged view ✓ (the built-in identity ✓
    //   · the values of this machine ✓) → the `device_key` the shipped
    //   profiles already use is adopted ✓ (`board-adb` → `ATK-DLRK3588` ✓).
    listProfiles: () =>
      loadProfiles({
        builtinDir: join(opts.appRoot, 'profiles', 'targets'),
        userDir: opts.userProfilesDir,
      }),
  };
}

/**
 * Run the wizard once ✓ — it returns what the interface shows ✓.
 *
 * → Every kind is a different fault ✓ (see `WizardRunResult` ✓ — the shared
 *   shape ✓: the host answers it ✓, the page draws it ✓).
 */
export async function runWizardForHost(
  input: { port: string; baudrate: number; boardName?: string; transport?: 'serial' | 'adb' },
  opts: WizardWiringOptions,
): Promise<WizardRunResult> {
  let result: WizardResult;
  try {
    result = await runWizard(input, wizardDeps(opts));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      kind: 'no-reply',
      message: `**the wizard did not finish** ✓ —— ${message}`,
      hints: [],
      greenCount: 0,
      redCount: 0,
    };
  }

  const greenCount = result.reports?.filter((r) => r.ok).length ?? 0;
  const redCount = result.reports?.filter((r) => !r.ok).length ?? 0;

  return {
    ok: result.ok,
    kind: result.ok
      ? 'ok'
      : result.firstTruth.kind === 'port-unopenable'
        ? // → **The transport decides the wording** ✓ — the ADB line has no
          //   serial port ✓ → "the serial port cannot be opened" for an ADB
          //   failure is a lie ✓ (found on 2026-11-22 ✓).
          (input.transport ?? 'serial') === 'adb'
          ? 'connection-failed'
          : 'port-unopenable'
        : result.firstTruth.kind === 'disk-failed'
          ? // → **A failure of a step on disk is its own kind** ✓ — the board
            //   answered ✓ → "the board said nothing" would send the person to
            //   the baud rate ✗ (measured on 2026-12-05 ✓).
            'disk-failed'
          : 'no-reply',
    message: result.message,
    // The hint of the transport goes first ✓ (it is the most accurate one ✓ — the serial line knows "the reply was swallowed" ✓)
    hints: result.hint !== undefined ? [result.hint] : [],
    greenCount,
    redCount,
    // → **The code of the failure** ✓ (the precise one ✓) → the log and the
    //   pop-up get it ✓.
    ...(result.code === undefined ? {} : { code: result.code }),
    ...(result.installedDir !== undefined ? { installedDir: result.installedDir } : {}),
    // → **The board id the run decided on** ✓ (the `device_key` ✓ — it is
    //   carried explicitly ✓) → the path of the pack is only the fallback ✓
    //   (for a known board the pack is the shipped one ✓ and the path names
    //   the pack ✗, not the board ✗).
    ...(result.boardId !== undefined
      ? { boardId: result.boardId }
      : result.installedDir !== undefined
        ? { boardId: result.installedDir.split(/[\\/]/).pop() }
        : {}),
    // → **Where the pack came from** ✓ (matched ✓ · reused ✓ · new ✓) — the
    //   page says what happened ✓.
    ...(result.packOrigin === undefined ? {} : { packOrigin: result.packOrigin }),
  };
}
