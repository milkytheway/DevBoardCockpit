import { test, expect } from '@playwright/test';
import { launchApp } from './harness';

/**
 * The error code has to survive the bridge between the host and the shell.
 *
 * ── Why this judgment runs in a **real Electron** and not in a unit test ──
 *
 * → **Measured** on the Electron of this repository (34.5.8 ✓): the context
 *   bridge **rebuilds** a thrown error on the far side ✓ → only `message`
 *   and `stack` survive ✓ → the `code` ✓ the `detail` ✓ the `scope` ✓ and
 *   even the `name` are **gone** ✓.
 * → The error code is **the handle the agent gets** ✓ → if it is lost at the
 *   boundary ✓ → **every** failure reaches the pop-up as `INTERNAL` ✓ → the
 *   whole point of this version is gone ✓.
 * → A unit test cannot see this ✓ (it mocks `ipcRenderer` ✓ → the error is
 *   never rebuilt ✓ → the code "survives" ✓ → the guard would be a guard that
 *   guards nothing ✓).
 * → So the guard has to run **in the application** ✓.
 *
 * ── What it checks ──
 *
 * → The thrown error carries the **message** ✓ (that is what the bridge
 *   keeps ✓).
 * → The **code** is there ✓ — the preload keeps the payload of every failed
 *   invoke ✓ and hands it back ✓ (`failureFor` ✓).
 */
test('the code of a failure survives the bridge to the shell', async () => {
  const launched = await launchApp({ env: { COCKPIT_FAKE: 'only' } });
  try {
    const result = await launched.window.evaluate(async () => {
      const cockpit = (
        window as unknown as {
          cockpit: {
            devicesSelect(key: string): Promise<void>;
            failureFor(message: string): { code: string; message: string } | undefined;
          };
        }
      ).cockpit;

      let message = '';
      try {
        // → **A board that does not exist** ✓ → the host says so ✓ →
        //   `IPC_INVALID_PAYLOAD` ✓ — a failure that does not depend on the
        //   hardware of the machine ✓ (a serial port or a board that may or
        //   may not be plugged in ✓ would make this judgment flaky ✓).
        await cockpit.devicesSelect('no-such-board');
      } catch (err) {
        message = err instanceof Error ? err.message : String(err);
      }

      return { message, kept: cockpit.failureFor(message) };
    });

    // → The message crosses ✓ (the bridge keeps it ✓).
    expect(result.message).toContain('no such device');

    // → And the code is there ✓ — the thrown error alone would not have it ✓.
    expect(result.kept?.code).toBe('IPC_INVALID_PAYLOAD');
    expect(result.kept?.message).toContain('no such device');
  } finally {
    await launched.close();
  }
});
