import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { ensureAdbServer } from './adb-server';
import { runProcess } from './spawn';
import type { ErrorDetail } from '../../shared/errors';
import type { Settings } from './settings';

/**
 * The resolver of the adb executable.
 *
 * ── Why this is a file of its own ──
 *
 * → The resolver **runs a process** ✓ → it cannot be a synchronous function
 *   any more ✓ (the design record §2.1 item 3 ✓ — a synchronous child
 *   process would block the start of the main process ✗).
 * → The rules of the chain (the order · the verdicts · the trace) belong
 *   together ✓ — they are one table ✗ not two ✓.
 *
 * ── The order of the chain (the design record §6.2 — it is written down
 *    there, it is not a decision of this file) ──
 *
 * ```
 * 1. the user's configuration      settings.hostTools.adb
 * 2. the usual install locations   Downloads\platform-tools,
 *                                  Downloads\platform-tools_r*\platform-tools,
 *                                  %LOCALAPPDATA%\Android\Sdk\platform-tools
 * 3. the bundled copy              <resources|appPath>/platform-tools/adb.exe
 * 4. PATH                          'adb'
 * ```
 *
 * ── "Can it run" = **really run it** ──
 *
 * → The old resolver asked `existsSync` ✓ → **a path that exists is not an
 *   adb that runs** ✗ → an old version, a missing `AdbWinApi.dll` or an
 *   anti-virus that blocks the file **won the race** ✗ → the fallback to the
 *   bundled copy **never happened** ✗ → the user saw "the board is not
 *   there" while the tool was the problem ✗.
 * → So every candidate is **run** ✓ (`adb version` ✓) → a candidate that does
 *   not run is rejected ✓ and the chain moves on ✓.
 *
 * ── The chain leaves a trace ──
 *
 * → Every candidate and **why it was rejected** go into the detail ✓ →
 *   otherwise "the user configured an adb and the application quietly used
 *   the bundled one" is invisible to the agent ✗ (the design record §6.2 ✓).
 */

/** Where the adb that was chosen comes from */
export type AdbSource = 'configured' | 'common' | 'bundled' | 'path';

/** What happened to one candidate of the chain */
export interface AdbChainEntry {
  /** The candidate itself (the bare name `adb` for the PATH) */
  path: string;
  /** Which hop of the chain it is */
  source: AdbSource;
  /** `accepted` = it ran · `missing` = the file is not there · `not-runnable` = it did not run */
  verdict: 'accepted' | 'missing' | 'not-runnable';
  /** Why it was rejected — the verbatim output of the probe */
  detail?: string;
}

/** The outcome of the resolution */
export interface AdbResolution {
  /** The adb to use (`'adb'` = it is on the PATH) */
  path: string;
  /** Which hop of the chain won */
  source: AdbSource;
  /** false when every candidate was rejected */
  usable: boolean;
  /** Every candidate that was looked at, and why it was rejected */
  chain: AdbChainEntry[];
}

/** What the probe reports about one candidate */
export interface AdbProbeResult {
  /** Did the adb run? */
  ok: boolean;
  /** The verbatim output of the probe (the version banner, or the raw error) */
  output?: string;
}

/**
 * The probe: **run the candidate and report whether it works**.
 *
 * → It is **injectable** ✓ → the tests do not need a real adb ✓ (and a
 *   test that needs the hardware is a test that cannot run in CI ✗).
 */
export type AdbProbe = (path: string) => Promise<AdbProbeResult>;

/** Starts the server of the adb that won (the default one runs `adb start-server`) */
export type AdbServerEnsurer = (adbPath: string) => Promise<void>;

/** What the resolver may be given: the directory of the bundled copy · a probe · a server start */
export interface AdbResolveOptions {
  bundledDir?: string;
  probe?: AdbProbe;
  ensureServer?: AdbServerEnsurer;
}

/** The deadline of the probe (a probe that hangs must not hold the chain) */
const PROBE_TIMEOUT_MS = 5_000;

/**
 * The default probe: `adb version`.
 *
 * → **Device fact G3**: a child process that a GUI starts opens a console
 *   window on Windows ✗ → `runProcess` always sets `windowsHide: true` ✓.
 * → **The probe never throws** ✓ → a probe that throws is a probe that could
 *   not run the adb ✓ → that is the `not-runnable` verdict ✓ (the judge
 *   catches it as well ✓ → an injected probe that throws cannot break the
 *   chain ✗).
 */
async function defaultProbe(path: string): Promise<AdbProbeResult> {
  try {
    const result = await runProcess(path, ['version'], { timeoutMs: PROBE_TIMEOUT_MS });
    const output = [result.stdout, result.stderr]
      .map((part) => part.trim())
      .filter((part) => part.length > 0)
      .join('\n');
    if (result.timedOut) {
      return {
        ok: false,
        output:
          output.length > 0
            ? output
            : `the adb did not answer within ${PROBE_TIMEOUT_MS} ms`,
      };
    }
    if (result.exitCode !== 0) {
      return {
        ok: false,
        output:
          output.length > 0 ? output : `adb version exited with the code ${result.exitCode}`,
      };
    }
    return { ok: true, ...(output.length > 0 ? { output } : {}) };
  } catch (err) {
    // → `spawn` reports "the file does not exist" as an error event ✓ →
    //   that is the raw fact of the tool ✓ → it becomes the detail ✓.
    return { ok: false, output: err instanceof Error ? err.message : String(err) };
  }
}

/**
 * The usual install locations.
 *
 * → The order is the one of the design record §6.2 ✓.
 * → **The versioned directory names** (`platform-tools_r33.0.3-windows`) ✓
 *   are measured facts ✓ — the adb of this machine is in one of them ✗ while
 *   the unversioned path does not exist ✗ → a fixed list would miss it ✗ →
 *   the directory is scanned once ✓ (no glob → no dependency ✓).
 */
export function commonAdbCandidates(): string[] {
  const candidates: string[] = [];
  const userProfile = process.env['USERPROFILE'] ?? '';
  const localAppData = process.env['LOCALAPPDATA'] ?? '';

  if (userProfile.length > 0) {
    const downloads = join(userProfile, 'Downloads');
    candidates.push(join(downloads, 'platform-tools', 'adb.exe'));
    for (const name of versionedPlatformToolsDirs(downloads)) {
      candidates.push(join(downloads, name, 'platform-tools', 'adb.exe'));
    }
  }

  if (localAppData.length > 0) {
    candidates.push(join(localAppData, 'Android', 'Sdk', 'platform-tools', 'adb.exe'));
  }

  return candidates;
}

/**
 * The versioned platform-tools directories of the downloads folder.
 *
 * → `platform-tools_r33.0.3-windows` and its siblings ✓ — the version is in
 *   the name of the directory ✗ → a fixed list would be a list that is
 *   wrong the day Google ships the next one ✗.
 * → **Only directories** ✓ → the downloads folder also holds the archive
 *   itself (`platform-tools_r33.0.3-linux.zip` ✓ — measured on this machine
 *   ✓) → a file is not a candidate ✗ → it would only be a line of noise in
 *   the chain ✗.
 * → A directory that cannot be read is not an error of the program ✓ → there
 *   are simply no candidates ✓.
 */
function versionedPlatformToolsDirs(downloads: string): string[] {
  try {
    return readdirSync(downloads, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith('platform-tools_r'))
      .map((entry) => entry.name)
      .sort();
  } catch {
    return [];
  }
}

/**
 * The bundled copy.
 *
 * → In the repository it is `vendor/platform-tools` ✓ → in the product it is
 *   `resources/platform-tools` ✓ → **the caller injects the directory** ✓
 *   (the working directory of a packaged application is wherever the user
 *   started it from ✗ → it cannot be guessed ✗).
 */
export function bundledAdbCandidates(bundledDir?: string): string[] {
  const dir = bundledDir !== undefined ? bundledDir : join(process.cwd(), 'vendor', 'platform-tools');
  return [join(dir, 'adb.exe')];
}

/**
 * The cache of the resolution.
 *
 * → **The resolution is memoised** ✓ (the design record §2.1 item 3 ✓) →
 *   the probe **starts a process** ✓ → resolving it again for every
 *   connection would start an `adb version` per terminal tab ✗.
 * → **Only the default probe is cached** ✓ → an injected probe is a test
 *   double ✓ → a test double may not be answered from a cache ✗.
 */
const resolutionCache = new Map<string, AdbResolution>();

/**
 * One candidate of the chain, judged.
 *
 * → `mustExist` is false for the PATH ✗ → `'adb'` is a name, not a path ✗ →
 *   `existsSync('adb')` would ask the working directory ✗ → the PATH is
 *   probed ✓ (the probe is the only honest test for a name ✗).
 */
async function judge(
  candidate: string,
  source: AdbSource,
  probe: AdbProbe,
  mustExist: boolean,
): Promise<AdbChainEntry> {
  if (mustExist && !existsSync(candidate)) {
    return { path: candidate, source, verdict: 'missing', detail: 'the file does not exist' };
  }

  let result: AdbProbeResult;
  try {
    result = await probe(candidate);
  } catch (err) {
    // → **A probe that throws is a probe that could not run the adb** ✓ →
    //   that is the `not-runnable` verdict ✓ → the chain moves on ✓.
    return {
      path: candidate,
      source,
      verdict: 'not-runnable',
      detail: err instanceof Error ? err.message : String(err),
    };
  }

  if (!result.ok) {
    return {
      path: candidate,
      source,
      verdict: 'not-runnable',
      detail: result.output ?? 'the adb did not run',
    };
  }

  // → **The output of a candidate that ran goes into the chain as well** ✓ →
    //   it says which version is in play ✓ → and it is where the
    //   "adb server version (N) doesn't match this client (M)" line
    //   lands ✓ (the design record §6.2 ✓ → the raw text is kept ✓).
  return {
    path: candidate,
    source,
    verdict: 'accepted',
    ...(result.output === undefined ? {} : { detail: result.output }),
  };
}

/**
 * Resolves the adb executable.
 *
 * → **The chain is fixed** ✓ (the design record §6.2 ✓): the configuration →
 *   the usual locations → the bundled copy → PATH ✓.
 * → **Every candidate has to run** ✓ → the first one that runs wins ✓.
 * → `usable` is false when every candidate was rejected ✓ → the caller can
 *   report `ADB_TOOL_MISSING` ✓ (the design record §3.4 ✓).
 *
 * @param settings the host settings — `hostTools.adb` is the configured path
 * @param opts `bundledDir` = the directory of the bundled platform-tools ·
 *   `probe` = the probe (the default one runs `adb version` ✓) ·
 *   `ensureServer` = the server start (the default one runs `adb start-server` ✓)
 */
export async function resolveAdbPath(
  settings: Settings,
  opts: AdbResolveOptions = {},
): Promise<AdbResolution> {
  const cached = opts.probe === undefined ? resolutionCache.get(cacheKey(settings, opts)) : undefined;
  if (cached !== undefined) return cached;

  const resolution = await walkTheChain(settings, opts);
  // → **The server is started before the resolution is remembered** ✓ → a
  //   resolution that comes from the cache has had its server started ✓.
  const ensureServer = serverEnsurerOf(opts);
  if (resolution.usable && ensureServer !== undefined) {
    try {
      await ensureServer(resolution.path);
    } catch {
      // → Best effort ✓: a server that does not start is reported by the
      //   command that needs it ✓ — it does not turn an adb that runs into
      //   one that does not ✗.
    }
  }
  if (opts.probe === undefined) resolutionCache.set(cacheKey(settings, opts), resolution);
  return resolution;
}

/**
 * What starts the server of the adb that won.
 *
 * → Found on 2026-12-06 while releasing 0.2.0: on a machine where no adb
 *   server runs yet (every fresh installation), the first adb command makes
 *   the client start the server ✓ — and the server inherits the pipes of the
 *   client ✓ → the runner that waits for the pipes of the client never hears
 *   the end ✗ → the first connection never answered ✗.
 * → So **the real probe comes with the real start** ✓ (`ensureAdbServer` ✓ →
 *   `adb start-server` through a child that holds no pipe ✓).
 * → **A probe that is injected is a test double** ✓ → it starts no server
 *   unless the test hands one in ✓ (a double may not start a daemon on the
 *   machine that runs the tests ✗).
 */
export function serverEnsurerOf(opts: AdbResolveOptions = {}): AdbServerEnsurer | undefined {
  if (opts.ensureServer !== undefined) return opts.ensureServer;
  return opts.probe === undefined ? ensureAdbServer : undefined;
}

/**
 * The key of the cache.
 *
 * → The two things that name a candidate ✓ (the configured path · the
 *   directory of the bundled copy ✓) → the environment of the host does not
 *   change while the application runs ✓ → it does not have to be in the key ✓.
 */
function cacheKey(settings: Settings, opts: { bundledDir?: string }): string {
  return `${settings.hostTools.adb ?? ''}|${opts.bundledDir ?? ''}`;
}

/** The chain itself — the walk from the first hop to the last one */
async function walkTheChain(
  settings: Settings,
  opts: AdbResolveOptions,
): Promise<AdbResolution> {
  const probe = opts.probe ?? defaultProbe;
  const chain: AdbChainEntry[] = [];

  // ── 1. the configuration of the user ──
  const configured = settings.hostTools.adb;
  if (configured !== null && configured.length > 0) {
    const entry = await judge(configured, 'configured', probe, true);
    chain.push(entry);
    if (entry.verdict === 'accepted') {
      return { path: configured, source: 'configured', usable: true, chain };
    }
  }

  // ── 2. the usual install locations ──
  for (const candidate of commonAdbCandidates()) {
    const entry = await judge(candidate, 'common', probe, true);
    chain.push(entry);
    if (entry.verdict === 'accepted') {
      return { path: candidate, source: 'common', usable: true, chain };
    }
  }

  // ── 3. the copy that is shipped with the application ──
  for (const candidate of bundledAdbCandidates(opts.bundledDir)) {
    const entry = await judge(candidate, 'bundled', probe, true);
    chain.push(entry);
    if (entry.verdict === 'accepted') {
      return { path: candidate, source: 'bundled', usable: true, chain };
    }
  }

  // ── 4. the PATH ──
  // → The bare name ✓ → the probe is the only honest test for it ✓.
  const onPath = await judge('adb', 'path', probe, false);
  chain.push(onPath);

  return {
    path: 'adb',
    source: 'path',
    usable: onPath.verdict === 'accepted',
    chain,
  };
}

/**
 * The detail of a resolution — it goes into the detail of **every** ADB
 * failure.
 *
 * → **The chain has to be in it** ✓ → otherwise "the user configured an adb
 *   and the application quietly used the bundled one" is invisible to the
 *   agent ✗ (the design record §6.2 ✓).
 * → `source: 'adb'` ✓ → the reader knows how to read the fields ✓.
 */
export function adbResolutionDetail(resolution: AdbResolution): ErrorDetail {
  const chainText = resolution.chain
    .map((entry) => {
      const why = entry.detail === undefined ? '' : ` — ${entry.detail}`;
      return `${entry.verdict} · ${entry.source} · ${entry.path}${why}`;
    })
    .join('\n');

  return {
    source: 'adb',
    target: resolution.path,
    adbSource: resolution.source,
    usable: resolution.usable,
    chain: resolution.chain,
    chainText,
  };
}
