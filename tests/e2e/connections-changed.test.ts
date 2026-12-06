import { test, expect } from '@playwright/test';
import { launchApp } from './harness';

/**
 * **The picker shows the connected board without any click** (finding N1).
 *
 * Measured on the real board (2026-12-05): the application was already
 * sampling ("sampling" from 9 s) while the picker kept saying "not connected" for
 * 87 s, and in the open menu no entry was marked as the current one — until something
 * happened to refresh the list. The rule now: every main-side mutation
 * point pushes `connections:changed`, and the shell re-fetches when the
 * runtime's profile changes.
 *
 * → The fake board plays the board ✓ (`COCKPIT_FAKE=only` ✓ — it always
 *   connects ✓, so the runtime reaches `running` on its own ✓, no hardware
 *   needed ✓).
 * → **Nobody clicks anything first** ✓ — the assertion waits for the
 *   trigger to name the board by itself ✓ (the acceptance judgement: the
 *   picker shows the board within seconds of the runtime being up ✓).
 *
 * → It follows `board-switch.test.ts` and runs with the rest of the e2e
 *   suite (measured on 2026-12-06 ✓: green in ~1 s ✓ — the event arrives
 *   long before the 30 s the assertion allows ✓).
 */
test('the picker names the connected board without a click once the runtime runs', async () => {
  const launched = await launchApp({ env: { COCKPIT_FAKE: 'only' } });
  try {
    const trigger = launched.window.locator('.device-picker__trigger');
    // → The runtime reaches `running` on its own ✓ → the picker follows ✓
    //   (the boot-time fetch alone would keep it on "not connected" ✗).
    await expect(trigger).toContainText('fake-board', { timeout: 30_000 });

    // → And the open menu marks it current ✓ (the walkthrough measured: no
    //   entry was marked as the current one ✗). This is the first click of the test —
    //   the naming above already happened without one.
    await trigger.click();
    await expect(launched.window.locator('.device-picker__item.is-current')).toContainText(
      'fake-board',
    );
    await expect(
      launched.window.locator('[data-cockpit-board="fake-board"]'),
    ).toHaveAttribute('aria-selected', 'true');
  } finally {
    await launched.close();
  }
});
