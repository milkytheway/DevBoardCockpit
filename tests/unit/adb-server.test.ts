import { describe, it, expect, vi, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import {
  ADB_SERVER_START_TIMEOUT_MS,
  ensureAdbServer,
  startAdbServer,
  type ServerSpawn,
} from '../../src/main/util/adb-server';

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

/** A child that is not a process: the test decides when it exits or fails */
function fakeSpawn() {
  const children: FakeChild[] = [];
  const calls: { adbPath: string; args: readonly string[]; options: unknown }[] = [];
  const spawn: ServerSpawn = (adbPath, args, options) => {
    calls.push({ adbPath, args, options });
    const child = new FakeChild();
    children.push(child);
    return child;
  };
  return { spawn, calls, children };
}

class FakeChild extends EventEmitter {
  exitWith(code: number | null): void {
    this.emit('exit', code);
  }

  failWith(message: string): void {
    this.emit('error', new Error(message));
  }
}

describe('startAdbServer', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the server through a child that holds no pipe, hidden, once it has exited', async () => {
    const { spawn, calls, children } = fakeSpawn();
    const pending = startAdbServer('C:\\platform-tools\\adb.exe', { spawn });
    expect(calls).toEqual([
      {
        adbPath: 'C:\\platform-tools\\adb.exe',
        args: ['start-server'],
        options: { stdio: 'ignore', windowsHide: true },
      },
    ]);
    children[0]?.exitWith(0);
    expect(await pending).toBe('started');
  });

  it('a child that cannot be started is not an error (the command that needs the server will say it)', async () => {
    const { spawn, children } = fakeSpawn();
    const pending = startAdbServer('adb', { spawn });
    children[0]?.failWith('spawn adb ENOENT');
    expect(await pending).toBe('failed');
  });

  it('a child that never exits lets go after the deadline', async () => {
    vi.useFakeTimers();
    const { spawn } = fakeSpawn();
    const pending = startAdbServer('adb', { spawn, timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(999);
    // → Still waiting at the deadline minus one
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(await pending).toBe('timeout');
  });

  it('the deadline is long enough for a server to come up and short enough not to hold a connection', () => {
    expect(ADB_SERVER_START_TIMEOUT_MS).toBeGreaterThanOrEqual(5_000);
    expect(ADB_SERVER_START_TIMEOUT_MS).toBeLessThanOrEqual(20_000);
  });
});

describe('ensureAdbServer', () => {
  it('the server is started once per adb (not once per command)', async () => {
    const { spawn, calls, children } = fakeSpawn();
    const first = ensureAdbServer('adb-a', { spawn });
    const second = ensureAdbServer('adb-a', { spawn });
    expect(calls).toHaveLength(1);
    children[0]?.exitWith(0);
    await Promise.all([first, second]);
    await ensureAdbServer('adb-a', { spawn });
    expect(calls).toHaveLength(1);
  });

  it('a server that did not start does not block and does not come back for every command', async () => {
    const { spawn, calls, children } = fakeSpawn();
    const pending = ensureAdbServer('adb-b', { spawn });
    children[0]?.failWith('nope');
    await pending;
    await ensureAdbServer('adb-b', { spawn });
    expect(calls).toHaveLength(1);
  });

  it('another adb is another server (a version mismatch of the server is answered by the other adb)', async () => {
    const { spawn, calls, children } = fakeSpawn();
    const a = ensureAdbServer('adb-a', { spawn });
    const b = ensureAdbServer('adb-b', { spawn });
    expect(calls.map((call) => call.adbPath)).toEqual(['adb-a', 'adb-b']);
    for (const child of children) child.exitWith(0);
    await Promise.all([a, b]);
  });
});
