import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  adbResolutionDetail,
  bundledAdbCandidates,
  commonAdbCandidates,
  resolveAdbPath,
  serverEnsurerOf,
  type AdbProbe,
} from '../../src/main/util/adb-locate';
import { ensureAdbServer } from '../../src/main/util/adb-server';
import type { Settings } from '../../src/main/util/settings';

/**
 * The resolver of the adb — **the chain and the verdicts**.
 *
 * ── What this group of criteria defends against ──
 *
 * → **A path that exists is not an adb that runs** ✗ → the old resolver only
 *   asked `existsSync` ✓ → an old version, a missing DLL or an anti-virus
 *   that blocks the file **won the race** ✗ → the fallback never happened ✗.
 *   → **"Can it run" = really run it** ✓ → `adb version` ✓.
 *
 * → **The order of the chain is fixed** ✓ (the design record §6.2 ✓) →
 *   the user's configuration → the usual install locations → the bundled copy
 *   → PATH ✓ → **a test that does not check the order does not check
 *   anything** ✗.
 *
 * → **The chain has to leave a trace** ✓ → "the user configured an adb and
 *   the application quietly used the bundled one" must be visible to the
 *   agent ✓ (the design record §6.2 ✓).
 *
 * → **The tests may not need a real adb** ✓ → the probe is injected ✓.
 */
describe('the resolver of the adb · the chain and the verdicts', () => {
  const created: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = ['USERPROFILE', 'LOCALAPPDATA'] as const;

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const previous = savedEnv[key];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    created.push(dir);
    return dir;
  }

  function settingsWith(adb: string | null): Settings {
    return {
      hostTools: { adb },
      app: { name: 'DevBoardCockpit', dataDirName: 'DevBoardCockpit' },
    };
  }

  /**
   * A probe that only lets the listed paths run.
   *
   * → **The output of a failing probe is the raw output of the tool** ✓ →
   *   it is what ends up in the detail ✓.
   */
  function probeWhere(runnable: string[]): AdbProbe {
    return async (path) =>
      runnable.includes(path)
        ? { ok: true, output: 'Android Debug Bridge version 1.0.41\nVersion 33.0.3-8952118' }
        : { ok: false, output: `${path}: this program cannot be run` };
  }

  /** A home directory without an adb in it, and a local app data without one either */
  function emptyHome(): { home: string; local: string } {
    const home = tempDir('cockpit-adb-home-');
    const local = tempDir('cockpit-adb-local-');
    process.env['USERPROFILE'] = home;
    process.env['LOCALAPPDATA'] = local;
    return { home, local };
  }

  it('the chain is **the configuration → the usual locations → the bundled copy → PATH** (the order of the design record §6.2)', async () => {
    emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');

    const resolution = await resolveAdbPath(settingsWith(join(tempDir('cockpit-adb-cfg-'), 'adb.exe')), {
      bundledDir: bundled,
      probe: probeWhere([]),
    });

    expect(resolution.chain.map((entry) => entry.source)).toEqual([
      'configured',
      'common',
      'common',
      'bundled',
      'path',
    ]);
    // → The last hop is the bare name ✓ → the PATH is probed the same way ✓.
    expect(resolution.chain[resolution.chain.length - 1]?.path).toBe('adb');
  });

  it('a configured adb that **does not exist** is skipped — and the chain says why', async () => {
    const { home } = emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');
    const bundledAdb = join(bundled, 'adb.exe');
    writeFileSync(bundledAdb, '');

    const configured = join(home, 'adb.exe');
    const resolution = await resolveAdbPath(settingsWith(configured), {
      bundledDir: bundled,
      probe: probeWhere([bundledAdb]),
    });

    const first = resolution.chain[0];
    expect(first?.source).toBe('configured');
    expect(first?.path).toBe(configured);
    expect(first?.verdict).toBe('missing');
    expect(first?.detail).toContain('does not exist');
    // → **The chain moved on** ✓ → the bundled copy is the one that wins ✓.
    expect(resolution.path).toBe(bundledAdb);
    expect(resolution.source).toBe('bundled');
    expect(resolution.usable).toBe(true);
  });

  it('a configured adb that **exists but does not run** is skipped with the verdict `not-runnable` (the output of the probe goes into the detail)', async () => {
    const { home } = emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');
    const bundledAdb = join(bundled, 'adb.exe');
    writeFileSync(bundledAdb, '');

    const configured = join(home, 'adb.exe');
    // → **The file is there** ✓ → only the run decides ✓.
    writeFileSync(configured, '');

    const resolution = await resolveAdbPath(settingsWith(configured), {
      bundledDir: bundled,
      probe: probeWhere([bundledAdb]),
    });

    const first = resolution.chain[0];
    expect(first?.verdict).toBe('not-runnable');
    // → **The raw output of the probe** ✓ → nothing is paraphrased ✓.
    expect(first?.detail).toBe(`${configured}: this program cannot be run`);
    expect(resolution.path).toBe(bundledAdb);
  });

  it('a probe that **throws** is a probe that could not run the adb → the candidate is `not-runnable` (the chain does not break)', async () => {
    emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');
    // → The file is there ✓ → so the probe is the one that has to decide ✓.
    writeFileSync(join(bundled, 'adb.exe'), '');

    const resolution = await resolveAdbPath(settingsWith(null), {
      bundledDir: bundled,
      probe: async () => {
        throw new Error('the spawn failed');
      },
    });

    const bundledEntry = resolution.chain.find((entry) => entry.source === 'bundled');
    expect(bundledEntry?.verdict).toBe('not-runnable');
    expect(bundledEntry?.detail).toBe('the spawn failed');
    // → **The chain moved on** ✓ → the PATH was probed as well ✓.
    expect(resolution.chain[resolution.chain.length - 1]?.source).toBe('path');
    expect(resolution.usable).toBe(false);
  });

  it('**the bundled copy is used** when nothing else works', async () => {
    emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');
    const bundledAdb = join(bundled, 'adb.exe');
    writeFileSync(bundledAdb, '');

    const resolution = await resolveAdbPath(settingsWith(null), {
      bundledDir: bundled,
      probe: probeWhere([bundledAdb]),
    });

    expect(resolution.path).toBe(bundledAdb);
    expect(resolution.source).toBe('bundled');
    expect(resolution.usable).toBe(true);
    const entry = resolution.chain.find((e) => e.source === 'bundled');
    expect(entry?.verdict).toBe('accepted');
  });

  it('**every candidate rejected → `usable` is false** (the PATH is the last hope and it failed too)', async () => {
    emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');

    const resolution = await resolveAdbPath(settingsWith(null), {
      bundledDir: bundled,
      probe: probeWhere([]),
    });

    expect(resolution.usable).toBe(false);
    expect(resolution.path).toBe('adb');
    expect(resolution.source).toBe('path');
    expect(resolution.chain[resolution.chain.length - 1]?.verdict).toBe('not-runnable');
  });

  it('**the chain ends up in the detail** — "the user configured an adb and the application quietly used another one" has to be visible to the agent', async () => {
    emptyHome();
    const bundled = tempDir('cockpit-adb-bundled-');
    const bundledAdb = join(bundled, 'adb.exe');
    writeFileSync(bundledAdb, '');

    const resolution = await resolveAdbPath(settingsWith(null), {
      bundledDir: bundled,
      probe: probeWhere([bundledAdb]),
    });

    const detail = adbResolutionDetail(resolution);
    expect(detail.source).toBe('adb');
    expect(detail.target).toBe(resolution.path);
    expect(detail['chain']).toEqual(resolution.chain);
    expect(String(detail['chainText'])).toContain(bundledAdb);
  });
});

describe('the resolver of the adb · the candidates', () => {
  const created: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = ['USERPROFILE', 'LOCALAPPDATA'] as const;

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const previous = savedEnv[key];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    created.push(dir);
    return dir;
  }

  it('the usual locations include the **versioned** `platform-tools_r*` directory (measured: the adb of this machine is in one of them — the unversioned path does not exist)', () => {
    const home = tempDir('cockpit-adb-home-');
    mkdirSync(join(home, 'Downloads', 'platform-tools_r33.0.3-windows', 'platform-tools'), {
      recursive: true,
    });
    // → The archive of the same name sits next to the directory ✓ (measured
    //   on this machine ✓) → a file is not a candidate ✗ → it would only be
    //   a line of noise in the chain ✗.
    writeFileSync(join(home, 'Downloads', 'platform-tools_r33.0.3-linux.zip'), '');
    process.env['USERPROFILE'] = home;
    process.env['LOCALAPPDATA'] = tempDir('cockpit-adb-local-');

    const candidates = commonAdbCandidates();
    expect(candidates[0]).toBe(join(home, 'Downloads', 'platform-tools', 'adb.exe'));
    expect(candidates).toContain(
      join(home, 'Downloads', 'platform-tools_r33.0.3-windows', 'platform-tools', 'adb.exe'),
    );
    expect(candidates).not.toContain(
      join(home, 'Downloads', 'platform-tools_r33.0.3-linux.zip', 'platform-tools', 'adb.exe'),
    );
  });

  it('the usual locations include the **SDK** of the local app data', () => {
    const home = tempDir('cockpit-adb-home-');
    const local = tempDir('cockpit-adb-local-');
    process.env['USERPROFILE'] = home;
    process.env['LOCALAPPDATA'] = local;

    expect(commonAdbCandidates()).toContain(
      join(local, 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
    );
  });

  it('the bundled candidates are the `adb.exe` of the **injected** directory (the packaged build injects `resources/platform-tools`)', () => {
    expect(bundledAdbCandidates('/opt/app/resources/platform-tools')).toEqual([
      join('/opt/app/resources/platform-tools', 'adb.exe'),
    ]);
  });
});

/**
 * **The adb that won gets its server first.**
 *
 * → Found on 2026-12-06 while releasing 0.2.0: on a machine where no adb
 *   server runs yet (every fresh installation), the first adb command makes
 *   the client start the server — and the runner that waits for the pipes of
 *   the client never hears the end ✗ → the first connection never answered ✗.
 * → So the resolution **starts the server itself** ✓ (`adb start-server`
 *   through a child that holds no pipe ✓) → the commands that follow find a
 *   server that is already there ✓.
 */
describe('the resolver of the adb · the server comes first', () => {
  const created: string[] = [];
  const savedEnv: Record<string, string | undefined> = {};
  const ENV_KEYS = ['USERPROFILE', 'LOCALAPPDATA'] as const;

  beforeEach(() => {
    for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const previous = savedEnv[key];
      if (previous === undefined) delete process.env[key];
      else process.env[key] = previous;
    }
    for (const dir of created.splice(0)) rmSync(dir, { recursive: true, force: true });
  });

  function tempDir(prefix: string): string {
    const dir = mkdtempSync(join(tmpdir(), prefix));
    created.push(dir);
    return dir;
  }

  function settingsWith(adb: string | null): Settings {
    return {
      hostTools: { adb },
      app: { name: 'DevBoardCockpit', dataDirName: 'DevBoardCockpit' },
    };
  }

  function probeWhere(runnable: string[]): AdbProbe {
    return async (path) =>
      runnable.includes(path)
        ? { ok: true, output: 'Android Debug Bridge version 1.0.41' }
        : { ok: false, output: `${path}: this program cannot be run` };
  }

  /** A home directory with an adb in it that does not run, and no other candidate */
  function homeWithBrokenAdb(): { home: string; local: string; configured: string } {
    const home = tempDir('cockpit-adb-home-');
    const local = tempDir('cockpit-adb-local-');
    process.env['USERPROFILE'] = home;
    process.env['LOCALAPPDATA'] = local;
    const configured = join(home, 'adb.exe');
    writeFileSync(configured, '');
    return { home, local, configured };
  }

  it('the adb that won gets its server started — once, and for the path that won (not for the one that was rejected)', async () => {
    const { configured } = homeWithBrokenAdb();
    const bundled = tempDir('cockpit-adb-bundled-');
    const bundledAdb = join(bundled, 'adb.exe');
    writeFileSync(bundledAdb, '');
    const ensured: string[] = [];

    const resolution = await resolveAdbPath(settingsWith(configured), {
      bundledDir: bundled,
      probe: probeWhere([bundledAdb]),
      ensureServer: async (adbPath) => {
        ensured.push(adbPath);
      },
    });

    expect(resolution.path).toBe(bundledAdb);
    expect(ensured).toEqual([bundledAdb]);
  });

  it('nothing that runs → no server is started', async () => {
    const { configured } = homeWithBrokenAdb();
    const bundled = tempDir('cockpit-adb-bundled-');
    const ensured: string[] = [];

    const resolution = await resolveAdbPath(settingsWith(configured), {
      bundledDir: bundled,
      probe: probeWhere([]),
      ensureServer: async (adbPath) => {
        ensured.push(adbPath);
      },
    });

    expect(resolution.usable).toBe(false);
    expect(ensured).toEqual([]);
  });

  it('a server that does not start is not an error of the resolution (the command that needs it says it)', async () => {
    const { configured } = homeWithBrokenAdb();
    const bundled = tempDir('cockpit-adb-bundled-');
    const bundledAdb = join(bundled, 'adb.exe');
    writeFileSync(bundledAdb, '');

    const resolution = await resolveAdbPath(settingsWith(configured), {
      bundledDir: bundled,
      probe: probeWhere([bundledAdb]),
      ensureServer: async () => {
        throw new Error('spawn adb ENOENT');
      },
    });

    expect(resolution.usable).toBe(true);
    expect(resolution.path).toBe(bundledAdb);
  });

  it('the real probe gets the real start; a probe that is injected starts no server unless it asks for one', () => {
    const probe: AdbProbe = async () => ({ ok: true });
    // → **The product really starts the server** ✓ (not only the tests that hand one in ✓).
    expect(serverEnsurerOf({})).toBe(ensureAdbServer);
    // → **A test double may not start a daemon on the machine that runs the tests** ✓.
    expect(serverEnsurerOf({ probe })).toBeUndefined();
    const given = async (): Promise<void> => {};
    expect(serverEnsurerOf({ probe, ensureServer: given })).toBe(given);
    expect(serverEnsurerOf({ ensureServer: given })).toBe(given);
  });
});
