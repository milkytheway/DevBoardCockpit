import { test, expect } from '@playwright/test';
import { launchApp } from './harness';

/**
 * The terminal: **a connection that is opened is a terminal that is there**.
 *
 * ── Why this judgment is an end-to-end one ──
 *
 * → The unit tests judge the pieces ✓ (the profile ✓ · the credential ✓ ·
 *   the scope ✓) → but the defect the user reported was **"clicking the
 *   terminal does nothing"** ✓ → and that is a defect of the **chain** ✓:
 *   the click ✓ → the session on the host ✓ → the session on the page ✓.
 * → A chain has no unit ✓ → it has an end-to-end judgment ✓.
 *
 * ── The fake board is the board here ✓ ──
 *
 * → The fake device answers ✓ (it always does ✓) → the judgment does not
 *   need a real board ✓ → **it runs in CI** ✓.
 * → It is also the board whose isolation is at stake ✓ (the synthetic data
 *   must not take a real board's role ✓).
 */
test('the terminal of a connection comes up — the session is on the page', async () => {
  const launched = await launchApp({ env: { COCKPIT_FAKE: 'only' } });
  try {
    // → The terminal page ✓ (the stable hook ✓ — not the wording ✓).
    await launched.window.locator('[data-cockpit-page="terminal"]').click();

    // → **The connections of the board that is current** ✓ are listed ✓.
    const connection = launched.window
      .locator('.secondary__item', { hasText: 'fake board' })
      .first();
    await expect(connection).toBeVisible();

    // → The empty state is there before the click ✓ (the judgment knows what
    //   it is looking for ✓).
    await expect(launched.window.locator('.page-empty')).toHaveCount(1);

    // → Click it ✓ → the session opens on the host ✓ → **the terminal page
    //   shows it** ✓ (this is what was broken ✓ — the session was opened and
    //   the page stayed empty ✓).
    await connection.click();

    await expect(launched.window.locator('[data-testid^="terminal-pane-"]')).toHaveCount(1);
    await expect(launched.window.locator('.page-empty')).toHaveCount(0);
    // → The tab says **which** connection it is ✓ (the user has to know whose
    //   terminal they are looking at ✓).
    await expect(launched.window.locator('.terminal__tab-label')).toHaveText(/fake board/);
  } finally {
    await launched.close();
  }
});

/**
 * **No group without rows is drawn** ✓.
 *
 * → The sidebar used to draw a group for **every** board ✓ — and the group
 *   of a board that has no session was **empty** ✓ → it looked like a board
 *   that is there but has nothing ✗ (the screenshot of 2026-11-21 ✓).
 * → **Two fake boards** ✓ (the fake device can play several roles ✓) → the
 *   judgment has a board that is **not** the current one ✓ → without the rule
 *   its group would be drawn empty ✓.
 * → **No hardware is touched** ✓ (the fake device only ✓).
 */
test('the terminal page draws no group without rows', async () => {
  const launched = await launchApp({
    env: { COCKPIT_FAKE: 'only', COCKPIT_FAKE_PROFILES: 'fake-board,fake-target' },
  });
  try {
    await launched.window.locator('[data-cockpit-page="terminal"]').click();
    // → Wait for the sidebar to be there ✓ (it is filled by the host ✓).
    await expect(launched.window.locator('.secondary__group').first()).toBeVisible();

    const emptyGroups = await launched.window.evaluate(() =>
      [...document.querySelectorAll('.secondary__group')]
        .filter((group) => group.querySelectorAll('.secondary__item').length === 0)
        .map((group) => group.querySelector('.secondary__title span')?.textContent ?? ''),
    );
    expect(emptyGroups).toEqual([]);
  } finally {
    await launched.close();
  }
});

/**
 * **The actions of a row stand under the row** — measured in a real layout
 * engine.
 *
 * → Found on the real board on 2026-12-06: the row of the sampled serial
 *   port carried two actions, and they were drawn on top of the row's state
 *   chip — the row was one flex line that does not wrap, and the actions an
 *   item with a `100 %` basis in it.
 * → The fake board has no serial port, so no row here carries actions by
 *   itself. The markup the component renders for that row is added to a real
 *   row by hand (its shape is judged in `tests/web/shell-secondary-actions.test.tsx`)
 *   → **the sheet is the real one, and so is the layout** ✓.
 */
test('the actions of a sidebar row stand under the row, each on its own width', async () => {
  const launched = await launchApp({ env: { COCKPIT_FAKE: 'only' } });
  try {
    await launched.window.locator('[data-cockpit-page="terminal"]').click();
    const row = launched.window.locator('.secondary__row').first();
    await expect(row).toBeVisible();

    const geometry = await row.evaluate((el) => {
      const rect = (node) => {
        const r = node.getBoundingClientRect();
        return { x: r.x, y: r.y, w: r.width, h: r.height, sw: node.scrollWidth, cw: node.clientWidth };
      };
      const item = el.querySelector('.secondary__item');
      const before = item === null ? null : rect(item);
      // → The row of a sampled serial port carries a state chip beside its
      //   label (`nav.ts`): a long label and the chip of the paused state.
      const labelRow = el.querySelector('.secondary__label-row');
      const label = labelRow?.querySelector('.secondary__label') ?? null;
      if (label !== null) label.textContent = 'Serial · COM3';
      const chip = document.createElement('span');
      chip.className = 'state-chip state-chip--muted';
      chip.textContent = 'Sampling paused';
      labelRow?.appendChild(chip);
      // → The height of the row button once it carries the chip: the actions
      //   must not change it (they stand under the button).
      const withChip = item === null ? null : rect(item);
      const actions = document.createElement('div');
      actions.className = 'secondary__item-actions';
      for (const text of ['Pause sampling and open the terminal', 'Sample on another connection']) {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = 'btn btn--ghost btn--sm';
        button.textContent = text;
        actions.appendChild(button);
      }
      el.appendChild(actions);
      return {
        before,
        withChip,
        item: item === null ? null : rect(item),
        label: rect(label),
        chip: rect(chip),
        actions: rect(actions),
        buttons: [...actions.querySelectorAll('button')].map(rect),
        scroll: el.closest('.secondary__scroll') === null ? null : rect(el.closest('.secondary__scroll')),
      };
    });
    if (geometry.before === null || geometry.withChip === null || geometry.item === null || geometry.scroll === null) {
      throw new Error('the row has no row button, or the sidebar has no scroll area');
    }
    // → The label is not cut to make room for the chip: either the chip fits
    //   beside it, or it stands on the line under it (found on the real board
    //   on 2026-12-06: the port was cut to "C…").
    if (geometry.label === null || geometry.chip === null) {
      throw new Error('the row has no label row');
    }
    expect(geometry.label.sw, 'the label shows in full').toBeLessThanOrEqual(geometry.label.cw + 1);
    const beside = geometry.chip.x >= geometry.label.x + geometry.label.w - 1;
    const under = geometry.chip.y >= geometry.label.y + geometry.label.h - 1;
    expect(beside || under, 'the chip does not sit on top of the label').toBe(true);
    expect(geometry.chip.x + geometry.chip.w).toBeLessThanOrEqual(geometry.item.x + geometry.item.w + 1);
    // → The row button keeps its own line: the actions do not change its height.
    expect(Math.abs(geometry.item.h - geometry.withChip.h)).toBeLessThan(1);
    // → The actions start under it.
    expect(geometry.actions.y).toBeGreaterThanOrEqual(geometry.item.y + geometry.item.h);
    // → Neither button is squeezed (its content fits), both stay inside the
    //   width of the row button, and they do not overlap each other.
    const [first, second] = geometry.buttons;
    if (first === undefined || second === undefined) throw new Error('two buttons were added');
    for (const button of [first, second]) {
      expect(button.sw).toBeLessThanOrEqual(button.cw + 1);
      expect(button.x).toBeGreaterThanOrEqual(geometry.item.x - 1);
      expect(button.x + button.w).toBeLessThanOrEqual(geometry.item.x + geometry.item.w + 1);
    }
    const stacked = second.y >= first.y + first.h - 1;
    const sideBySide = second.x >= first.x + first.w - 1;
    expect(stacked || sideBySide, 'the two actions do not overlap').toBe(true);
    // → The sidebar does not grow a horizontal scrollbar.
    expect(geometry.scroll.sw).toBeLessThanOrEqual(geometry.scroll.cw + 1);
  } finally {
    await launched.close();
  }
});
