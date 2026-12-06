import { test, expect, type Page } from '@playwright/test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchApp } from './harness';

/**
 * First use, in a real Electron, on the fake board (`COCKPIT_FAKE=only`).
 *
 * ── What is judged ──
 *
 * A person who has **never** used this data directory opens the application:
 * the workbench is already laid out with the reading cards the board provides
 * (decision D15 of the plan, task 2.3). It happens **once** — what the person
 * changes afterwards is theirs. And the detail panel opens when a card's
 * title is clicked, the first time and the times after (measured on
 * 2026-12-06: react-grid-layout puts its drag placeholder over the pressed
 * card, and the release never reached the card — the panel opened in 1 click
 * out of 6).
 *
 * ── Why the judgments know almost no sentence ──
 *
 * The interface follows the language of the system, so a judgment that looks
 * for one sentence is green on one machine and red on another. Where a word
 * cannot be avoided both languages are accepted (the sentence of the
 * `'zh-Hans'` locale and the English one).
 */

/** The reading cards the workbench starts with (`DEFAULT_WORKBENCH` in `src/shared/layout.ts`) */
const DEFAULT_CARDS = ['board-identity', 'cpu-usage', 'gpu-npu', 'memory', 'thermal'];

/** The grid has this many columns (`src/shared/layout.ts`) */
const COLUMNS = 12;

type Unit = {
  cardId: string;
  connectionId: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
};

type Host = {
  cockpit: {
    layoutGet(): Promise<{ units: Unit[] }>;
    tagsStatus(): Promise<{ state: string; profileId?: string }>;
  };
};

function layoutUnits(page: Page): Promise<Unit[]> {
  return page.evaluate(() => (window as unknown as Host).cockpit.layoutGet().then((s) => s.units));
}

function statusOf(page: Page): Promise<{ state: string; profileId?: string }> {
  return page.evaluate(() => (window as unknown as Host).cockpit.tagsStatus());
}

/** The ids of the cards on the workbench, sorted */
function placedIds(page: Page): Promise<string[]> {
  return page.evaluate(() =>
    Array.from(document.querySelectorAll<HTMLElement>('.cockpit-card'))
      .map((el) => el.dataset['cardId'] ?? '')
      .sort(),
  );
}

/** Waits until the runtime samples a board */
async function waitForSampling(page: Page): Promise<void> {
  await expect.poll(async () => (await statusOf(page)).state, { timeout: 30_000 }).toBe('running');
}

/** The text of an element (the automated window is not painted — `innerText` is not reliable there) */
function textOf(page: Page, selector: string): Promise<string> {
  return page.evaluate(
    (sel) => document.querySelector(sel)?.textContent?.replace(/\s+/g, ' ').trim() ?? '',
    selector,
  );
}

function overlaps(a: Unit, b: Unit): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

test('first use: the workbench is laid out by itself, once; a card title opens its details', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-first-use-e2e-'));
  try {
    // ── The first launch: no layout file → the default workbench ──
    const first = await launchApp({
      userDataDir: root,
      env: { COCKPIT_FAKE: 'only' },
      firstRun: true,
    });
    try {
      await waitForSampling(first.window);
      await expect(first.window.locator('.cockpit-card')).toHaveCount(DEFAULT_CARDS.length, {
        timeout: 30_000,
      });
      expect(await placedIds(first.window)).toEqual(DEFAULT_CARDS);

      // The cells: only default cards, bound to the board that is sampled,
      // inside the grid, and never on top of each other
      const units = await layoutUnits(first.window);
      expect(units.map((u) => u.cardId).sort()).toEqual(DEFAULT_CARDS);
      const status = await statusOf(first.window);
      for (const unit of units) {
        expect(unit.connectionId).toBe(status.profileId ?? null);
        expect(unit.x).toBeGreaterThanOrEqual(0);
        expect(unit.y).toBeGreaterThanOrEqual(0);
        expect(unit.x + unit.w).toBeLessThanOrEqual(COLUMNS);
      }
      for (let i = 0; i < units.length; i += 1) {
        for (let j = i + 1; j < units.length; j += 1) {
          expect(overlaps(units[i] as Unit, units[j] as Unit)).toBe(false);
        }
      }

      // ── A card's title opens the detail panel — the first time … ──
      const handles = first.window.locator('[data-cockpit-drag-handle="true"]');
      const detail = first.window.locator('.detail');
      await handles.nth(0).click();
      await expect(detail).toHaveCount(1);
      await first.window.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      // … and on the next card (the second click used to be the one that was lost)
      await handles.nth(1).click();
      await expect(detail).toHaveCount(1);
      // … and again after it was closed
      await first.window.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      await handles.nth(0).click();
      await expect(detail).toHaveCount(1);
      await first.window.keyboard.press('Escape');
      await expect(detail).toHaveCount(0);
      // A drag does not open it
      const box = await handles.nth(2).boundingBox();
      if (box === null) throw new Error('the drag handle has no position');
      await first.window.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
      await first.window.mouse.down();
      await first.window.mouse.move(box.x + box.width / 2 + 200, box.y + box.height / 2 + 150, {
        steps: 10,
      });
      await first.window.mouse.up();
      await expect(detail).toHaveCount(0);

      // ── The picker names the board, its transport and the state; the fake board says it is synthetic ──
      const trigger = await textOf(first.window, '.device-picker__trigger');
      expect(trigger).toMatch(/fake-board/);
      expect(trigger).toMatch(/采样中|Sampling/i);
      await first.window.click('.device-picker__trigger');
      const rows = await first.window
        .locator('.device-picker__item')
        .evaluateAll((els) => els.map((el) => el.textContent?.replace(/\s+/g, ' ') ?? ''));
      expect(rows.some((row) => /fake-board/.test(row) && /合成数据|synthetic/i.test(row))).toBe(true);

      // ── … and the row is readable: the key on one line, its tags on that
      // line, the hint under them, the menu inside the window ──
      // (measured on 2026-12-06: the row was one line that could not wrap, so
      // the key, the tag and the hint were written vertically)
      const geometry = await first.window.evaluate(() => {
        const row = document.querySelector<HTMLElement>('.device-picker__item[data-cockpit-board]');
        if (row === null) return null;
        const rect = (el: Element | null) => {
          if (el === null) return null;
          const box = el.getBoundingClientRect();
          return { x: box.x, y: box.y, w: box.width, h: box.height };
        };
        return {
          key: rect(row.querySelector('.device-picker__key')),
          tags: Array.from(row.querySelectorAll('.device-picker__now'), rect),
          hint: rect(row.querySelector('.device-picker__hint')),
          menu: rect(row.closest('.device-picker__menu')),
          windowWidth: window.innerWidth,
        };
      });
      if (geometry === null || geometry.key === null || geometry.hint === null) {
        throw new Error('the row of the board has no key or no hint');
      }
      // One line of 12 px text is under 28 px high; three lines are over 45.
      expect(geometry.key.h).toBeLessThan(28);
      for (const tag of geometry.tags) {
        if (tag === null) throw new Error('a tag of the row has no position');
        expect(tag.w, 'a tag is wider than it is tall').toBeGreaterThan(tag.h);
        expect(Math.abs(tag.y + tag.h / 2 - (geometry.key.y + geometry.key.h / 2))).toBeLessThan(4);
      }
      expect(geometry.hint.y).toBeGreaterThanOrEqual(geometry.key.y + geometry.key.h);
      if (geometry.menu !== null) {
        expect(geometry.menu.x + geometry.menu.w).toBeLessThanOrEqual(geometry.windowWidth);
      }

      await first.window.keyboard.press('Escape');

      // ── What the person takes away stays away ──
      const before = await placedIds(first.window);
      await first.window.locator('.cockpit-card .card-menu > button').first().click();
      await first.window.locator('.card-menu__pop [role="menuitem"]').nth(1).click();
      await expect(first.window.locator('.cockpit-card')).toHaveCount(DEFAULT_CARDS.length - 1);
      const after = await placedIds(first.window);
      expect(before.filter((id) => !after.includes(id))).toHaveLength(1);
    } finally {
      await first.close();
    }

    // ── The second launch, the same directory: the layout that was left is the layout that comes back ──
    const second = await launchApp({
      userDataDir: root,
      env: { COCKPIT_FAKE: 'only' },
      firstRun: true,
    });
    try {
      await waitForSampling(second.window);
      // The card that was taken away does not come back
      await expect
        .poll(async () => (await placedIds(second.window)).length, { timeout: 20_000 })
        .toBe(DEFAULT_CARDS.length - 1);
      expect((await layoutUnits(second.window)).length).toBe(DEFAULT_CARDS.length - 1);
    } finally {
      await second.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('a person who already has a layout is not given one; an empty workbench can be set up with one click', async () => {
  // Without `firstRun` the harness writes an empty layout file before the
  // start: a returning person whose workbench is empty on purpose
  const launched = await launchApp({ env: { COCKPIT_FAKE: 'only' } });
  try {
    await waitForSampling(launched.window);
    // Nothing is placed for them, and nothing appears later
    await launched.window.waitForTimeout(1500);
    expect(await placedIds(launched.window)).toEqual([]);
    expect(await layoutUnits(launched.window)).toEqual([]);

    // The empty workbench offers the default one
    const setup = launched.window.getByRole('button', { name: /摆好默认卡片|default cards/i });
    await expect(setup).toBeVisible();
    await setup.click();
    await expect(launched.window.locator('.cockpit-card')).toHaveCount(DEFAULT_CARDS.length, {
      timeout: 15_000,
    });
    expect(await placedIds(launched.window)).toEqual(DEFAULT_CARDS);
    // … and it is written down
    expect((await layoutUnits(launched.window)).map((u) => u.cardId).sort()).toEqual(DEFAULT_CARDS);
  } finally {
    await launched.close();
  }
});

/**
 * **A person whose last session ended on another connection of a board gets
 * the workbench back.**
 *
 * Measured on the real board on 2026-12-06: the sampling had been moved to
 * the serial port of the board, the application was closed, and the next
 * launch sampled ADB — the work area was empty ("no cards yet"), although
 * the layout file held every cell: they were bound to the connection of the
 * session before, and a new process did not take them.
 *
 * The fake device plays two boards here (two connections); the launch samples
 * the first one, as a real launch samples the first connection of the board.
 */
test('a person whose last session ended on another connection of a board gets the workbench back', async () => {
  const root = mkdtempSync(join(tmpdir(), 'cockpit-first-use-e2e-'));
  const env = { COCKPIT_FAKE: 'only', COCKPIT_FAKE_PROFILES: 'fake-board,fake-target' };
  try {
    // ── The session before: it ends while another connection is sampled ──
    const first = await launchApp({ userDataDir: root, env, firstRun: true });
    try {
      await waitForSampling(first.window);
      await expect(first.window.locator('.cockpit-card')).toHaveCount(DEFAULT_CARDS.length, {
        timeout: 30_000,
      });
      await first.window.click('.device-picker__trigger');
      await first.window.locator('[data-cockpit-board="fake-target"]').first().click();
      await expect
        .poll(async () => (await statusOf(first.window)).profileId, { timeout: 30_000 })
        .toBe('fake-target');
      // → The cells are on the other connection now, and it is written down
      await expect
        .poll(
          async () => (await layoutUnits(first.window)).map((u) => u.connectionId),
          { timeout: 20_000 },
        )
        .toEqual(DEFAULT_CARDS.map(() => 'fake-target'));
    } finally {
      await first.close();
    }

    // ── The next launch samples the first connection again ──
    const second = await launchApp({ userDataDir: root, env, firstRun: true });
    try {
      await waitForSampling(second.window);
      const sampled = (await statusOf(second.window)).profileId;
      expect(sampled, 'the launch samples the first connection of the board').toBe('fake-board');
      // → **The workbench is back** — the cells followed the connection
      await expect(second.window.locator('.cockpit-card')).toHaveCount(DEFAULT_CARDS.length, {
        timeout: 30_000,
      });
      expect(await placedIds(second.window)).toEqual(DEFAULT_CARDS);
      expect((await layoutUnits(second.window)).map((u) => u.connectionId)).toEqual(
        DEFAULT_CARDS.map(() => sampled),
      );
    } finally {
      await second.close();
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
