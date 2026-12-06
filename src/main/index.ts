import { app, BrowserWindow, ipcMain, Menu, protocol } from 'electron';
import { basename, join } from 'node:path';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import {
  IPC,
  parseCardCspViolation,
  type CardRequest,
  type ConnectionsChangeReason,
  type IpcChannel,
  type IpcResult,
  type PermissionActor,
} from '../shared/ipc-contract';
import type { LayoutState } from '../shared/layout';
import { connectionTarget } from '../shared/layout';
import type { HostWorkflowRun } from '../shared/ipc-contract';
import { AppError, makeError, toAppErrorPayload, isRetryable, type AppErrorPayload } from '../shared/errors';
import { PRELOAD_FILE } from '../shared/build-layout';
import { capabilitiesFor, createConnection } from './hal/registry';
import { FileHostKeyStore } from './hal/host-keys';
import { fakeMode, fakeProfileIds, type FakeMode } from './hal/fake/profile';
import { fakeRouteFor, profilesWithFake } from './hal/fake/wiring';
import type { Connection } from './hal/connection';
import { SessionLog } from './logging/session-log';
import { ErrorLog } from './logging/error-log';
import { loadProfiles } from './profiles/loader';
import { selectDevice } from './profiles/device-select';
import {
  HOST_OPERATIONS,
  PermissionStore,
  type PermissionOperation,
} from './permissions/policy';
import {
  builtinCardsDir,
  builtinProfilesDir,
  builtinWorkflowsDir,
  cardRootsDir,
  cardStorageDir,
  userBoardsDir,
  userDataDir,
  userProfilesDir,
  userWorkflowsDir,
} from './util/paths';
import { loadSettings, resolveAdbPath, type AdbResolution } from './util/settings';
import { adbResolutionDetail } from './util/adb-locate';
import { TerminalManager } from './terminal/manager';
import { TagRuntime, pickCandidates, startWithRetry } from './tags/runtime';
import { listPacksIn, matchPack } from './tags/binding';
import { prepareProfile, placeholderOf } from './board/prepare';
import { removeUserBoard } from './board/remove';
import { hostPortProbe, listHostPorts } from './board/ports';
import { readSshRecords } from './board/ssh-records';
import { tcpAddressProbe, portStatesOf } from './board/detect';
import { sshAuthenticates } from './hal/ssh';
import {
  listAdbDevices,
  probeSerialPorts,
  readBoardIPv4,
  readBoardModel,
} from './board/detect';
import { applyBoardValuesToProfiles } from './board/apply';
import { persistProfile, removeLeftoverFakeProfiles } from './board/persist';
import { parseBoardValues } from '../shared/board-setup';
import { createCardWiring } from './cards/wiring';
import { runWizardForHost } from './wizard/wiring';
import { landAddedBoard } from './wizard/land';
import { ActionAudit } from './actions/audit';
import { invokeAction } from './actions/executor';
import { McpServer } from './mcp/server';
import { buildMcpHost } from './mcp/wiring';
import { startMcpHttp } from './mcp/http';
import { generateToken } from './mcp/security';
import { discoveryFilePath, removeDiscoveryFile, writeDiscoveryFile } from './mcp/discovery';
import { projectRunStatus, workflowReasonOf } from './cards/workflow-view';
import { WorkflowRegistry } from './workflows/registry';
import { WorkflowService, type WorkflowRunStatus } from './workflows/service';
import { TargetRegistry } from './workflows/targets';
import { cspViolationMessage } from './cards/csp-violation';
import { SHELL_CSP } from './shell-csp';
import { listCardDirs, type CardRoot } from './cards/roots';
import { watchCardRoots } from './cards/watcher';
import { TransferService } from './files/transfer';
import { FILE_ENDPOINT_ID, FileEndpoint } from './files/endpoint';
import { BootLogCapture } from './boot-log/capture';
import { uniqueDownloadPath } from './files/download-target';
import type { ConnectionProfile } from './profiles/schema';
import { deviceKeyOf } from './profiles/schema';
import { titleBarOverlay } from './window-overlay';

/**
 * Electron main entry point.
 *
 * The one place that holds device I/O (see `README.md` in the repository
 * root). The renderer only draws the interface; card iframes reach this
 * code only through the preload's whitelist API.
 */

/**
 * The fake device (synthetic data ✓): it **ships with the application** ✓
 * (the user decided it on 2026-11-21 ✓).
 *
 * → `COCKPIT_FAKE=off` turns it off ✓ · `COCKPIT_FAKE=only` leaves only
 *   the fake one ✓.
 * → **The real boards come first** ✓ — the default selection is the real
 *   board ✓ (`hal/fake/wiring.ts` ✓).
 * → Every screen it appears on says that it is synthetic ✓.
 */
declare const __COCKPIT_FAKE_BUILD__: boolean;

const FAKE_MODE: FakeMode = __COCKPIT_FAKE_BUILD__ ? fakeMode() : 'off';

const FAKE_BOOT_LOG = [
  '[    0.000000] Booting Linux on physical CPU 0x0000000000',
  '[    0.181221] Kernel command line: console=ttyFIQ0 root=/dev/mmcblk0p6',
  '[    1.502010] rk3588-pinctrl ff770000.pinctrl: probe success',
  '[    8.394480] synthetic board boot complete',
].join('\n');

/**
 * The fake device's module — **loaded on demand** ✓.
 *
 * → It is a dynamic import ✓ → the chunk is only fetched when the fake board
 *   is actually used ✓.
 */
type FakeModule = typeof import('./hal/fake/connection.js');
let fakeModule: FakeModule | null = null;

async function loadFakeDevice(): Promise<void> {
  // The fake device is **not** pruned any more ✓ (the user decided it on
  // 2026-11-21 ✓) → the module is loaded when the fake board is used ✓.
  if (!__COCKPIT_FAKE_BUILD__) return;
  if (FAKE_MODE === 'off') return;
  fakeModule = await import('./hal/fake/connection.js');
}

/**
 * Where connection profiles come from: the builtin directory plus the user
 * directory, with the user's taking precedence.
 *
 * The fake device (when it is on) is listed first — while debugging it is
 * always the one you see.
 */
function listProfiles(): ConnectionProfile[] {
  const profiles = loadProfiles({
    builtinDir: builtinProfilesDir(app.getAppPath()),
    userDir: userProfilesDir(),
  });
  // → **The fake device ships with the application** ✓ (the user decided it
  //   on 2026-11-21 ✓ · AGENTS.md §8 ✓) → the flag is `true` in every
  //   build ✓ → this block is **not** dead code ✓ (it used to be ✗ — the
  //   comment said the fake was cut out of the production bundle ✓ and that
  //   was wrong ✓).
  if (!__COCKPIT_FAKE_BUILD__) return profiles;
  // If the fake device failed to load, it is not listed: listing it and then
  // substituting a real local connection is worse than not listing it at all
  // (it would be labelled 'synthetic data' while actually being your own
  // machine).
  return profilesWithFake(profiles, FAKE_MODE, fakeModule !== null);
}

/** Host settings. Machine-specific adb paths are read here, not baked into the code (device fact list §2) */
const settings = loadSettings(join(app.getAppPath(), 'profiles', 'settings.json'));

/**
 * **Where the bundled adb is** ✓.
 *
 * → In the packaged build it sits next to the asar ✓ (`extraResources`
 *   copies `vendor/platform-tools/` into `resources/platform-tools/` ✓) →
 *   in the development it is the `vendor/platform-tools/` of the
 *   repository ✓.
 * → **It has to be an absolute path** ✓ — the working directory of a
 *   packaged application is wherever the person started it from ✓.
 */
const bundledAdbDir = app.isPackaged
  ? join(process.resourcesPath, 'platform-tools')
  : join(app.getAppPath(), 'vendor', 'platform-tools');

/**
 * The adb of this machine ✓ — resolved **lazily** ✓.
 *
 * → "Can it run" means **really running it** ✓ (`adb version` ✓) → that is a
 *   child process ✓ → **the application must not wait for it at startup** ✓
 *   (a machine whose adb hangs would sit there for seconds ✓) → the
 *   resolution happens the first time something needs the adb ✓ and is
 *   remembered afterwards ✓.
 * → The chain of the candidates (which one was used ✓ · which ones were
 *   rejected and why ✓) travels with the resolution ✓ → it goes into the
 *   detail of every ADB failure ✓ → "the user configured an adb and the
 *   application silently used the bundled one" is visible to the agent ✓.
 */
let adbResolutionOf: Promise<AdbResolution> | undefined;
function adbResolution(): Promise<AdbResolution> {
  adbResolutionOf ??= resolveAdbPath(settings, { bundledDir: bundledAdbDir });
  return adbResolutionOf;
}

/**
 * The adb to use for this profile ✓.
 *
 * → **Only an ADB connection needs one** ✓ — a serial or an SSH connection
 *   must not pay for the probe ✓ (and must not fail because this machine
 *   has no adb ✓).
 * → **No candidate that can be run** → `ADB_TOOL_MISSING` ✓ (the resolver
 *   reports the fact ✓ · the caller raises the code ✓).
 */
async function adbResolutionChecked(profile: ConnectionProfile): Promise<AdbResolution> {
  const resolution = await adbResolution();
  if (!resolution.usable) {
    throw makeError(
      'ADB_TOOL_MISSING',
      `no adb executable of this machine can be run (${resolution.chain.length} candidates were tried)`,
      {
        detail: adbResolutionDetail(resolution),
        scope: { profileId: profile.id },
      },
    );
  }
  return resolution;
}

/**
 * **The keys of the hosts this machine has already seen** ✓ (trust on first
 * use ✓).
 *
 * → They live in the **host's own data directory** ✓ — the person's
 *   `~/.ssh/known_hosts` is for their ssh ✓ and the application does not
 *   write into it ✗.
 */
const hostKeys = new FileHostKeyStore(join(userDataDir(), 'host-keys.json'));

/**
 * The models a board of this pack has to report ✓.
 *
 * → The board pack's own match rules ✓ (`match.models` ✓) → **the pack is
 *   the authority on what its board calls itself** ✓ → the detection uses
 *   them to tell "this is our board" from "this is some other device that
 *   happens to be plugged in" ✓.
 */
function expectedModelsFor(boardPackId: string | null | undefined): string[] {
  if (typeof boardPackId !== 'string' || boardPackId.length === 0) return [];
  const packs = listPacksIn([join(app.getAppPath(), 'profiles', 'boards'), userBoardsDir()]);
  const pack = packs.find((candidate) => candidate.id === boardPackId);
  return pack?.match?.models ?? [];
}

/**
 * The log handed over by the connection manager — one per session, so input and output land in the same place.
 *
 * → **Asynchronous** ✓ — before the connection is built, the machine-specific
 *   values of the profile are **detected** ✓ (the board's serial number ✓ ·
 *   its address ✓) → the published profiles carry placeholders for them ✓
 *   (a documented address ✓ · an all-zero serial ✓) → **without the
 *   detection every shipped connection points nowhere** ✓.
 */
async function createConnectionFor(
  profile: ConnectionProfile,
  log: SessionLog,
): Promise<Connection> {
  // → **The adb of this machine is resolved here** ✓ (only when the profile
  //   needs it ✓ — an ADB connection ✓ · a profile whose serial is still a
  //   placeholder ✓ · the other transports do not use it ✓) → the resolution
  //   is lazy ✓ (the start of the application does not wait for a probe ✓)
  //   and it is remembered ✓ (the second connection does not probe again ✓).
  // → **The whole resolution travels with the connection** ✓ (the chain of
  //   the candidates ✓ → it goes into every failure of it ✓).
  const adbResolution =
    profile.transport === 'adb' || placeholderOf(profile) !== null
      ? await adbResolutionChecked(profile)
      : undefined;
  // → **The fake device ships with the application** ✓ (AGENTS.md §8 ✓) →
  //   the flag is `true` in every build ✓ → the routing below is **live**
  //   code ✓ (it used to be described as dead ✗ — the comment was wrong ✓).
  if (!__COCKPIT_FAKE_BUILD__) return createConnection(profile, log, { adbResolution });
  const route = fakeRouteFor(profile.id, FAKE_MODE, fakeModule !== null);
  if (route === 'fake' && fakeModule !== null) {
    // ⚠️ Fake device: everything it produces is synthetic data (see `hal/fake/`)
    console.warn(`[FAKE] synthetic data is enabled (COCKPIT_FAKE=${FAKE_MODE})`);
    return new fakeModule.FakeConnection({ now: () => Date.now(), log, profile });
  }
  if (route === 'refuse') {
    // Explicit refusal, never a fallback to a real connection: the 'fake
    // board' profile has transport `local` — falling back there lands on the
    // developer's own shell.
    throw makeError('CONN_OPEN_FAILED', 'the fake device did not load (it does not fall back to a real local connection)', {
      detail: { profileId: profile.id },
    });
  }
  // → **The values of this machine are detected before the connection is built** ✓
  // → and the repaired profile is written into the user directory ✓ → the
  //   next start reads the right values ✓ (no detection, no delay ✓).
  const prepared = await prepareProfile(profile, {
    adbPath: adbResolution?.path,
    expectedModels: expectedModelsFor(profile.board_pack),
    userProfilesDir: userProfilesDir(),
    // → **The serial console is looked for** ✓ (the ports are asked which
    //   one is the console ✓ — **a port that answers is the console** ✓).
    // → It is only the **serial** connection that asks ✓ (the other two
    //   transports do not use a port ✓).
    ports: profile.transport === 'serial' ? hostPortProbe : undefined,
    // → **The SSH records of this machine** ✓ (the addresses the person
    //   reaches ✓ · the private keys they use ✓) → the credential is one of
    //   them ✓ and it is **verified** against the host ✓.
    ssh: readSshRecords(homedir()),
    probeCredential: (target, candidate) => sshAuthenticates(target, candidate.key),
    // → **Does the address still answer?** ✓ → a stored address that does
    //   not answer is detected again ✓ (the freeze is broken ✓).
    probeAddress: tcpAddressProbe,
    // → **The repair is a mutation of the connection list** ✓ → the renderer
    //   hears about it ✓ (it happens **before the renderer listens** at
    //   start-up ✓ — the shell's own re-fetch when the runtime's profile
    //   changes covers that race ✓).
    onPersisted: () => notifyConnectionsChanged('auto-repair'),
    log: (message) => console.log(message),
  });
  return createConnection(prepared, log, { adbResolution, hostKeys });
}

/**
 * Established connections, indexed by sessionId.
 *
 * It used to be indexed by profileId, so opening the same profile in two tabs
 * left only the last one in the Map — close one of them and the other tab is
 * still alive, but its file browser can no longer find the connection by id
 * (it reports 'connection does not exist').
 *
 * One connection per tab (`TerminalManager.open` creates a new connection
 * every time), so the index belongs to sessions.
 */
const connections = new Map<string, Connection>();

const transfer = new TransferService({
  getConnection: (id) => connections.get(id),
});

/**
 * **The link that carries the files** ✓ — the host picks it ✓.
 *
 * → **The file page does not need an open terminal** ✓ → the page asks for
 *   this ✓ → the host probes the candidates ✓ (ADB → SSH → serial ✓ · the
 *   previous one that is not there ✓ → the next one ✓).
 * → **Only the board that is current** ✓ — the file transfer must not go to
 *   another board ✗ (the fake one ✗ — the leak of 2026-11-21 ✓).
 */
const fileEndpoint = new FileEndpoint({
  listProfiles,
  currentDeviceKey: () => runtime.currentDeviceKey ?? null,
  createConnection: (profile) =>
    createConnectionFor(
      profile,
      new SessionLog({
        label: `files-${profile.id}`,
        transport: profile.transport,
        dataDir: userDataDir(),
      }),
    ),
  // → **A closed endpoint leaves the table** ✓ (otherwise the next transfer
  //   runs on a connection that is not open any more ✓ — found on
  //   2026-11-21 ✓).
  onClosed: () => connections.delete(FILE_ENDPOINT_ID),
});

const terminal = new TerminalManager({
  listProfiles,
  createConnection: createConnectionFor,
  createLog: (label, transport) => new SessionLog({ label, transport, dataDir: userDataDir() }),
  // Register the connection once it has been established; the file transfer module looks it up by id
  onConnectionOpen: (sessionId, connection) => connections.set(sessionId, connection),
  onConnectionClose: (sessionId) => connections.delete(sessionId),
  // → **A terminal that loses its link is not an invoke that fails** ✓ →
  //   without this the drop would exist only in a log nobody opens ✗.
  onError: reportFailure,
  // → **A serial port carries one thing at a time** ✓ (AGENTS.md §6 ✓) →
  //   the terminal on the profile the runtime is sampling right now is
  //   refused before anything is opened ✓ (the pause exists exactly for
  //   this ✓ — `runtime:pause` lets the port go ✓).
  //   → **Only a running state counts** ✓ — a paused runtime holds no port ✓
  //     (the close is awaited in `pause()` ✓) → the terminal opens ✓.
  isSamplingProfile: (profileId) =>
    runtime.status.state === 'running' && runtime.status.profileId === profileId,
});

// Pushes from the main process to the renderer
function broadcast(channel: string, ...args: unknown[]): void {
  for (const win of BrowserWindow.getAllWindows()) {
    win.webContents.send(channel, ...args);
  }
}

/**
 * **The set of connections changed** → the renderer reads the list again.
 *
 * → **One function, every mutation point calls it** ✓ (finding N1 ✓): the
 *   automatic repair ✓ · the settings save ✓ · the deletion ✓ · the wizard ✓
 *   · the runtime's start or switch ✓ — a change that nobody announces is a
 *   change the interface never shows ✗ (the board picker said "not connected" for
 *   87 s while the board was already sampling ✗ — measured on the real
 *   board, 2026-12-05 ✓).
 * → The event carries only the **reason** ✓ — the facts travel through
 *   `connections:list` ✓ (one shape, no second copy of `ConnectionInfo` ✓).
 */
function notifyConnectionsChanged(reason: ConnectionsChangeReason): void {
  broadcast(IPC.connectionsChanged, reason);
}

/**
 * **The default workbench, seeded once** (decision D15 ✓).
 *
 * → `cards.layoutSeedIfAbsent()` writes the seed **only when the layout file
 *   does not exist** ✓ (once per data directory ✓ — a user who deliberately
 *   removed every card keeps their empty workbench ✓).
 * → Called at **every** point where the runtime ends up sampling a profile ✓:
 *   the start-up ✓ · the board switch ✓ · the wizard's landing ✓ · the
 *   resume ✓.
 * → **When it seeded, the event goes out after the file is written** ✓ — the
 *   renderer re-reads cards, connections and layout on that event ✓, and the
 *   runtime's profile id changes **before** the seed is written ✓ → without
 *   this event the renderer would keep the empty layout it read a moment
 *   earlier ✗.
 */
function ensureLayoutSeeded(): void {
  if (cards.layoutSeedIfAbsent()) {
    notifyConnectionsChanged('runtime');
  }
}

/**
 * **Select a board** — the one function every "use this board" path calls ✓.
 *
 * → `devices:select` ✓ (the board picker ✓) · the wizard's landing ✓ (the
 *   board the person just added becomes the board in use ✓) ·
 *   `runtime:resume` ✓ (the sampling of the **current** board is restarted ✓).
 * → The connection is the host's choice ✓ (`selectDevice` ✓) — it never
 *   silently swaps in another board ✗ (a failure **throws**, like
 *   `devicesSelect` always did ✓).
 * → `avoidProfileIds` — connections to try **last** ✓ (a terminal the person
 *   just opened sits on one of them ✓; a serial port carries one thing at a
 *   time ✓).
 * → When the connection changed, the cells of the work area are re-bound ✓
 *   (otherwise the cards disappear from the main area ✗) and the event goes
 *   out ✓; the seed runs in both cases ✓ (a fresh data directory seeds on
 *   the reused path too ✓ — the first connect of the fake board, for one ✓).
 */
async function selectBoard(
  deviceKey: string,
  opts: { avoidProfileIds?: readonly string[] } = {},
): Promise<void> {
  // → **The board that was in use before the switch** ✓ (the cells are bound
  //   to it ✓ — they have to be re-bound ✓).
  const before = runtime.status.profileId ?? null;
  const result = await selectDevice(listProfiles(), deviceKey, {
    start: (profile) => runtime.start(profile),
    currentProfileId: () => runtime.status.profileId ?? null,
    // → **A paused runtime is not "already on it"** ✓ (picking the board
    //   again means "sample again" ✓ — the resume goes through here ✓).
    isPaused: () => runtime.status.state === 'paused',
    ...(opts.avoidProfileIds === undefined ? {} : { avoidProfileIds: opts.avoidProfileIds }),
  });
  if (!result.ok) {
    throw makeError(
      result.reason === 'not_found' ? 'IPC_INVALID_PAYLOAD' : 'CONN_OPEN_FAILED',
      result.detail,
      { detail: { deviceKey } },
    );
  }
  // → **The cells of the work area follow the board** ✓ (without it the
  //   cards disappear from the main area ✓ — found on 2026-11-21 ✓).
  const after = runtime.status.profileId ?? null;
  if (before !== after) {
    cards.layoutRebind(before, after);
  }
  // → **The seed is written before the renderer hears anything** ✓ (the
  //   event re-reads the layout ✓).
  ensureLayoutSeeded();
  // → **Which connection is current changed** ✓ — a mutation point ✓ → the
  //   event goes out ✓ (the picker marks the new board as the current one ✓).
  if (before !== after) {
    notifyConnectionsChanged('runtime');
  }
}

/**
 * The error log — one line per failure, next to the action audit.
 *
 * → It is the **only** place a failure survives the closing of the
 *   application ✓ (the activity log of the renderer is memory only ✓).
 * → The line keeps the **raw output** of the tool ✓ (adb's `devices` text ✓
 *   · the Win32 code ✓ · ssh2's `level` ✓) → that is the only thing an agent
 *   can work with ✓ → a one-line summary would be worthless to it ✓.
 */
const errorLog = new ErrorLog(join(userDataDir(), 'logs', 'errors.log'));

/**
 * A failure that does **not** come back as an IPC failure.
 *
 * → A workflow step that failed ✓ · a card whose host call threw ✓ · a
 *   terminal whose link dropped ✓ · an MCP tool that failed ✓ — none of them
 *   travels back through an `invoke` ✓ → without this they would be the
 *   only failures that never reach the one place where failures are shown ✓.
 * → It goes **into the log** ✓ **and** **to the interface** ✓ → the
 *   interface shows it in the same pop-up as every other failure ✓.
 */
function reportFailure(payload: AppErrorPayload): void {
  // → **The log is a courtesy** ✓ → a failing write must not swallow the
  //   push ✓ (the pop-up is the one that matters ✓ → and the activity log
  //   of the renderer is written from there ✓).
  try {
    errorLog.record(payload);
  } catch {
    // → The disk is full ✓ · the directory is not writable ✓ · the file is
    //   locked ✓ — **none of them may take the failure away** ✓.
  }
  broadcast(IPC.errorReport, payload);
}

terminal.onData((sessionId, chunk) => broadcast(IPC.terminalData, sessionId, chunk));
// → **What the host has to say about the link goes out by its code** ✓ — the
//   interface writes the sentence (the wording lives in one place ✓).
terminal.onNotice((sessionId, notice) => broadcast(IPC.terminalNotice, sessionId, notice));
terminal.onExit((sessionId, exitCode) => broadcast(IPC.terminalExit, sessionId, exitCode));

/**
 * The tag runtime — it makes the board's readings move on their own.
 *
 * It opens its own connection, separate from the terminal tab's:
 * the panels must have numbers even when no terminal tab is open —
 * 'watching a board's readings' is this product's main line, the terminal is
 * the accessory.
 *
 * The cost, stated plainly: a serial port is exclusive, the runtime and a
 * terminal tab each need a connection, and only one of them can have a given
 * COM3. The second one fails, and the failure is visible.
 */
const runtime = new TagRuntime({
  packsDir: join(app.getAppPath(), 'profiles', 'boards'),
  // The user's own board pack directory ✓ — the packs instantiated by
  // the wizard land here ✓
  // → On the same id the user's wins ✓ (same rule as connection profiles /
  //   workflow packs / cards ✓)
  userPacksDir: userBoardsDir(),
  createConnection: createConnectionFor,
  createLog: (label, transport) => new SessionLog({ label, transport, dataDir: userDataDir() }),
  // → **The runtime does not throw** ✓ → its failures never come back
  //   through an invoke ✓ → without this they would be the only failures
  //   that reach neither the log nor the interface ✗.
  onError: reportFailure,
});

/**
 * **What a card gets of the boot log** ✓ — **without the host path** ✓.
 *
 * → The capture lives in the host's data directory ✓ → **the absolute path
 *   is a fact about the host** ✓ → a card is an arbitrary web page written
 *   by an AI ✓ → **it does not get the paths of the host** ✓ (the same
 *   rule as the reduced projection of the workflow status ✓ — contract `05`
 *   §8·B·B5 ✓).
 * → The host keeps the path ✓ (it needs it to find the newest capture ✓).
 */
function narrowBootLog(result: {
  ok: true;
  text: string;
  hostPath: string;
  capturedAt: string;
  bytes: number;
  durationMs: number;
  complete: boolean;
}): {
  ok: true;
  text: string;
  capturedAt: string;
  bytes: number;
  durationMs: number;
  complete: boolean;
} {
  // → **The path is left out** ✓ (it is a fact about the host ✓).
  return {
    ok: true,
    text: result.text,
    capturedAt: result.capturedAt,
    bytes: result.bytes,
    durationMs: result.durationMs,
    complete: result.complete,
  };
}

const bootLogCapture = new BootLogCapture({
  listProfiles,
  currentDeviceKey: () => runtime.currentDeviceKey ?? null,
  createConnection: (profile) =>
    createConnectionFor(
      profile,
      new SessionLog({
        label: `boot-log-${profile.id}`,
        transport: profile.transport,
        dataDir: userDataDir(),
      }),
    ),
  outputDir: userDataDir(),
  syntheticForDevice: (deviceKey) =>
    FAKE_MODE !== 'off' && fakeProfileIds().includes(deviceKey) ? FAKE_BOOT_LOG : null,
});

// Readings only ever come out through the TagStore (ADR-D22): the renderer cannot get a copy from anywhere else
handle(IPC.tagsReadings, () => runtime.readings());
handle(IPC.tagsStatus, () => runtime.status);
runtime.subscribe((reading) => broadcast(IPC.tagsChanged, reading));

/**
 * `cockpit://` must be registered as a privileged scheme before ready.
 *
 * `standard: true` gives it a real origin (the origin of
 * `cockpit://card/<id>/…` is `cockpit://card`) — that is what makes CSP's
 * `'self'` meaningful (contract §6.1's no-network promise depends on it).
 */
protocol.registerSchemesAsPrivileged([
  {
    scheme: 'cockpit',
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

/* ── Cards (contract §6) ──────────────────────────────────────
   Two roots, the user's directory first (the user can modify the builtin
   cards — the premise of 'cards are files').
   A changed directory is rediscovered (hot plug); a card with an invalid
   manifest keeps the previous version.
   ─────────────────────────────────────────────────────────────────── */

const cardRoots: CardRoot[] = [
  { dir: builtinCardsDir(app.getAppPath()), kind: 'builtin' },
  { dir: cardRootsDir(), kind: 'user' },
];

/**
 * The shell's own CSP.
 *
 * Why the production shell does not use `file://`: on `file://` the `'self'`
 * source matches nothing at all (a local scheme's origin is opaque) — a
 * shell that wants a CSP needs a real origin, so the production shell is
 * served from `cockpit://app/` ✓.
 *
 * In development it goes through Vite (`http://localhost:5173`), which does
 * have a real origin, so it uses a separate, looser policy
 * (`script-src 'self' 'unsafe-inline'` leaves room for Vite's inline preamble).
 */
/**
 * The control plane (M6 · contract §5).
 *
 * - No authorization ledger ✓ — effective permission = declaration ✓
 *   (contract §2.4 ✓ · implementation decision record ADR-D46 ✓): the board
 *   pack decides ✓; a card's manifest is its permission ✓; the user
 *   clicking is the consent ✓ → there is no second record of 'who granted
 *   this' any more ✓.
 * - No confirmation chain ✓ — there is no "wait for a nod" state any more ✓
 *   (ADR-D48 ✓): the permission area and the danger floor decide whether an
 *   action runs, and the audit records what happened ✓.
 * - Audit (`actions/audit.ts`): one line per action, line-oriented text.
 */
/**
 * The unified permission area (that table on the settings page ✓ ·
 * implementation decision record ADR-D47 ✓).
 *
 * → One place ✓: turn it off and it is off ✓ — no more pop-ups ✓.
 * → Cards writing to the board are forbidden by default ✓ (C2 ✓) → whoever
 *   needs to write to the board turns it on in settings ✓.
 */
const permissions = new PermissionStore(join(userDataDir(), 'permissions.json'));
const actionAudit = new ActionAudit(join(userDataDir(), 'logs', 'actions.log'));

/**
 * The actions this card may perform — exactly the ones it declares ✓
 * (contract §2.4 ✓ · implementation decision record ADR-D46 ✓).
 *
 * → There is no second ledger of 'what a person granted' any more ✓
 *   (recording the same thing twice ✗ — the two copies will drift apart ✗).
 * → The domain is not narrowed ✓ (`{}` ✓) — a guard's narrowing is for
 *   the 'ask a person' path ✓ (the card path does not ask ✓).
 */
function grantedFor(cardId: string): { actions: Record<string, Record<string, { min?: number; max?: number }> | undefined> } {
  const card = cards.registry.cards().find((c) => c.cardId === cardId);
  const actions: Record<string, Record<string, { min?: number; max?: number }> | undefined> = {};
  for (const id of card?.manifest.permissions.write ?? []) {
    actions[id] = {};
  }
  return { actions };
}

/**
 * The workflow layer (plan 6 ✓ · plan 7 connects it to the cards ✓).
 *
 * → The registry scans two directories: the one shipped with the app
 *   (`profiles/workflows/` ✓) plus the user's own ✓ (the user's directory
 *   first ✓ — the same rule as the card directories ✓).
 * → The gate is not here ✓ — the existence of a workflow pack is itself
 *   the explanation ✓ (implementation decision record ADR-D48 ✓)
 *   → Whether it may run is decided by the unified permission area in
 *     settings ✓ (`05` §7.2 ✓ · implementation decision record ADR-D47 ✓).
 */
const workflowRegistry = new WorkflowRegistry({
  dirs: [builtinWorkflowsDir(app.getAppPath()), userWorkflowsDir()],
});
workflowRegistry.scan();

/** Where workflows register their targets (role → connection ✓ — plan 6 ✓) */
const workflowTargets = new TargetRegistry({
  profileFor: (id) => listProfiles().find((p) => p.id === id),
  createConnection: (profile) =>
    createConnectionFor(
      profile,
      new SessionLog({
        label: `workflow-${profile.id}`,
        transport: profile.transport,
        dataDir: userDataDir(),
      }),
    ),
});

const workflowService = new WorkflowService({
  registry: workflowRegistry,
  runDeps: {
    targets: workflowTargets,
    profileFor: (id) => listProfiles().find((p) => p.id === id),
    // Every workflow step also goes into the same action audit ✓ (the third ledger of contract `05` §7.2 ✓)
    audit: (row) => actionAudit.append(row),
  },
  /** Workflow-layer authorization ✓ — only one layer is left ✓
   *  (implementation decision record ADR-D48 ✓): the existence of a workflow
   *  pack is itself the explanation ✓ — the gate is the unified permission
   *  area in settings ✓ (implementation decision record ADR-D47 ✓) */
  /**
   * **A run that failed** ✓ — it does not come back through an invoke ✓
   * (the run is started in the background ✓) → without this the failure
   * would exist only in the run record ✓ → the interface would show a run
   * that stopped and say nothing about why ✗.
   */
  onFailure: (run) =>
    reportFailure({
      code: run.code,
      message: `the workflow "${run.workflowId}" failed at the step: ${run.reason}`,
      // → **The code decides** ✓ (the retryable codes are fixed ✓ — a
      //   timeout of a workflow step is retryable ✓).
      retryable: isRetryable(run.code),
      at: Date.now(),
      scope: { runId: run.runId },
      detail: { source: 'generic', reason: run.reason },
    }),
});

/**
 * That table on the settings page's permission area (one row per operation ✓
 * · implementation decision record ADR-D47 ✓).
 *
 * → The actions of the board currently connected ✓ (the board pack decides ✓)
 * → The approved workflows ✓ (only the approved ones are listed ✓ — an
 *   unapproved workflow is invisible to cards ✓)
 * → The host's three operations ✓ (install card / uninstall card / promote
 *   to full screen ✓)
 */
/**
 * One workflow run on the host side → the shape from the shared contract ✓.
 *
 * → The preload must not import main's modules ✓ (layering ✓ · AGENTS.md §5 ✓)
 *   → so this shape must be declared in `shared/` ✓ → here it is only trimmed ✓
 *   (main-internal fields removed ✓) — this is not redaction ✓ (the host is
 *   trusted ✓).
 */
function toHostRun(status: WorkflowRunStatus): HostWorkflowRun {
  return {
    runId: status.runId,
    workflowId: status.workflowId,
    state: status.state,
    current:
      status.current === null
        ? null
        : { stepId: status.current.stepId, kind: status.current.kind, at: status.current.at },
    startedAt: status.startedAt,
    outputs: status.outputs,
    // → **Why the run failed** ✓ (the free reason of the step ✓ — the
    //   agent side still sees it ✓ — the contract is unchanged ✓) → without
    //   it a failed run was **invisible** in the interface ✓.
    reason: status.reason ?? null,
    // → **How far it got** ✓ (the steps ✓) → the same reduced shape the
    //   card sees ✓ (no role ✓ — that is topology ✓).
    stages: status.stages.map((stage) => ({
      stepId: stage.stepId,
      kind: stage.kind,
      ok: stage.ok,
      verified: stage.verified,
      ...(stage.reason === undefined ? {} : { reason: stage.reason }),
    })),
  };
}

function permissionOperations(): PermissionOperation[] {
  const operations: PermissionOperation[] = [];
  for (const action of runtime.actionSummaries) {
    operations.push({
      op: `action:${action.id}`,
      label: action.label ?? action.id,
      kind: 'action',
      danger: action.danger === 'destructive' ? 'destructive' : 'reversible',
      // The danger level is only information ✓ (the gate is the switch ✓ — implementation decision record ADR-D48 ✓)
      ...(action.danger === 'destructive' ? { hint: 'destructive action' } : {}),
    });
  }
  for (const flow of workflowRegistry.list()) {
    // The 'approved' layer is gone ✓ (implementation decision record ADR-D48 ✓) — existence is the explanation ✓
    const plan = workflowRegistry.planOf(flow.id);
    operations.push({
      op: `workflow:${flow.id}`,
      label: flow.name,
      kind: 'workflow',
      ...(plan === undefined ? {} : { hint: `${plan.steps.length} steps · ${plan.roles.length} machines` }),
    });
  }
  for (const op of HOST_OPERATIONS) {
    operations.push({ op: `host:${op}`, label: op, kind: 'host' });
  }
  return operations;
}

/**
 * The MCP server (contract `spec/04` §7.1 ✓ · implementation decision record
 * ADR-D2: same process as the GUI ✓).
 *
 * → HTTP loopback ✓ (`127.0.0.1` ✓ — the contract explicitly forbids binding
 *   `0.0.0.0` ✓)
 * → The discovery file ✓ (agents find the port and token through it ✓ — it is
 *   the only coupling point ✓)
 * → It is deleted on quit ✓ (no discovery file pointing at a dead process ✓)
 */
const mcpToken = generateToken();
const mcpDiscoveryPath = discoveryFilePath(userDataDir());
let mcpHttp: { close: () => Promise<void>; port: number } | undefined;

async function startMcpServer(): Promise<void> {
  try {
    const mcp = new McpServer({
      // **The unified permission area** ✓ (the gate of the agent side ✓ —
      // implementation decision record ADR-D47 ✓ · ADR-D48 ✓)
      permissions,
      workflows: workflowService,
      // → **A tool that fails is not an IPC failure** ✓ (the agent gets its
      //   reason ✓ — the contract is unchanged ✓) → behind it the failure
      //   carries a **code** ✓ → it lands in the log ✓ and in the interface ✓.
      onError: reportFailure,
      // **The version the agent sees** ✓ — **the one of this application** ✓
      // (`app.getVersion()` ✓ — the packaged metadata ✓) → **not a copy of it
      // in the code** ✓ (a copy drifts ✓ and the agent believes the old one ✓).
      version: app.getVersion(),
      // Host dependencies of the read-side tools ✓ (see `src/main/mcp/host.ts` ✓)
      host: buildMcpHost({
        listProfiles: () => listProfiles(),
        runtime,
        terminal,
        cards: cards.registry,
        cardLog: cards.log,
        // The layout is the same ledger ✓ — shared with the card side ✓ (no second set ✓)
        layoutGet: () => cards.layoutGet(),
        layoutSet: (state) => cards.layoutSet(state),
        // Installing and uninstalling cards ✓ (contract §2.3 ✓)
        cardsRoot: cardRootsDir(),
        // Builtin card ids ✓ — taken only from the builtin directory ✓
        // (cards from the user directory can be uninstalled ✓ — those are the
        // 'things the user installed' ✓)
        builtinCardIds: listCardDirs([{ dir: builtinCardsDir(app.getAppPath()), kind: 'builtin' }]).map(
          (c) => c.cardId,
        ),
        // The agent's action execution ✓ — the same executor ✓ (the card side uses the same one ✓ — the seven-step chain exists in exactly one place ✓)
        agentActions: {
          packId: runtime.packId ?? '',
          // The same value the executor uses ✓ (taken from one place ✓) —
          // if the two differ the credential can never be consumed ✗ (the
          // symptom is 'a person clicked and nothing happened' ✗)
          packIdOf: () => runtime.packId ?? '',
          contractVersion: 'devboard/v1',
          // Which board is the board currently in use ✓ (the credential must be bound to it ✓ — contract `spec/04` §2.4.1 item six ✓)
          deviceKey: () => runtime.currentDeviceKey ?? '',
          hasExitCode: runtime.hasExitCode,
          runTransaction: (fn) => runtime.runTransaction(fn),
          readTag: (tag) => runtime.sampleTag(tag),
          audit: (row) => actionAudit.append(row),
          actions: () => runtime.actionDefs,
          // **The gate of the agent side** ✓ (the same store the settings page
          // writes ✓ — **one book** ✓)
          permissions,
        },
      }),
    });
    const started = await startMcpHttp({
      mcp,
      token: mcpToken,
      host: '127.0.0.1',
      // 0 = let the OS assign it ✓ (avoids a second instance colliding on the port ✓ — contract §7.2 ✓)
      port: 0,
    });
    mcpHttp = started;
    writeDiscoveryFile(mcpDiscoveryPath, {
      apiVersion: 'devboard/v1',
      transport: 'http',
      host: '127.0.0.1',
      port: started.port,
      pid: process.pid,
      token: mcpToken,
      cards_dir: cardRootsDir(),
      started_at: new Date().toISOString(),
    });
  } catch (err) {
    // Failing to start must not block the app ✓ (the MCP server is for agents ✓ — if it breaks, the GUI still works ✓)
    console.error(`[MCP] the server does not come up: ${err instanceof Error ? err.message : String(err)}`);
  }
}

function stopMcpServer(): void {
  // The discovery file is deleted first ✓ (no discovery file pointing at a dead process ✓ — contract §7.2 ✓)
  removeDiscoveryFile(mcpDiscoveryPath);
  void mcpHttp?.close();
  mcpHttp = undefined;
}

/** The shell theme; the card protocol injects the matching tokens. */
let shellTheme: 'dark' | 'light' = 'dark';

const cards = createCardWiring({
  roots: cardRoots,
  runtime: {
    readings: () => runtime.readings(),
    subscribe: (cb) => runtime.subscribe(cb),
  },
  broadcast: (channel, ...args) => broadcast(channel, ...args),
  // → **A card whose host call threw** ✓ → it is not an invoke that fails
  //   ✗ (the card gets its own answer ✓) → without this the failure would
  //   reach nobody ✗.
  onError: reportFailure,
  currentConnectionId: () => runtime.status.profileId ?? null,
  // → **The view of the current board pack** ✓ (the seed candidates ✓ ·
  //   `unsupportedTags` of the card list ✓ · the unsupported patterns of
  //   `degradation()` ✓) — `null` = no board connected ✓ (nothing judged ✓).
  packView: () => runtime.packView,
  connectionInfo: (connectionId) => {
    const profile = listProfiles().find((p) => p.id === connectionId);
    if (profile === undefined) return null;
    return { label: profile.label, transport: profile.transport };
  },
  /** Workflow ids already declared on the host (rule 14 ✓) — not wired up means null (offline) ✓ */
  availableWorkflows: () => workflowRegistry.list().map((w) => w.id),
  // Action ids from the board pack ✓ (rule 5 ✓) — null means offline ✓
  // → Same yardstick as the MCP `validate_card` ✓ (fixed 2026-11-19 ✓)
  availableActions: () => runtime.packView?.actions ?? null,
  permsFor: (cardId) => {
    const card = cards.registry.cards().find((c) => c.cardId === cardId);
    const declared = {
      read: card?.manifest.permissions.read ?? [],
      write: card?.manifest.permissions.write ?? [],
      workflows: card?.manifest.permissions.workflows ?? [],
    };
    // Effective permission = declaration ✓ (contract §2.4 ✓ ·
    // implementation decision record ADR-D46 ✓)
    // → There is no second record of 'who granted this' any more ✓ (the
    //   board pack decides ✓ · a click is consent ✓)
    return {
      read: declared.read,
      write: declared.write,
      workflows: declared.workflows ?? [],
    };
  },
  /**
   * The workflow side of each card (plan 7 ✓).
   *
   * → One set per card ✓ (authorization is per card ✓).
   * → What is returned to the card is a reduced projection ✓ (contract `05`
   *   §8·B·B5 ✓ — V3-M7 is closed off here ✓).
   */
  workflowsFor: (cardId) => ({
    list: () => workflowService.list(),
    run: (id: string, inputs: Record<string, unknown>) => {
      try {
        // The permission area (implementation decision record ADR-D47 ✓): that
        // one switch in settings ✓
        // → A card triggering a workflow is allowed by default ✓ (that switch
        //   is the gate ✓)
        if (!permissions.allows('card', `workflow:${id}`)) {
          return { ok: false, reason: 'denied' };
        }
        // → This is the whole gate ✓ (the session layer checks the card-level
        //   declaration ✓; there is no second approval ledger ✓ — the
        //   existence of a workflow pack is the explanation ✓ ·
        //   implementation decision record ADR-D48 ✓).
        const { runId } = workflowService.start(id, inputs);
        return { ok: true, runId };
      } catch (err) {
        // Closed reason codes ✓ (host-side wording must not leak to the card — it contains paths ✓)
        return { ok: false, reason: workflowReasonOf(err) };
      }
    },
    status: (runId: string) => {
      try {
        const status = workflowService.status(runId);
        // Ownership check ✓: does this card have permission for this workflow ✓
        // (contract §7.7: 'same as above' = this id is in
        // `permissions.workflows` ✓)
        const allowed =
          cards.registry
            .cards()
            .find((c) => c.cardId === cardId)?.manifest.permissions.workflows ?? [];
        if (!allowed.includes(status.workflowId)) {
          return { ok: false, reason: 'denied' };
        }
        return { ok: true, ...projectRunStatus(status) };
      } catch (err) {
        return { ok: false, reason: workflowReasonOf(err) };
      }
    },
  }),
  bootLogFor: () => ({
    capture: async () => {
      if (!permissions.allows('card', 'workflow:boot-log.capture')) {
        return { ok: false, reason: 'denied' };
      }
      try {
        return narrowBootLog(await bootLogCapture.capture());
      } catch (err) {
        // → **The code decides** ✓ (the text never does ✗ — the design
        //   record §11 ✓) → the boot-log layer raises the codes ✓
        //   (`device_absent` ✓ `SERIAL_PORT_NOT_FOUND` ✓ `CONN_BUSY` ✓) →
        //   the card still gets its **own vocabulary** ✓ (the contract of
        //   the card API does not change ✓).
        const code = err instanceof AppError ? err.code : undefined;
        const reason =
          code === 'PORT_BUSY' || code === 'CONN_BUSY'
            ? 'serial_busy'
            : code === 'SERIAL_PORT_NOT_FOUND'
              ? 'serial_not_configured'
              : code === 'device_absent'
                ? 'board_not_connected'
                : 'boot_log_failed';
        return { ok: false, reason };
      }
    },
    latest: async () => {
      if (!permissions.allows('card', 'workflow:boot-log.capture')) {
        return { ok: false, reason: 'denied' };
      }
      const latest = await bootLogCapture.latest();
      return latest === null ? null : narrowBootLog(latest);
    },
  }),
  actionsFor: (cardId) => ({
    invoke: async (actionId: string, params: Record<string, unknown>) => {
      const action = runtime.actionDef(actionId);
      if (action === undefined) {
        return { ok: false, reason: 'not_found', actionId };
      }
      // The permission area (implementation decision record ADR-D47 ✓): cards
      // writing to the board are forbidden by default ✓
      // → Whoever needs to write to the board turns that switch on in
      //   settings ✓ (once ✓ · no more pop-ups ✓)
      if (!permissions.allows('card', `action:${actionId}`)) {
        return { ok: false, reason: 'denied', actionId };
      }
      return invokeAction(action, params, {
        packId: runtime.packId ?? '',
        contractVersion: 'devboard/v1',
        // Which board is the board currently in use ✓ (the credential must be bound to it ✓ — contract `spec/04` §2.4.1 item six ✓)
        deviceKey: () => runtime.currentDeviceKey ?? '',
        hasExitCode: runtime.hasExitCode,
        // Execution and readback happen in the same exclusive transaction (spec decision SPEC-D22)
        runTransaction: (fn) => runtime.runTransaction(fn),
        readTag: (tag) => runtime.sampleTag(tag),
        granted: () => grantedFor(cardId),
        audit: (row) => actionAudit.append(row),
        actor: `card:${cardId}`,
      });
    },
  }),
  // Storage is not in the card root directories — fs.watch watches them, and every write triggers a hot refresh (a loop)
  storageDir: cardStorageDir(),
  // The layout is the host's ledger (which card sits in which cell) → it lands in the user data directory
  layoutFile: join(userDataDir(), 'layout.json'),
  shellDir: join(__dirname, '../renderer'),
  shellCsp: SHELL_CSP,
  theme: () => shellTheme,
});

cards.refresh();
watchCardRoots(cardRoots, () => {
  cards.refresh();
  broadcast(IPC.cardsChanged);
});

handle(IPC.cardsList, () => cards.list());
handle(IPC.cardsHello, (instanceId) => {
  const id = String(instanceId);
  const cardId = cards.registry.cardOfInstance(id);
  if (cardId === null) {
    throw makeError('PACK_INVALID', `card instance not registered: ${id}`);
  }
  // v1 has only one connection context (contract §7.8: injected by the host)
  cards.sessions.open(id, cardId, runtime.status.profileId ?? null);
  return undefined;
});
handle(IPC.cardsRequest, (req) => cards.handleRequest(req as CardRequest));

handle(IPC.layoutGet, () => cards.layoutGet());
handle(IPC.layoutSet, (state) => {
  cards.layoutSet(state as LayoutState);
  return undefined;
});
// → **The default workbench again, on demand** ✓ (decision D15 ✓) — the
//   reset returns the state that was written ✓.
handle(IPC.layoutResetDefault, () => cards.layoutResetDefault());
/**
 * The unified permission area (settings page ✓ · implementation decision
 * record ADR-D47 ✓).
 *
 * → Lists every operation plus who may use it ✓
 * → Changes one entry ✓ (idempotent ✓)
 */
/**
 * Workflow runs on the host side (contract `05` §8·A ✓).
 *
 * → Only the host can cancel ✓ (A4 ✓) → so this pair of channels exists
 *   only on the host side ✓ (there is no `workflows.cancel` in the card API ✓
 *   · and none in MCP either ✓)
 * → What the card sees is a reduced projection ✓ (`cards/workflow-view.ts` ✓)
 */
handle(IPC.workflowsRecent, () => workflowService.recent().map(toHostRun));
handle(IPC.workflowsCancel, (runId) => workflowService.cancel(String(runId)));

/**
 * The board connection wizard ✓ — host-only ✓ (neither cards nor agents can
 * reach it ✓).
 *
 * → A person takes part in exactly one step ✓ (choosing the serial port and
 *   the baud rate ✓) → everything else is automatic ✓.
 * → It writes to the user's directories ✓ (the connection profile ✓ + the
 *   board pack ✓) → so it is host-only ✓.
 */
handle(IPC.wizardRun, async (input) => {
  const result = await runWizardForHost(
    {
      port: String((input as { port?: unknown }).port ?? ''),
      baudrate: Number((input as { baudrate?: unknown }).baudrate ?? 115200),
      boardName: String((input as { boardName?: unknown }).boardName ?? ''),
      transport:
        (input as { transport?: unknown }).transport === 'adb' ? 'adb' : 'serial',
    },
    {
      appRoot: app.getAppPath(),
      userProfilesDir: userProfilesDir(),
      userBoardsDir: userBoardsDir(),
      userDataDir: userDataDir(),
      // → The wizard opens its own connection ✓ → it has to find the same
      //   adb ✓ (the one that ships with the application ✓).
      bundledAdbDir,
    },
  );
  // → **The wizard returns its outcome** ✓ → the invoke does **not** fail ✓
  //   → without this the failure would never reach the log ✗ → and the
  //   pop-up would only learn about it from the renderer ✓ (half of the
  //   record ✗).
  if (!result.ok) {
    reportFailure({
      code: result.code ?? 'UNCLASSIFIED',
      message: result.message,
      retryable: false,
      at: Date.now(),
      detail: { source: 'generic', kind: result.kind },
    });
  } else {
    // → **The board the person just added becomes the board in use** ✓ —
    //   `result.boardId` is the `device_key` ✓ → the same "select board"
    //   path as the picker ✓ (`selectBoard` ✓):
    //   → Already current → nothing happens ✓ (the reuse branch of
    //     `selectDevice` ✓ — no pointless reconnect ✓).
    //   → The sampling cannot start on it → the person is told through the
    //     **one exit** ✓ (`reportFailure` ✓) and the wizard still answers
    //     "added" ✓ — the board **is** on the disk ✓ (a rejected invoke would
    //     say "failed to start" about it ✗ → the wizard would be run again ✗
    //     → the board would be added twice ✗ — see `wizard/land.ts` ✓).
    if (result.boardId !== undefined) {
      await landAddedBoard(result.boardId, {
        selectBoard: (deviceKey) => selectBoard(deviceKey),
        reportFailure,
        toPayload: toAppErrorPayload,
      });
    }
    // → **The default workbench is seeded once** ✓ (a first-use wizard run
    //   is exactly the "no layout file yet" case ✓ — decision D15 ✓; when it
    //   seeded, `ensureLayoutSeeded` announced it ✓).
    ensureLayoutSeeded();
    // → **An installed board is a mutation of the connection list** ✓ (the
    //   wizard writes its own profile ✓) → the renderer hears about it ✓
    //   (finding N1 ✓ — the walkthrough only saw the list refresh because the
    //   wizard happened to trigger it ✓). **After** the board is selected and
    //   the seed is written ✓ — the re-read then sees the final state ✓.
    notifyConnectionsChanged('wizard');
  }
  return result;
});

handle(IPC.permissionsList, () => {
  const operations = permissionOperations();
  permissions.setKnown(operations);
  return permissions.rows(operations);
});
handle(IPC.permissionsSet, (actor, op, allowed) => {
  const key = String(op);
  // An operation that does not exist must not be settable ✓ (otherwise the ledger accumulates junk keys nobody can see ✓)
  if (!permissions.knows(key)) {
    throw makeError('IPC_INVALID_PAYLOAD', `no such operation: ${key}`);
  }
  permissions.set(String(actor) as PermissionActor, key, Boolean(allowed));
});

handle(IPC.themeSet, (theme) => {
  // The renderer remounts the card frames after switching, so the next
  // `cockpit://` response carries the new tokens (contract §6.2).
  shellTheme = theme === 'light' ? 'light' : 'dark';
  // The native window buttons sit on top of the canvas; recolour them too so
  // the top edge stays one surface in both themes.
  if (process.platform !== 'darwin') {
    for (const win of BrowserWindow.getAllWindows()) {
      win.setTitleBarOverlay(titleBarOverlay(shellTheme));
    }
  }
  return undefined;
});

/**
 * A card's CSP violation → its runtime log.
 *
 * The promise of contract §6.1: 'a browser CSP violation is recorded in the
 * card's runtime log, so an agent can see that this card tried to reach the
 * network'.
 *
 * Why not `console-message` (measured on Electron 34.5.8): for `connect-src` /
 * `script-src` violations that event's `sourceId` is an empty string → the
 * violation cannot be attributed to a card → exactly the 'tried to reach the
 * network' cases go uncaught.
 * → Instead the `securitypolicyviolation` event of the card document is used
 * (the listener the host injects, `__host/csp.js`) → attribution is exact by
 * construction.
 */
handle(IPC.cardsCsp, (instanceId, detail) => {
  const id = String(instanceId);
  const violation = parseCardCspViolation(detail);
  if (violation === null) return undefined;
  cards.captureCspViolation({
    message: cspViolationMessage(violation),
    sourceUrl: `cockpit://card/${id}/`,
  });
  return undefined;
});

/**
 * Pick a connection profile that can be sampled and start the runtime with it.
 *
 * Try them one by one: the board may be on adb or on a serial port — the
 * first one that cannot connect (no board plugged into adb, the serial port
 * occupied) is not a failure, just move on to the next. If none works, go
 * through another round following the backoff schedule (a board plugged in
 * later must not leave the panels permanently empty).
 *
 * → **The fake board is not a candidate** ✓ — it is **synthetic data** ✓ →
 *   it must never take the role of a real board ✓ (it always connects ✓ →
 *   it wins the race ✓ → the runtime samples synthetic data ✓ and the
 *   interface shows the fake board as the board it is on ✗ — found on
 *   2026-11-21 ✓).
 *   → **Unless the fake board is the only one there is** ✓
 *   (`COCKPIT_FAKE=only` ✓) → then it is what the person asked for ✓.
 */
async function startTagRuntime(): Promise<void> {
  const fakeIds = new Set(fakeProfileIds(process.env));
  // → **In the "only" mode the fake board is what the person asked for** ✓ →
  //   it is the candidate then ✓ (and the only one ✓).
  const exclude = FAKE_MODE === 'only' ? [] : [...fakeIds];
  // → **A connection that carries an open terminal is tried last** ✓ (a
  //   serial port carries one thing at a time ✓ → that candidate cannot be
  //   opened anyway ✓ → the early rounds go to the ones that may work ✓).
  const candidates = pickCandidates(listProfiles(), {
    exclude,
    last: terminal.liveProfileIds(),
  });
  if (candidates.length === 0) {
    // No connection with a board pack: the panels will show 'no connection with a board pack'
    return;
  }
  // → **Which connection the runtime is on** is part of the connection list ✓
  //   (`current` ✓) → when the start changes it, the event goes out ✓
  //   (finding N1 ✓ — a board that connects during the retry backoff used to
  //   stay invisible to the picker ✗).
  const beforeProfileId = runtime.status.profileId ?? null;
  await startWithRetry(runtime, candidates);
  const afterProfileId = runtime.status.profileId ?? null;
  if (afterProfileId !== null && afterProfileId !== beforeProfileId) {
    notifyConnectionsChanged('runtime');
  }
  // → **The default workbench is seeded once the runtime samples** ✓ (the
  //   first connect gives a laid-out workbench ✓ — decision D15 ✓; the event
  //   goes out from inside `ensureLayoutSeeded` ✓ **after** the file is
  //   written ✓).
  ensureLayoutSeeded();
  // Rescan the cards once after connecting (or after the tries are over) ✓
  // (fixed 2026-11-19 ✓)
  //
  // → Cards are validated at startup ✓ → at that moment the board is not
  //   connected yet ✓ → rule 5 says the action is 'unverified' ✓ → the card
  //   stays 'degraded' ⚠️
  // → Rescanning after connecting ✓ makes the warning withdraw itself ✓
  //   (instead of relying on a restart ✓)
  cards.refresh();
}

/**
 * Register an invoke channel.
 *
 * The main process does not throw, it returns `{ok, error}`: Electron wraps
 * an error thrown in the main process as
 * `Error invoking remote method 'x': <original error>`.
 * If the original error is a plain object, `String(error)` is
 * `[object Object]` — the user sees `[object Object]` in the interface, and
 * the sentence 'the serial port COM3 is occupied' never reaches their eyes.
 *
 * So the error is flattened here into `{code, message, retryable, detail}`,
 * and the preload turns it back into an exception carrying the error code and
 * throws it to the renderer.
 */
function handle<T>(channel: IpcChannel, fn: (...args: unknown[]) => T | Promise<T>): void {
  ipcMain.handle(channel, async (_e, ...args: unknown[]): Promise<IpcResult<T>> => {
    try {
      return { ok: true, value: await fn(...args) };
    } catch (err) {
      const error = toAppErrorPayload(err);
      // → **Every failure that comes back through an invoke lands in the
      //   log** ✓ (this is the one convergence point ✓) → the interface
      //   gets it through the failed result ✓ → it is **not** pushed again
      //   ✓ (it would show up twice ✓).
      errorLog.record(error);
      return { ok: false, error };
    }
  });
}

handle(IPC.terminalOpen, (profileId) => terminal.open(String(profileId)));

/**
 * These two are channels without a return value (ipcMain.on): a thrown
 * exception has nobody to catch it and turns into an uncaught exception that
 * takes the main process down. So it is caught here and logged.
 *
 * Key presses are fire-and-forget — waiting for a round trip on every key
 * would make the terminal unusable.
 */
ipcMain.on(IPC.terminalWrite, (_e, sessionId: string, data: string) =>
  guard('terminalWrite', () => terminal.write(sessionId, data)),
);
ipcMain.on(IPC.terminalResize, (_e, sessionId: string, cols: number, rows: number) =>
  guard('terminalResize', () => terminal.resize(sessionId, cols, rows)),
);

// Closing a session goes through invoke: if it cannot be closed (the serial port is still occupied) the user has to be told, not just the console
handle(IPC.terminalClose, (sessionId) => terminal.close(String(sessionId)));

/** Wraps a call that may throw. The exception is only logged, it must not crash the main process. */
function guard(what: string, fn: () => void): void {
  try {
    fn();
  } catch (err) {
    console.error(`[${what}] ${err instanceof Error ? err.message : String(err)}`);
  }
}

// ── The board setup (the values of this machine ✓) ──────────────────────
/**
 * **What does this machine see of the board?** ✓
 *
 * → It only looks ✓ — **nothing is written** ✓.
 * → The adb devices ✓ · the model the board reports ✓ · the address it
 *   reports about itself ✓ · the serial ports ✓ (**and which one answers**
 *   ✓ — that is the only honest way to tell the console from a device that
 *   happens to have a COM port ✓).
 * → **The board pack** the model belongs to ✓ (the pack is the authority on
 *   what its board calls itself ✓).
 */
handle(IPC.boardDetect, async () => {
  // → **The adb of this machine** ✓ — the best candidate of the chain ✓
  //   (the ADB layer reports `ADB_TOOL_MISSING` when it cannot be run ✓
  //   → the serial ports of this machine are still listed ✓ → the wizard
  //   can still work over the serial line ✓).
  const adbPath = (await adbResolution()).path;
  const devices = await listAdbDevices({ adbPath });
  const ready = devices.filter((device) => device.state === 'device');
  const serial = ready.length === 1 ? (ready[0]?.serial ?? null) : null;
  const model = serial === null ? null : await readBoardModel(serial, { adbPath });
  const address = serial === null ? null : await readBoardIPv4(serial, { adbPath });

  // → The ports of this machine ✓ (the native module may be missing ✓ → then
  //   there are simply no ports to offer ✓).
  // → **All three truths travel** ✓ (answered ✓ · silent ✓ · busy ✓ — the
  //   handler used to keep only the answering ones ✗ → a busy port (held by
  //   this application's own sampling ✓ or by another program ✓) looked like
  //   a port that does not exist ✗ — the pure mapping is `portStatesOf` ✓).
  let ports: { path: string; state: 'answered' | 'silent' | 'busy' }[] = [];
  try {
    const all = await listHostPorts();
    const probing = await probeSerialPorts(all, 1500000, hostPortProbe, 600);
    ports = portStatesOf(all, probing);
  } catch (err) {
    console.warn(`[board] the serial ports cannot be listed: ${err instanceof Error ? err.message : String(err)}`);
  }

  const packs = listPacksIn([join(app.getAppPath(), 'profiles', 'boards'), userBoardsDir()]);
  const boardPack = model === null ? null : (packs.find((pack) => matchPack(pack, model))?.id ?? null);

  // → **The private keys of this machine** ✓ (the credential is a
  //   machine-specific value ✓ → the person says which one it is ✓).
  const sshKeys = readSshRecords(homedir()).keys.map((path) => ({
    path,
    name: basename(path),
  }));
  return { adbDevices: devices, model, address, ports, boardPack, sshKeys };
});

/**
 * **Write the values the person confirmed** ✓.
 *
 * → Into the **user directory** ✓ (the built-in profiles stay read-only ✓)
 *   → the user's copy wins ✓ (`profiles/loader.ts` ✓).
 * → **It replaces** ✓ — this is the person saying "this is my board" ✓ (the
 *   automatic repair never overwrites ✓).
 * → **Only the connections of that board pack** ✓ (the values belong to one
 *   board ✓ — the guest machine keeps its own address ✓).
 * → **The fake board is not written** ✓ (AGENTS.md §8 ✓ — the loop used to
 *   carry it too ✗ and its profile landed on disk with the real board's
 *   address ✗, found on 2026-12-05 ✓) → the rules live in
 *   `board/apply.ts` ✓ so they can be unit tested ✓.
 * → **A save announces itself** ✓ (`connections:changed` ✓ — finding N1 ✓).
 */
handle(IPC.boardApply, async (raw) => {
  const values = parseBoardValues(raw);
  const result = applyBoardValuesToProfiles(listProfiles(), values, {
    persist: (profile) => persistProfile(profile, userProfilesDir(), { overwrite: true }),
    onChange: () => notifyConnectionsChanged('settings'),
  });
  console.log(`[board] the confirmed values were written: ${result.written.join(', ') || '(none)'}`);
  return result;
});

// ── File transfer ───────────────────────────────────────────────
handle(IPC.connectionsList, () => {
  const builtinKeys = new Set(
    loadProfiles({
      builtinDir: builtinProfilesDir(app.getAppPath()),
      warn: () => undefined,
    }).map(deviceKeyOf),
  );
  const fakeIds = new Set(fakeProfileIds());
  return listProfiles().map((p) => {
    const key = deviceKeyOf(p);
    return {
      id: p.id,
      label: p.label,
      transport: p.transport,
      boardPack: p.board_pack ?? null,
      deviceKey: key,
      current: runtime.status.profileId === p.id,
      deletable: !builtinKeys.has(key) && !fakeIds.has(p.id),
      // → **The fake board says what it is** ✓ (synthetic data ✓ — AGENTS.md
      //   §8 ✓) → the renderer labels every screen it appears on ✓ (one
      //   source: `fakeProfileIds` ✓ — no second literal of the id ✗).
      synthetic: fakeIds.has(p.id),
      // → **Where the connection points** ✓ (serial → the port ✓ · adb → the
      //   serial ✓ · ssh → the host ✓ · local → "" ✓) — the published
      //   profiles carry placeholders ✓ → the person sees what was actually
      //   detected ✓ (one computation: `connectionTarget` ✓).
      target: connectionTarget(p.transport, p.options),
      capabilities: capabilitiesFor(p),
    };
  });
});

handle(IPC.devicesDelete, (deviceKey) => {
  const key = String(deviceKey);
  const userProfiles = loadProfiles({
    builtinDir: userProfilesDir(),
    warn: () => undefined,
  });
  const deletingIds = userProfiles
    .filter((profile) => deviceKeyOf(profile) === key)
    .map((profile) => profile.id);
  const live = terminal.liveProfileIds().filter((id) => deletingIds.includes(id));
  if (live.length > 0) {
    throw makeError(
      'IPC_INVALID_PAYLOAD',
      `close the terminal sessions of this board first: ${live.join(', ')}`,
    );
  }

  const currentBefore = runtime.status.profileId ?? null;
  const result = removeUserBoard({
    deviceKey: key,
    builtinProfilesDir: builtinProfilesDir(app.getAppPath()),
    userProfilesDir: userProfilesDir(),
    userBoardsDir: userBoardsDir(),
  });
  if (currentBefore !== null && deletingIds.includes(currentBefore)) {
    runtime.stop();
    cards.layoutRebind(currentBefore, null);
  }
  // → **A removal is a mutation of the connection list** ✓ → the renderer
  //   hears about it ✓ (finding N1 ✓).
  notifyConnectionsChanged('delete');
  console.log(`[board] removed ${key}: ${result.removedProfiles.join(', ')}`);
  return result;
});

/**
 * Switch to a given board ✓ (the interface's 'select board' ✓ — contract
 * `spec/02` §10.2 ✓).
 *
 * → The interface only lists boards ✓ → which connection to use is the
 *   host's choice ✓ (`profiles/device-select.ts` ✓)
 * → If it cannot connect, it reports an error ✓ — it never silently swaps in
 *   another board ✗ (that would be 'silently doing something else' ✗ — the
 *   user picked A and something else is actually connected ✗).
 * → Already on that board → no reconnect ✓ (a pointless reconnect drops the
 *   readings ✗).
 */
handle(IPC.devicesSelect, async (deviceKey) => {
  // → **The one "use this board" path** ✓ (the connection is the host's
  //   choice ✓ · a failure throws ✓ · the cells follow ✓ · the event goes
  //   out ✓ — see `selectBoard` ✓).
  await selectBoard(String(deviceKey));
});

/**
 * **The sampling pauses on purpose** ✓ (a serial line carries one thing at a
 * time ✓ — the terminal the person wants to open needs the port ✓).
 *
 * → `runtime.pause()` keeps the board ✓ (`profileId` stays ✓ · the state
 *   becomes `paused` ✓) and closes the connection ✓.
 * → **The pause is a mutation of what the connection list says** ✓ (the
 *   current connection is no longer sampled ✓) → the event goes out ✓.
 */
handle(IPC.runtimePause, async () => {
  await runtime.pause();
  notifyConnectionsChanged('runtime');
  return undefined;
});

/**
 * **The sampling of the current board is restarted** ✓ — through the **same
 * code path as `devicesSelect`** ✓ (the host picks the connection ✓ · a
 * failure throws ✓ · the seed ✓ · the event ✓).
 *
 * → `exceptProfileId` (when given) is tried **last** ✓ — the terminal the
 *   person just opened sits on it ✓ (a serial port carries one thing at a
 *   time ✓) → the resume prefers every other connection of the same board ✓.
 * → **Connections that carry an open terminal session are also tried last**
 *   ✓ (the runtime cannot open them anyway ✓) — the same rule as the
 *   start-up ✓.
 * → Nothing works → it throws ✓ (never silently staying paused ✗ — the
 *   person clicked "resume" and has to see why it did not ✓).
 */
handle(IPC.runtimeResume, async (exceptProfileId) => {
  const deviceKey = runtime.currentDeviceKey;
  if (deviceKey === undefined) {
    throw makeError('IPC_INVALID_PAYLOAD', 'no board is current — there is nothing to resume');
  }
  const except =
    typeof exceptProfileId === 'string' && exceptProfileId.length > 0 ? exceptProfileId : null;
  await selectBoard(deviceKey, {
    avoidProfileIds: [
      ...(except === null ? [] : [except]),
      // → **The profiles with an open terminal session** ✓ (the same rule as
      //   the start-up candidate order ✓).
      ...terminal.liveProfileIds(),
    ],
  });
  return undefined;
});

handle(IPC.filesEndpoint, async () => {
  const handle = await fileEndpoint.ensure();
  // → The endpoint's connection lives in the same table as the sessions' ✓
  //   (the transfer looks it up by id ✓).
  connections.set(handle.id, handle.connection);
  return {
    id: handle.id,
    profileId: handle.profile.id,
    label: handle.profile.label,
    transport: handle.profile.transport,
    capabilities: handle.connection.capabilities(),
  };
});

handle(IPC.filesList, (connectionId, remotePath) =>
  transfer.list(String(connectionId), String(remotePath)),
);

handle(IPC.filesPush, (connectionId, localPath, remotePath) => {
  const remote = String(remotePath);
  return transfer.push(String(connectionId), String(localPath), remote).then(() => ({
    remotePath: remote,
  }));
});

handle(IPC.filesPull, (connectionId, remotePath, localPath) => {
  // The host decides the local install location.
  // The renderer only knows the remote path, not where on the host it
  // should go; earlier the renderer passed an empty string while the host
  // comment said 'use the default install location', and that 'default
  // install location' did not exist at all — so the download button always
  // failed.
  const target = localPath
    ? String(localPath)
    : uniqueDownloadPath(app.getPath('downloads'), String(remotePath), existsSync);
  return transfer.pull(String(connectionId), String(remotePath), target).then(() => ({
    localPath: target,
  }));
});

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    width: 1200,
    height: 800,
    // The shell draws its own top edge and the native title text is gone:
    // only the system window controls float over the canvas (see visual.css
    // `.window-drag`). The menu is removed in `whenReady`.
    titleBarStyle: 'hidden',
    titleBarOverlay: titleBarOverlay(shellTheme),
    webPreferences: {
      // The preload's file name is not arbitrary: it matches what
      // electron-vite produces (`src/shared/build-layout.ts` is the single
      // source for it), and the self-check script at the end of
      // `npm run build` verifies that the file really exists.
      preload: join(__dirname, '../preload', PRELOAD_FILE),
      contextIsolation: true,
      nodeIntegration: false,
      // The renderer loads untrusted cards (the CSP no-network rule of
      // contract §6.1), so the sandbox is the last line of defence — it must
      // not be turned off in order to use an ESM preload.
      // An ESM preload needs `sandbox: false`, so preloads are always built
      // as CommonJS.
      sandbox: true,
    },
  });

  const devUrl = process.env.ELECTRON_RENDERER_URL;
  if (devUrl) {
    void win.loadURL(devUrl);
  } else {
    // The production shell also goes through `cockpit://app/` — the `'self'` source on `file://` matches nothing at all
    void win.loadURL('cockpit://app/index.html');
  }

  // Dragging a file into the window makes Electron navigate to that file by
  // default — the whole window is replaced by the file's content and the
  // application looks like it has crashed.
  // Block it; drag and drop is handled by the renderer's file browser.
  win.webContents.on('will-navigate', (event, url) => {
    const current = win.webContents.getURL();
    if (url !== current) event.preventDefault();
  });
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));

  return win;
}

app.whenReady().then(async () => {
  // No File/Edit/View… strip under the title bar: the shell is the menu.
  Menu.setApplicationMenu(null);

  // → **The fake board's profile is never on disk** ✓ (AGENTS.md §8 ✓) → a
  //   leftover (`profiles/targets/fake-board.json` — the settings save once
  //   wrote it ✗, found on 2026-12-05 ✓) is removed here ✓, before the
  //   renderer reads the list ✓ — with `COCKPIT_FAKE=off` the loader would
  //   otherwise still list the synthetic board ✗.
  removeLeftoverFakeProfiles(userProfilesDir());

  // The `cockpit://` handler (cards + shell)
  protocol.handle('cockpit', (request) => cards.protocol(request));

  // ⚠️ The fake device (only in debug builds)
  // A failure to load must not stop the app from starting — the fake device is
  // debugging scaffolding; if it breaks, the only consequence should be one
  // fewer board for the person debugging, not an application that will not
  // open.
  await loadFakeDevice().catch((err: unknown) => {
    console.error(`[FAKE] the fake device failed to load: ${err instanceof Error ? err.message : String(err)}`);
  });

  createWindow();

  // The MCP server (does not block the window from coming up ✓ — it is for agents ✓)
  void startMcpServer();

  // The readings runtime: it does not block the window from coming up —
  // failing to connect is normal (no board plugged in, the port occupied), and
  // the panels will show why.
  void startTagRuntime();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// The discovery file is deleted on quit ✓ (no discovery file pointing at a dead process ✓ — contract §7.2 ✓)
app.on('will-quit', () => {
  stopMcpServer();
});
