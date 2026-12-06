import { spawn } from 'node:child_process';

/**
 * **The adb server is started through a child that holds no pipe.**
 *
 * → On a machine where no adb server runs yet (every fresh installation), the
 *   first adb command makes the client start the server, the server inherits
 *   the pipes of the client, and a runner that waits for the pipes never
 *   hears the end (found on 2026-12-06 while releasing 0.2.0: the first
 *   connection of a first-time user never answered, and the wizard test of
 *   the CI timed out).
 * → So the server is started first, by a child whose standard streams are
 *   `ignore`: the daemon inherits nothing that anyone waits for.
 * → It is **best effort**: a server that does not start is reported by the
 *   command that needs it, never by this one.
 */

/** How long `adb start-server` may take before it is left to itself */
export const ADB_SERVER_START_TIMEOUT_MS = 15_000;

/** The part of a child process this module listens to (a test double gives the same two events) */
export interface ServerChild {
  once(event: 'exit', listener: (code: number | null) => void): unknown;
  once(event: 'error', listener: (error: Error) => void): unknown;
  kill?(): void;
}

export type ServerSpawn = (
  adbPath: string,
  args: readonly string[],
  options: { stdio: 'ignore'; windowsHide: true },
) => ServerChild;

export type AdbServerStart = 'started' | 'failed' | 'timeout';

export function startAdbServer(
  adbPath: string,
  opts: { spawn?: ServerSpawn; timeoutMs?: number } = {},
): Promise<AdbServerStart> {
  // The default is the real `spawn`; its return type is the full ChildProcess,
  // which answers the two events this module listens to.
  const spawnFn: ServerSpawn = opts.spawn ?? spawn;
  const timeoutMs = opts.timeoutMs ?? ADB_SERVER_START_TIMEOUT_MS;
  return new Promise<AdbServerStart>((resolve) => {
    let child: ServerChild;
    try {
      child = spawnFn(adbPath, ['start-server'], { stdio: 'ignore', windowsHide: true });
    } catch {
      resolve('failed');
      return;
    }
    let settled = false;
    let timer: NodeJS.Timeout | undefined;
    const settle = (outcome: AdbServerStart): void => {
      if (settled) return;
      settled = true;
      if (timer !== undefined) clearTimeout(timer);
      resolve(outcome);
    };
    timer = setTimeout(() => {
      // → Left to itself: a server that comes up late is still a server
      try {
        child.kill?.();
      } catch {
        // already gone
      }
      settle('timeout');
    }, timeoutMs);
    child.once('error', () => settle('failed'));
    // → Any exit counts: `adb start-server` reports a version mismatch of an
    //   existing server and still brings one up — the command that follows says
    //   whether it is the right one.
    child.once('exit', () => settle('started'));
  });
}

/**
 * `startAdbServer`, once per adb — not once per command.
 *
 * → The memo is kept per spawn function: a test double never shares it with
 *   the real one.
 */
export function ensureAdbServer(adbPath: string, opts: { spawn?: ServerSpawn } = {}): Promise<void> {
  const spawnFn: ServerSpawn = opts.spawn ?? spawn;
  let perAdb = ensured.get(spawnFn);
  if (perAdb === undefined) {
    perAdb = new Map<string, Promise<void>>();
    ensured.set(spawnFn, perAdb);
  }
  let pending = perAdb.get(adbPath);
  if (pending === undefined) {
    // → A start that failed is not retried for every command: the next adb
    //   command will say it, and it will say it either way.
    pending = startAdbServer(adbPath, { spawn: spawnFn }).then(
      () => undefined,
      () => undefined,
    );
    perAdb.set(adbPath, pending);
  }
  return pending;
}

const ensured = new WeakMap<ServerSpawn, Map<string, Promise<void>>>();
