import { describe, it, expect } from 'vitest';
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ElectronApplication } from 'playwright';
import { closeApp } from '../e2e/close-app';

/**
 * **The harness waits for the process of the application, not for its pipes.**
 *
 * → Found on 2026-12-06 while releasing 0.2.0: on a machine where no adb
 *   server runs (every fresh installation — the CI runner included), the
 *   application starts one ✓. It is a daemon ✓, and on Windows a daemon
 *   inherits **every inheritable handle of the chain that started it** — the
 *   pipes of Playwright included.
 * → The application itself exits ✓ (measured: 81 ms after the request) but
 *   the pipes stay open as long as the daemon lives ✗ → the launched process
 *   never reports "closed" ✗ → a test that had passed timed out while
 *   closing ✗, and the worker that followed it too ✗.
 * → So once the process is gone, the pipes are let go from this side ✓ —
 *   and only when they do not close by themselves ✓.
 *
 * ── What stands in for the application ──
 *
 * → **A real child process** with the five pipes Playwright gives Electron ✓.
 *   For the daemon case it leaves a real daemon behind ✓ (detached ✓ → it
 *   outlives its parent ✓ → it holds the pipes ✓). A double that answered
 *   "closed" would hide the very thing that is judged here.
 * → Its `close()` does what Playwright does while the daemon lives: it never
 *   settles ✗ (Playwright waits for the debugger connection of the
 *   application, which the daemon holds as well).
 */

/** The child the application stands in as: the same five pipes Playwright gives Electron */
function launch(script: string, env: Record<string, string> = {}): ChildProcess {
  return spawn(process.execPath, ['-e', script], {
    stdio: ['ignore', 'pipe', 'pipe', 'pipe', 'pipe'],
    windowsHide: true,
    env: { ...process.env, ...env },
  });
}

/** The application as Playwright has it while a daemon holds what it inherited: the close never settles */
function appLike(proc: ChildProcess): ElectronApplication {
  return {
    process: () => proc,
    close: () => new Promise<void>(() => {}),
  } as unknown as ElectronApplication;
}

/** Wait until the child has exited */
function untilExited(proc: ChildProcess): Promise<void> {
  return new Promise((resolve, reject) => {
    proc.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`the child exited with ${code}`))));
  });
}

/** Resolves once the child has reported "closed" (the process and its pipes) */
function untilClosed(proc: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    proc.once('close', () => resolve());
  });
}

/** Whether a promise settles within the given time */
async function settles(promise: Promise<unknown>, ms: number): Promise<boolean> {
  return Promise.race([
    promise.then(
      () => true,
      () => true,
    ),
    new Promise<boolean>((resolve) => setTimeout(() => resolve(false), ms)),
  ]);
}

describe('the harness · closing the application', () => {
  it('a daemon that kept the pipes of the application open does not hold the close back once the application is gone', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-harness-'));
    const pidFile = join(dir, 'daemon.pid');
    try {
      const proc = launch(
        "const { spawn } = require('node:child_process');" +
          "const daemon = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true, windowsHide: true });" +
          'daemon.unref();' +
          "require('node:fs').writeFileSync(process.env['COCKPIT_TEST_PID_FILE'], String(daemon.pid));",
        { COCKPIT_TEST_PID_FILE: pidFile },
      );
      // → Heard from the start ✓ — the process may close before the close is asked for
      const closed = untilClosed(proc);
      await untilExited(proc);

      const startedAt = Date.now();
      const outcome = await closeApp(appLike(proc));

      // → The pipes were let go ✓ — long before the daemon is gone (it lives 20 s)
      expect(outcome).toEqual({ pipesReleased: true });
      expect(Date.now() - startedAt).toBeLessThan(5_000);
      // → And so the process reports "closed" ✓ (Playwright cleans up on that)
      expect(await settles(closed, 3000)).toBe(true);
    } finally {
      // → The daemon must not outlive the test
      const pid = Number(readFileSync(pidFile, 'utf8'));
      if (Number.isInteger(pid) && pid > 0) {
        try {
          process.kill(pid);
        } catch {
          // already gone
        }
      }
      rmSync(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it('pipes that close by themselves within the grace are not forced: the last of the output of the application is not cut', async () => {
    // → A real child that says something on its way out ✓ — and a grandchild
    //   that keeps its pipes open **for a moment only** ✓ (it lets go by
    //   itself long before the grace runs out ✓).
    const proc = launch(
      "const { spawn } = require('node:child_process');" +
        "const late = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 100)'], { stdio: 'inherit', detached: true, windowsHide: true });" +
        'late.unref();' +
        "process.stdout.write('the application is done\\n');" +
        "process.stderr.write('and this is its last word\\n');",
    );
    const out: string[] = [];
    const err: string[] = [];
    proc.stdout?.on('data', (chunk: Buffer) => out.push(chunk.toString()));
    proc.stderr?.on('data', (chunk: Buffer) => err.push(chunk.toString()));
    // → Heard from the start ✓ — the process may close before the close is asked for
    const closed = untilClosed(proc);
    await untilExited(proc);

    const startedAt = Date.now();
    const outcome = await closeApp(appLike(proc));

    expect(outcome).toEqual({ pipesReleased: false });
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    expect(await settles(closed, 3000)).toBe(true);
    expect(out.join('')).toContain('the application is done');
    expect(err.join('')).toContain('and this is its last word');
  }, 20_000);
});
