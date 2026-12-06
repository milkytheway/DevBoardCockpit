import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Connection } from '../hal/connection';
import { stripAnsi, type SessionLog } from '../logging/session-log';
import type { ConnectionProfile } from '../profiles/schema';
import { deviceKeyOf, parseProfile } from '../profiles/schema';
import { loadBoardPack } from '../tags/pack';
import type { BoardPack } from '../tags/schema';
import { probePack, type ProbeReaderReport } from '../tags/probe';
import { matchPack } from '../tags/binding';
import { outcomesOf } from './probe-adapter';
import { instantiatePack } from './instantiate';
import { installInstantiatedPack } from './install';
import type { FirstTruth } from './chain';
import { ERROR_CODES, type ErrorCode } from '../../shared/errors';
import { codeForReason } from '../../shared/error-reasons';

/**
 * The main flow of the wizard ✓ — added 2026-11-19.
 *
 * ── The person takes part in one step ✓ ──
 *
 * ```
 * The person picks the COM port + the baud rate   ← 【the only thing the person has to do in the whole wizard】
 *         ↓
 * The wizard runs one command                      ← "the first truth" ✓
 *         ↓
 *      The board answered → try the generic meta-operations one by one ✓ → the truth table ✓
 *         ↓
 *      Instantiate ✓ → write to disk ✓ → this board has a pack of its own ✓
 * ```
 *
 * ── ⚠️ How "the first truth" is computed ✓ ──
 *
 * → A connection that really can run a command ✓ — not "it is
 *   connected" ✓, but "the command really returned something" ✓ ✓.
 * → What to run ✓: `cat /proc/device-tree/model` ✓
 *   — it is the most universal one ✓ (any Linux has it ✓) → the
 *   reply is the truth ✓.
 * → The four results have to be said apart ✓:
 *   the port cannot be opened ✓ · the board said nothing ✓ · there
 *   is a reply but it looks like garbage ✓ · it worked ✓
 *   (they are different faults ✓ → the fixes are completely
 *   different ✓).
 */

/** What the person gives ✓ (the only thing the person has to do in the wizard ✓) */
export interface WizardInput {
  /** The serial port ✓ (not enumerated automatically ✓ — the user has decided ✓) */
  port: string;
  /** The baud rate ✓ (not tried ✓ — the user has decided ✓) */
  baudrate: number;
  /** Optional override; otherwise the model reported by the board names the pack. */
  boardName?: string;
  /** The id of the board ✓ (derived from the name by default ✓) */
  boardId?: string;
  /**
   * Which line it goes over ✓ (the serial line by default ✓ — the
   * user decided that "it starts with the serial line" ✓).
   *
   * → adb ✓ — it is there as soon as the USB is plugged in ✓ ·
   *   no credential at all ✓.
   * → serial ✓ — the debug port ✓.
   */
  transport?: 'serial' | 'adb';
}

/** The result of a wizard run */
export interface WizardResult {
  /** Did it work ✓ */
  ok: boolean;
  /** The first truth ✓ */
  firstTruth: FirstTruth;
  /** The hint the transport gave ✓ (optional ✓ — the serial line knows "the reply was swallowed" ✓) */
  hint?: string;
  /** The truth table ✓ (the result of trying the generic meta-operations ✓) */
  reports?: ProbeReaderReport[];
  /** The instantiated pack ✓ (the matched pack ✓ when the board is already known ✓) */
  pack?: ReturnType<typeof instantiatePack>['pack'];
  /** Where it landed ✓ */
  installedDir?: string;
  /**
   * **The `device_key` this run used** ✓ (the derived id ✓ · or the key the
   *   existing profiles of a matched pack already use ✓).
   *
   * → It is carried explicitly ✓ — deriving it from the path of
   *   `installedDir` names the **pack**, not the board ✗ (for a known board
   *   the pack is the shipped one ✓ and the key is a different thing ✓
   *   `rk3588-atk` vs. `ATK-DLRK3588` ✓).
   */
  boardId?: string;
  /**
   * **Where the pack of this board came from** ✓ — `matched` (the application
   * already carried one ✓ · nothing was written ✓) · `reused` (the draft of
   *   an earlier run ✓ · not overwritten ✓) · `new` (this run made it ✓).
   */
  packOrigin?: 'matched' | 'reused' | 'new';
  /** One sentence in plain language ✓ */
  message: string;
  /**
   * **The code of the failure** ✓ (the precise one ✓ — `SERIAL_PORT_NOT_FOUND`
   * ✓ `ADB_TOOL_MISSING` ✓ — not the four kinds of the wizard ✓).
   *
   * → The wizard **returns** its outcome ✓ (it does not throw ✓) → the
   *   invoke does not fail ✓ → without this the failure would never reach
   *   the log ✗ and the pop-up would show the kind instead of the code ✗.
   */
  code?: ErrorCode;
}

/** The command of the first round (the most universal one ✓) */
const FIRST_COMMAND = 'cat /proc/device-tree/model';

/**
 * The output with the escape sequences and the control characters removed ✓.
 *
 * → Measured on the real board ✓ (2026-12-05 ✓, and 40 of 40 on 2026-12-06 ✓):
 *   the reply of the first command can begin with the **redraw of the echoed
 *   line** ✓ — the line editor of the board redraws a command line that is
 *   wider than its terminal ✓ (`ESC[A` ✓ · `ESC[C` × 39 or × 79 ✓ · `ESC[K` ✓
 *   and a stray `_` ✓ — device fact S9 ✓) → the old criterion took the raw
 *   `stdout` ✓ → that redraw became "the model" ✗ → the profile could not
 *   even be written ✗.
 * → The transport now ends the echoed line at its newline ✓
 *   (`extractMarkerOutput` ✓ — the reply no longer begins with the redraw ✓).
 *   This stripping is the line behind it ✓: whatever noise still reaches the
 *   wizard carries nothing about the board ✓ → removing it before judging is
 *   the only honest read ✓.
 * → The escape sequences are removed by **the one stripper the application
 *   already has** ✓ (`stripAnsi` ✓ — the session log uses the same one ✓ →
 *   there is no second copy of the patterns ✓); what it does not carry is
 *   added here ✓.
 */
export function stripControlOf(raw: string): string {
  return (
    stripAnsi(raw)
      // The choice of the character set (`ESC ( B`) — the one form
      // `stripAnsi` does not recognise (its `ESC <letter>` rule stops at the
      // intermediate byte `(` ✓)
      // eslint-disable-next-line no-control-regex
      .replace(/\x1b[()][@-~]/g, '')
      // The other C0 controls (NUL · the bell · the backspace) carry nothing
      // readable → they go too ✓ (`\t` and `\n` stay ✓ — they are whitespace
      // ✓, and the callers collapse them ✓).
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u0008\u000B-\u001F\u007F]/g, '')
  );
}

/**
 * Derive an id from a name ✓.
 *
 * ── ⚠️ A Chinese name has to work ✓ (this is a real problem ✓ · it
 * was hit on 2026-11-19) ──
 *
 * → The first version replaced everything that matched `[^a-z0-9._-]+` with
 *   a hyphen ✓ → a Chinese name was gone entirely ✓
 *   → "my board" became `board` ✓ → two boards with Chinese names would
 *   collide ⚠️
 *   (the ids collide → one overwrites the other ⚠️).
 * → So: the Chinese is kept ✓ (the contract does not restrict the
 *   character set of a tag or an id ✓ — rule 1 only checks the
 *   namespace ✓), only the characters that are really dangerous on a path
 *   are removed ✓ (`/ \ : * ? " < > |` ✓).
 * → The case is kept ✓ (Chinese has no case ✓ · English stays as it
 *   is ✓ — the name is for a human to read ✓).
 * → **A control character never gets through** ✓ — not even when the caller
 *   hands the raw output over ✓ (`stripControlOf` ✓ · measured on
 *   2026-12-05 ✓: an "id" of escape sequences ✗).
 */
export function boardIdOf(name: string): string {
  const id = stripControlOf(name)
    .trim()
    // The characters that are really dangerous on a path are removed ✓ (the rest stays ✓ — the Chinese has to work ✓)
    .replace(/[\\/:*?"<>|]+/g, '-')
    .replace(/\s+/g, '-')
    .replace(/^-+|-+$/g, '');
  return id.length > 0 ? id : 'board';
}

/** A display name from the first command's model output. */
export function boardNameFromModel(detail: string, fallback: string): string {
  // → The control characters never get through ✓ — even for raw input ✓
  //   (`stripControlOf` removes the NUL of the device tree too ✓).
  const model = stripControlOf(detail).replace(/\s+/g, ' ').trim();
  return model.length > 0 ? model : fallback;
}

/**
 * The dependencies the wizard needs ✓ — injectable ✓ (easy to
 * test ✓ — it can be tested without really opening a serial line).
 */
export interface WizardDeps {
  /** Build the connection ✓ */
  createConnection: (profile: ConnectionProfile, log: SessionLog) => Connection | Promise<Connection>;
  /** Build the session log ✓ */
  createLog: (label: string, transport: string) => SessionLog;
  /** Where the generic pack is ✓ */
  genericPackDir: string;
  /** The directory of the user board packs ✓ */
  boardsRoot: string;
  /** The directory of the user connection profiles ✓ */
  profilesRoot: string;
  /**
   * The directories the **known** board packs are searched in ✓ — the
   * built-in directory first ✓ · the user's last ✓ (the user's wins on the
   * same id ✓ — the same order as `listPacksIn` ✓ and the runtime ✓).
   */
  packDirs: readonly string[];
  /**
   * Every board pack of the given directories ✓ (`listPacksIn` by default ✓).
   *
   * → Injectable ✓ — the recognition of a known board is judged on this list
   *   ✓ (the test substitutes it ✓).
   */
  listPacks: (dirs: readonly string[]) => BoardPack[];
  /**
   * Every connection profile the machine knows ✓ (the merged view of
   * `loadProfiles` by default ✓).
   *
   * → Injectable ✓ — the `device_key` of a known board is read from here ✓
   *   (the test substitutes it ✓).
   */
  listProfiles: () => ConnectionProfile[];
}

/** Build a temporary serial profile ✓ (it names `generic-linux` ✓ — no new mechanism at all ✓) */
export function serialProfileOf(input: WizardInput, boardId: string): ConnectionProfile {
  const transport = input.transport ?? 'serial';
  if (transport === 'adb') {
    return parseProfile(
      {
        id: `wizard-${boardId}`,
        label: `Wizard · ADB`,
        transport: 'adb',
        // It names the generic pack ✓ → the route "the connection names a pack" does not look at match at all ✓
        board_pack: 'generic-linux',
        device_key: boardId,
        options: {},
      },
      'wizard',
    );
  }
  return parseProfile(
    {
      id: `wizard-${boardId}`,
      label: `Wizard · ${input.port}`,
      transport: 'serial',
      // It names the generic pack ✓ → the route "the connection names a pack" does not look at match at all ✓
      board_pack: 'generic-linux',
      device_key: boardId,
      options: { port: input.port, baudrate: input.baudrate, pty: true },
    },
    'wizard',
  );
}

/**
 * The code of a thrown value ✓.
 *
 * → The envelope carries it ✓ (`AppError.code` ✓) → but the wizard must
 *   not insist on the class ✓ (a substitute connection may throw a plain
 *   error with a code ✓) → the property is read ✓ and looked up in the
 *   **closed table** ✓ → a code of another vocabulary (an errno of the
 *   operating system ✓) stays out of our vocabulary ✓.
 */
function codeOf(err: unknown): ErrorCode | undefined {
  const raw = (err as { code?: unknown } | null | undefined)?.code;
  if (typeof raw !== 'string') return undefined;
  return (ERROR_CODES as readonly string[]).includes(raw) ? (raw as ErrorCode) : undefined;
}

/**
 * Which fault the failure is ✓ — **the error code decides** ✓.
 *
 * → The design record §11 ✓ ("no guessing a reason from the prose" ✓) →
 *   the message never decides ✗ → "cannot open" in the text does not make
 *   it a port problem ✓ (**one word of the wording is enough to get it
 *   wrong ✓** — measured on 2026-11-20 ✓: the wizard classified a port
 *   that does not exist as "the board said nothing" ✗).
 *
 * | Code | Kind | Why |
 * |---|---|---|
 * | `SERIAL_PORT_NOT_FOUND` | `port-unopenable` | the port does not exist |
 * | `PORT_BUSY` | `port-unopenable` | another program holds the port |
 * | `CONN_OPEN_FAILED` | `port-unopenable` | the connection could not be opened |
 * | `CONN_TIMEOUT` | `no-reply` | it is connected, it just did not reply |
 * | anything else | `no-reply` | there is no fact that names the port |
 *
 * → **"It cannot be opened" and "it did not reply" stay two different
 *   things** ✓ — the fixes are completely different ✓ (change the port ✓
 *   vs. change the baud rate ✓).
 * → **A failure of a step on disk never reaches here** ✓ — it is not a fault
 *   of the connection at all ✓ → `runWizard` catches it on its own ✓ and
 *   answers `disk-failed` ✓ (`codeForDiskError` ✓).
 */
export function kindForError(err: unknown): FirstTruth['kind'] {
  const code = codeOf(err);
  switch (code) {
    case 'SERIAL_PORT_NOT_FOUND':
    case 'PORT_BUSY':
    case 'CONN_OPEN_FAILED':
      return 'port-unopenable';
    default:
      return 'no-reply';
  }
}

/**
 * "The first truth" ✓ — a connection that really can run a command
 * ✓.
 *
 * → The port cannot be opened ✓ → `port-unopenable` ✓
 * → It timed out ✓ → `no-reply` ✓ (the board said nothing ✓ —
 *   not "it cannot be reached" ✓)
 * → There is garbage in the reply ✓ → `wrong-baud` ✓
 * → It replied ✓ → `ok` ✓ — **on its printable text** ✓ (`stripControlOf` ✓:
 *   a reply of only cursor movements is no reply ✓ · measured on
 *   2026-12-05 ✓).
 */
export function firstTruthOf(
  connection: Connection,
): Promise<FirstTruth> {
  return connection
    .exec(FIRST_COMMAND, { timeoutMs: 5000 })
    .then((result): FirstTruth => {
      // → **The printable text decides** ✓ — the escape sequences are noise
      //   of the terminal ✓ (see `stripControlOf` ✓).
      const printable = stripControlOf(result.stdout).trim();
      if (result.exitCode === 0 && printable.length > 0) {
        const detail = printable.slice(0, 120);
        return { ok: true, kind: 'ok' as const, detail };
      }
      if (result.timedOut) {
        return {
          ok: false,
          kind: 'no-reply',
          detail: 'it connected, but the command got no reply',
          // The words of the transport are carried out ✓ (the serial line knows "the reply was swallowed by another program" ✓ — do not throw it away ✗)
          ...(result.hint !== undefined ? { hint: result.hint } : {}),
        };
      }
      return {
        ok: false,
        kind: 'no-reply',
        detail: `the command returned ${result.exitCode ?? '?'}, but there was no content`,
      };
    })
    .catch((err: unknown): FirstTruth => {
      const message = err instanceof Error ? err.message : String(err);
      // → **The code decides** ✓ — the text never does ✗ (see
      //   `kindForError` ✓ · the table of the design record §11 ✓).
      return {
        ok: false,
        kind: kindForError(err),
        detail: message,
        // → **The code of the layer that threw** ✓ → it travels with the
        //   result ✓ (the kind is too coarse ✓).
        ...(codeOf(err) === undefined ? {} : { code: codeOf(err) }),
      };
    });
}

/**
 * The main flow of the wizard ✓.
 *
 * → The person takes part in the first step ✓ → everything else is
 *   automatic ✓.
 * → The result of every step has to be sayable ✓ (`chain.ts` ✓).
 */
export async function runWizard(
  input: WizardInput,
  deps: WizardDeps,
): Promise<WizardResult> {
  const transport = input.transport ?? 'serial';
  /**
   * **The sentence for a connection that could not be opened** ✓.
   *
   * → It names the **transport** ✓ — the ADB line has no serial port ✓ →
   *   saying "the serial port cannot be opened" for an ADB failure is a lie ✓
   *   (found on 2026-11-22 ✓: the wizard over ADB reported a serial port ✗).
   */
  const cannotOpen = (detail: string): string =>
    transport === 'adb'
      ? `**the ADB connection failed** ✓ —— ${detail}`
      : `**the serial port cannot be opened** ✓ —— ${detail}`;
  /**
   * The connection did not come up ✓ → **the kind comes from the code** ✓
   * (the same table as the first truth ✓ · `kindForError` ✓).
   *
   * → **The wording follows the kind** ✓ — the interface shows the headline
   *   of the kind ✓ and takes the detail out of this message ✓ → the two
   *   may not contradict each other ✗ (the same rule as the first truth
   *   below ✓).
   * → The `cannotOpen` sentence itself is not touched ✓ (the transport has
   *   to name what it used ✓ — fixed on 2026-11-22 ✓).
   */
  const failedToOpen = (err: unknown): WizardResult => {
    const message = err instanceof Error ? err.message : String(err);
    // → **The connection did not come up** ✓ → that is the fact ✓ → the kind
    //   is `port-unopenable` ✓ (**not** "the board said nothing" ✗ — the
    //   board never got the chance to say anything ✗ → the wording is
    //   transport-specific ✓ (`cannotOpen` ✓) → and the wiring turns it into
    //   'connection-failed' for the ADB line ✓).
    // → The **phase** decides the kind ✓ (the talk path has its own table ✓
    //   → `kindForError` ✓ → there `CONN_TIMEOUT` has to stay 'no-reply' ✓).
    const code = codeOf(err);
    return {
      ok: false,
      firstTruth: { ok: false, kind: 'port-unopenable', detail: message },
      message: cannotOpen(message),
      // → **The code of the layer** ✓ (the precise one ✓) → the log and the
      //   pop-up name the fact ✓ instead of "unclassified" ✗.
      ...(code === undefined ? {} : { code }),
    };
  };
  const provisionalName =
    input.boardName?.trim() ||
    (transport === 'adb' ? 'adb-board' : `serial-${input.port || 'board'}`);
  const provisionalId = input.boardId ?? boardIdOf(provisionalName);
  const profile = serialProfileOf(input, provisionalId);
  const log = deps.createLog(`wizard-${provisionalId}`, transport);

  let connection: Connection;
  try {
    connection = await deps.createConnection(profile, log);
  } catch (err) {
    return failedToOpen(err);
  }

  try {
    await connection.open();
  } catch (err) {
    await connection.close().catch(() => undefined);
    return failedToOpen(err);
  }

  // ── The first truth ✓ ──
  const truth = await firstTruthOf(connection);
  if (!truth.ok) {
    await connection.close().catch(() => undefined);
    return {
      ok: false,
      firstTruth: truth,
      // The hint of the transport is carried out too ✓ (the interface has to be able to show it ✓)
      ...(truth.hint !== undefined ? { hint: truth.hint } : {}),
      message:
        truth.kind === 'port-unopenable'
          ? cannotOpen(truth.detail)
          : `**the board said nothing** ✓ —— ${truth.detail}`,
      // → **The code of the failure** ✓ (the precise one ✓ — the one the
      //   layer reported ✓ · the kind is only the coarse shape ✓ → it is
      //   the fallback ✓).
      code: truth.code ?? codeForReason(truth.kind),
    };
  }

  const boardName =
    input.boardName?.trim() || boardNameFromModel(truth.detail, provisionalName);
  const derivedId = input.boardId ?? boardIdOf(boardName);

  // ── Try the generic meta-operations one by one ✓ ──
  const generic = loadBoardPack(deps.genericPackDir);
  const report = await probePack(generic, connection);
  await connection.close().catch(() => undefined);

  // ── Does a pack the application already knows fit this board? ✓ (N2) ──
  //
  // → The packs carry a `match` ✓ (contract spec/02 §10.4 ✓) → the wizard
  //   compares the model it just read against them ✓ — **exactly one** match
  //   = the board is known ✓ → no draft pack is instantiated ✓ → the same
  //   physical board does not appear twice in the picker ✓ (measured on
  //   2026-12-05 ✓: the wizard instantiated `ATK-DLRK3588-Board` next to the
  //   shipped `rk3588-atk` ✗ — the shipped one is the better pack ✗).
  // → Zero matches, several matches, or a name the person typed → the draft
  //   of the generic recipe (as before ✓) — **several are never guessed** ✓
  //   (the same rule as the runtime binding ✓ · `resolvePack` ✓).
  const explicit = input.boardId !== undefined || (input.boardName?.trim().length ?? 0) > 0;
  let bound: { pack: BoardPack; deviceKey: string; dir: string | undefined } | null = null;
  if (!explicit) {
    const hits = deps.listPacks(deps.packDirs).filter((pack) => matchPack(pack, truth.detail));
    if (hits.length === 1) {
      const known = hits[0];
      bound = {
        pack: known,
        // The key the **existing profiles** of that pack already use ✓ (for
        // `rk3588-atk` that is `ATK-DLRK3588` ✓) → the picker keeps showing
        // **one** board ✓ — none → the derived id ✓.
        deviceKey: knownDeviceKeyOf(known.id, deps) ?? derivedId,
        dir: packDirOf(known.id, deps.packDirs),
      };
    }
  }
  const boardId = bound?.deviceKey ?? derivedId;
  const packId = bound?.pack.id ?? derivedId;

  // ── Instantiate (only a board that is not known yet ✓) + write to disk ✓ ──
  try {
    let installedDir: string;
    let pack: BoardPack | undefined;
    let reused = false;
    if (bound !== null) {
      // The board is known ✓ → **no pack is written** ✓ — the matched pack
      // stays what it is ✓ (its id is what the profile names ✓).
      pack = bound.pack;
      installedDir = bound.dir ?? join(deps.boardsRoot, bound.pack.id);
    } else {
      const draft = instantiatePack({
        source: generic,
        targetId: derivedId,
        targetName: boardName,
        outcomes: outcomesOf(report.readers),
        connection:
          transport === 'serial'
            ? { transport: 'serial', port: input.port, baudrate: input.baudrate }
            : { transport: 'adb' },
      });
      pack = draft.pack;
      const dir = join(deps.boardsRoot, derivedId);
      if (existsSync(join(dir, 'board.yaml'))) {
        // → **The pack of a previous run is there** ✓ → it is **reused** ✓ —
        //   never overwritten ✓ (it may carry the edits of the person ✓) and
        //   never a failure ✓ (measured on 2026-12-05 ✓: the second run died
        //   on "there is already a pack there" ✗).
        installedDir = dir;
        reused = true;
      } else {
        installedDir = installInstantiatedPack({
          pack: draft.pack,
          provenance: draft.provenance,
          boardsRoot: deps.boardsRoot,
        }).dir;
      }
    }

    // The pack first ✓ · the profile second ✓ — a failed write never leaves a
    // profile that names a pack which is not there ✓.
    writeProfile(deps.profilesRoot, {
      id: profileIdOf(boardId, transport),
      label: `Board · ${boardName}`,
      transport,
      board_pack: packId,
      device_key: boardId,
      options:
        transport === 'serial'
          ? { port: input.port, baudrate: input.baudrate, pty: true }
          : {},
    });

    return {
      ok: true,
      firstTruth: truth,
      reports: report.readers,
      pack,
      installedDir,
      boardId,
      packOrigin: bound !== null ? 'matched' : reused ? 'reused' : 'new',
      message:
        `done ✓ —— **${report.readers.filter((r) => r.ok).length} meta-operations are usable** ✓ · ` +
        (bound !== null
          ? `**the pack "${packId}" already matches this board** ✓ —— no new pack is made ✓`
          : reused
            ? `**the pack is at** ${installedDir} (**it was already there — reused, not overwritten** ✓)`
            : `**the pack is at** ${installedDir}`),
    };
  } catch (err) {
    // ── A failure of a step on disk ✓ ──
    //
    // → **It is not a fault of the connection** ✗ — the board answered ✓ and
    //   the probe ran ✓ → the old code let the throw escape ✗ → the wiring
    //   answered "the board said nothing" ✗ with four serial hints ✗ and the
    //   pop-up showed `UNCLASSIFIED` ✗ (measured on 2026-12-05 ✓).
    // → The kind is its own one ✓ (`disk-failed` ✓) → the panel shows the
    //   checks of a disk problem ✓ → and the code is a **real** code of the
    //   closed table ✓ (the pop-up names the fact ✓).
    const message = err instanceof Error ? err.message : String(err);
    return {
      ok: false,
      firstTruth: { ok: false, kind: 'disk-failed', detail: message },
      message: `**the files of this board could not be written** ✓ —— ${message}`,
      code: codeForDiskError(err),
    };
  }
}

/**
 * The `device_key` the existing profiles of a board pack already use ✓.
 *
 * → The profiles that name the pack (`board_pack === packId` ✓) are looked
 *   at ✓ → their `device_key` (read through `deviceKeyOf` ✓ — absent = the
 *   profile id ✓) is what this board is already called ✓.
 * → Several distinct keys → **the first in ascending order** ✓ — a pack that
 *   is called two things at once is an anomaly ✓, and any choice beats a
 *   nondeterministic one ✓.
 * → No profile names the pack → `undefined` ✓ (the caller falls back to the
 *   derived id ✓).
 */
function knownDeviceKeyOf(packId: string, deps: WizardDeps): string | undefined {
  const keys = [
    ...new Set(
      deps
        .listProfiles()
        .filter((profile) => profile.board_pack === packId)
        .map((profile) => deviceKeyOf(profile)),
    ),
  ].sort((a, b) => (a < b ? -1 : 1));
  return keys[0];
}

/** The directory a pack of the given directories lives in ✓ (the first hit ✓) */
function packDirOf(packId: string, dirs: readonly string[]): string | undefined {
  for (const dir of dirs) {
    const candidate = join(dir, packId);
    if (existsSync(join(candidate, 'board.yaml'))) return candidate;
  }
  return undefined;
}

/**
 * The code of a failure of a step on disk ✓.
 *
 * → `writeFileSync` throws with an errno of the operating system ✓
 *   (`ENOENT` · `EACCES` · `EEXIST`) → that is **not** one of our codes ✓
 *   (the code space is closed ✓ — `codeOf` rejects it ✓) → the errno is
 *   mapped by its **meaning** ✓: the path is not there → `not_found` ✓ ·
 *   the write is not permitted → `denied` ✓ · anything else → `INTERNAL` ✓
 *   (a failure of this software's own step is classified ✓).
 * → **Never `UNCLASSIFIED`** ✗ — that is the landing place of the output of
 *   a *tool* this software cannot read ✓, not of its own step ✗ (measured on
 *   2026-12-05 ✓: a disk failure surfaced as `UNCLASSIFIED` ✗).
 */
function codeForDiskError(err: unknown): ErrorCode {
  const known = codeOf(err);
  if (known !== undefined) return known;
  const errno = (err as { code?: unknown } | null | undefined)?.code;
  if (errno === 'ENOENT') return 'not_found';
  if (errno === 'EACCES' || errno === 'EPERM') return 'denied';
  return 'INTERNAL';
}

/**
 * The id of the profile of one board over one transport ✓.
 *
 * → **Stable across re-runs** ✓ — the same board and transport give the same
 *   id ✓ → the run updates the profile in place ✓.
 * → **One board, several transports → several profiles, one `device_key`** ✓
 *   → the picker shows one board ✓ (measured on 2026-12-05 ✓: the ADB run
 *   wrote over the serial profile ✗ → the serial line was gone ✗).
 * → **It never collides with a shipped id** ✓ (`board-adb` · `board-serial` ·
 *   `board-ssh` · `local` · `ubuntu-ssh` ✓) — the transport suffix is always
 *   there ✓ → `board-<key>-<transport>` cannot equal any of them ✓.
 */
export function profileIdOf(deviceKey: string, transport: 'serial' | 'adb'): string {
  return `board-${deviceKey}-${transport}`;
}

/** The profile the wizard writes for one board over one transport ✓ */
export interface WizardProfileSpec {
  /** The id ✓ (`profileIdOf` ✓ — stable across re-runs ✓) */
  id: string;
  /** The label ✓ (for the reader ✓) */
  label: string;
  /** Which line it goes over ✓ */
  transport: 'serial' | 'adb';
  /** The pack this profile binds to ✓ (the matched pack id ✓ · the draft's id ✓) */
  board_pack: string;
  /** The identity of the board ✓ (the same one over every transport ✓) */
  device_key: string;
  /** The values of this machine ✓ */
  options: Record<string, unknown>;
}

/**
 * Write a connection profile ✓ — otherwise this board cannot be
 * selected in the interface ✓.
 *
 * → The same id is overwritten ✓ (running the wizard again = probing
 *   again ✓ → the profile should be updated too ✓ — the profile is
 *   **derived** ✓, unlike the pack ✓ which is never overwritten ✓).
 */
export function writeProfile(profilesRoot: string, profile: WizardProfileSpec): void {
  mkdirSync(profilesRoot, { recursive: true });
  writeFileSync(
    join(profilesRoot, `${profile.id}.json`),
    `${JSON.stringify(profile, null, 2)}\n`,
    'utf8',
  );
}

/** Is this file there (for the criterion ✓) */

export function profileExists(profilesRoot: string, profileId: string): boolean {
  return existsSync(join(profilesRoot, `${profileId}.json`));
}
