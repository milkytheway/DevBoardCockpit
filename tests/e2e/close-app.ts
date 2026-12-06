import type { ElectronApplication } from 'playwright';

/**
 * Close the application and wait for **its process**, not for its pipes.
 *
 * ── Why the pipes are not what is waited for ──
 *
 * → The adb server that the application starts on a machine that has none
 *   (every fresh installation — the CI runner included) is a daemon ✓, and on
 *   Windows a daemon inherits **every inheritable handle of the chain that
 *   started it** — the pipes of Playwright included.
 * → Found on 2026-12-06 while releasing 0.2.0: the application itself exits ✓
 *   (measured: 81 ms after the request) but the pipes stay open as long as
 *   the daemon lives ✗ → the launched process never reports "closed" ✗ → a
 *   test that had passed timed out while closing ✗, and the worker that
 *   followed it too ✗.
 * → So once the process is gone, the pipes are let go from this side ✓ —
 *   nothing more comes through them anyway ✓ (but only when they do not
 *   close by themselves: the last words of the application are not cut ✓).
 * → What is not waited for any more: `app.close()` itself ✗. The daemon
 *   holds one more thing it inherited — the socket of the debugger
 *   connection ✓ — and Playwright keeps waiting for that connection to end ✗
 *   (measured: it never does, not after the application is long gone ✗).
 *   The application is gone ✓; that is what the test needs ✓.
 *
 * ── Why this is a file of its own ──
 *
 * → It is the one part of the harness a unit test reaches ✓
 *   (`tests/unit/e2e-harness.test.ts`, with a real daemon ✓) → the rest of
 *   the harness needs the DOM types of a page ✓, which the project of the
 *   main process does not carry ✗.
 */

/** How long the process of the application has to go */
const PROCESS_EXIT_WAIT_MS = 10_000;
/** How long the pipes may take to close by themselves once the process is gone (they close at once, unless something kept them) */
const PIPE_GRACE_MS = 500;

/** What the close had to do */
export interface CloseOutcome {
  /** The pipes had to be let go from this side (a daemon kept them open) */
  pipesReleased: boolean;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Whether a promise settles within the given time (the promise itself is
 * left to run — it is only observed).
 */
async function settlesWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  const pending = Symbol('pending');
  const outcome = await Promise.race([promise.then(() => undefined, () => undefined), sleep(ms).then(() => pending)]);
  return outcome !== pending;
}

/**
 * @param app the application that was launched
 * @returns whether the pipes had to be let go by force
 */
export async function closeApp(app: ElectronApplication): Promise<CloseOutcome> {
  const proc = app.process();
  const isGone = (): boolean => proc.exitCode !== null || proc.signalCode !== null;
  const pipesAreClosed = (): boolean =>
    proc.stdio.every((stream) => stream === null || stream === undefined || stream.destroyed);

  void app.close().catch(() => undefined);
  // → It closed by itself before it was asked to, pipes included: nothing is waited for
  if (isGone() && pipesAreClosed()) return { pipesReleased: false };

  const exited = isGone()
    ? Promise.resolve()
    : new Promise<void>((resolve) => {
        proc.once('exit', () => resolve());
      });
  const pipesClosed = new Promise<void>((resolve) => {
    proc.once('close', () => resolve());
  });
  await Promise.race([exited, sleep(PROCESS_EXIT_WAIT_MS)]);
  // → It did not go: nothing more is done here (the grace of Playwright applies to that case)
  if (!isGone()) return { pipesReleased: false };
  if (pipesAreClosed()) return { pipesReleased: false };
  if (await settlesWithin(pipesClosed, PIPE_GRACE_MS)) return { pipesReleased: false };
  for (const stream of proc.stdio) stream?.destroy();
  return { pipesReleased: true };
}
