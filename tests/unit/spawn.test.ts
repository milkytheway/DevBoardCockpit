import { describe, it, expect } from 'vitest';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runProcess, type SpawnOptions, type SpawnResult } from '../../src/main/util/spawn';

describe('runProcess', () => {
  it('it gets the stdout and the exit code', async () => {
    const r = await runProcess(process.execPath, ['-e', 'process.stdout.write("ok")']);
    expect(r.stdout).toBe('ok');
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
  });

  it('on a timeout it returns 124 and timedOut is true (fact G1)', async () => {
    const r = await runProcess(process.execPath, ['-e', 'setTimeout(()=>{}, 10000)'], { timeoutMs: 200 });
    expect(r.exitCode).toBe(124);
    expect(r.timedOut).toBe(true);
  });

  it('the broken bytes in the output throw no exception (fact A8)', async () => {
    const r = await runProcess(process.execPath, ['-e', 'process.stdout.write(Buffer.from([0xff, 0xfe]))']);
    expect(r.stdout.length).toBeGreaterThan(0);
  });

  /**
   * **A daemon the child started must not hold the answer back for ever.**
   *
   * → Found on 2026-12-06 while releasing 0.2.0 (the CI of the runner, then
   *   reproduced here with the adb server stopped): on a machine where no adb
   *   server runs yet, the first `adb devices` makes the adb client start its
   *   server, the server inherits the pipes of the client, and the client
   *   exits — but the pipes stay open as long as the server lives, and this
   *   runner waited for the pipes ✗ → the first connection never answered ✗
   *   (a first-time user got no reading until a restart ✗).
   * → Once the child has exited, the answer is given with what was read ✓
   *   (after a short grace for the streams that are about to close anyway ✓).
   */
  it('a grandchild that kept the pipes open does not hold the answer back once the child has exited', async () => {
    const r = await runChildThatLeavesADaemon("process.stdout.write('the child is done\\n');", {});
    expect(r.exitCode).toBe(0);
    expect(r.stdout).toContain('the child is done');
    // → Long before the daemon is gone (it lives 20 s)
    expect(r.durationMs).toBeLessThan(10_000);
  }, 30_000);

  /**
   * → **A child that exited in time exited in time** ✓ — a deadline that
   *   passes while only the daemon still holds the pipes does not turn its
   *   answer into "timed out" ✗ (the code 124 means "the command did not
   *   answer in time" ✓ — this one did ✓).
   */
  it('a child that exited before the deadline is not reported as timed out because the daemon kept its pipes open past it', async () => {
    // → The child goes at about 1 s ✓ (the daemon stays ✓) · the deadline is 1.5 s ✓
    const r = await runChildThatLeavesADaemon(
      "setTimeout(() => process.exit(0), 1000);",
      { timeoutMs: 1500 },
    );
    expect(r.exitCode).toBe(0);
    expect(r.timedOut).toBe(false);
  }, 30_000);
});

/**
 * Run a real child that leaves a real daemon behind.
 *
 * → The daemon is detached ✓ (measured on 2026-12-06: one that is not
 *   detached dies with the child here, and then nothing holds the pipes ✓) →
 *   it inherits the pipes ✓ and outlives the child by 20 s ✓.
 * → `then` is the rest of the child's script ✓; the daemon is killed when
 *   the run is over ✓.
 */
async function runChildThatLeavesADaemon(then: string, opts: SpawnOptions): Promise<SpawnResult> {
  const dir = mkdtempSync(join(tmpdir(), 'cockpit-spawn-'));
  const pidFile = join(dir, 'daemon.pid');
  try {
    return await runProcess(
      process.execPath,
      [
        '-e',
        "const { spawn } = require('node:child_process');" +
          "const fs = require('node:fs');" +
          "const daemon = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 20000)'], { stdio: 'inherit', detached: true, windowsHide: true });" +
          'daemon.unref();' +
          "fs.writeFileSync(process.env['COCKPIT_TEST_PID_FILE'], String(daemon.pid));" +
          then,
      ],
      { ...opts, env: { ...opts.env, COCKPIT_TEST_PID_FILE: pidFile } },
    );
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
}
