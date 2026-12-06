import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { resolveAdbPath as resolveAdbLocation } from './adb-locate';
import type { AdbResolveOptions, AdbResolution } from './adb-locate';

/**
 * Host settings.
 *
 * Machine-specific paths appear only here and in `profiles/settings.json`,
 * never in the code (device fact list in `docs/`, section 2: the host `adb`
 * is not on PATH, and `where adb` cannot find it).
 */

export interface HostTools {
  /** Absolute path of the adb executable. null = let the runtime look along PATH, then at the usual locations */
  adb: string | null;
}

export interface AppSettings {
  name: string;
  dataDirName: string;
}

export interface Settings {
  hostTools: HostTools;
  app: AppSettings;
}

const DEFAULT_SETTINGS: Settings = {
  hostTools: { adb: null },
  app: { name: 'DevBoardCockpit', dataDirName: 'DevBoardCockpit' },
};

/**
 * The path of the settings file (one entry point — the CLI and the app must
 * not each look for their own).
 *
 * ── Why it is centralised ──
 *
 * Before: the app used `join(app.getAppPath(), 'profiles', 'settings.json')`
 * while the CLI (`scripts/run-workflow.ts` and friends) did not read the
 * settings at all, so `adbPath` was `undefined` when the CLI opened a
 * connection, fell back to `'adb'`, the host `adb` is not on PATH, and
 * `spawn adb ENOENT` was the result. The "compile onto the board" workflow
 * simply could not run in the CLI, while in the app it worked fine — two
 * versions of the truth, a trap this project has fallen into several times
 * before.
 *
 * → Now whoever opens a connection resolves the adb path the same way.
 *
 * @param root The root directory. The app passes `app.getAppPath()`; the CLI
 * passes the cwd.
 */
export function settingsPath(root?: string): string {
  return join(root ?? process.cwd(), 'profiles', 'settings.json');
}

/**
 * Reads `profiles/settings.json`.
 *
 * A missing or broken file yields the defaults — unreadable settings must
 * not keep the app from starting.
 */
export function loadSettings(settingsPath: string): Settings {
  try {
    const raw = readFileSync(settingsPath, 'utf8');
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return DEFAULT_SETTINGS;
    const obj = parsed as Record<string, unknown>;
    const tools = (obj['hostTools'] ?? {}) as Record<string, unknown>;
    const app = (obj['app'] ?? {}) as Record<string, unknown>;
    return {
      hostTools: {
        adb: typeof tools['adb'] === 'string' ? tools['adb'] : null,
      },
      app: {
        name: typeof app['name'] === 'string' ? app['name'] : DEFAULT_SETTINGS.app.name,
        dataDirName:
          typeof app['dataDirName'] === 'string'
            ? app['dataDirName']
            : DEFAULT_SETTINGS.app.dataDirName,
      },
    };
  } catch {
    return DEFAULT_SETTINGS;
  }
}

/**
 * Locates the adb executable.
 *
 * ── It is **asynchronous** now ──
 *
 * → **"Can it run" = really run it** ✓ → the resolver starts `adb version` ✓
 *   → a synchronous child process would block the start of the main process
 *   ✗ (the design record §2.1 item 3 ✓).
 *
 * ── There is **one implementation** ──
 *
 * → The rules of the chain live in `./adb-locate` ✓ → this function only
 *   hands the settings over ✓ → a second copy of the order of the chain
 *   would be a second truth ✗ (this project has fallen into that pit
 *   several times ✓).
 *
 * → The result is the **resolution**, not a bare path ✓ → it carries the
 *   chain ✓ → "the user configured an adb and the application quietly used
 *   the bundled one" stays visible to the agent ✓.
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
  return resolveAdbLocation(settings, opts);
}

/**
 * The types of the resolution — re-exported here so that the callers of the
 * settings do not have to know a second module.
 */
export type {
  AdbChainEntry,
  AdbProbe,
  AdbProbeResult,
  AdbResolution,
  AdbResolveOptions,
  AdbServerEnsurer,
  AdbSource,
} from './adb-locate';
