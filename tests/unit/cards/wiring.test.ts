import { describe, it, expect } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createCardWiring } from '../../../src/main/cards/wiring';
import type { CardPermissions } from '../../../src/main/cards/permissions';
import type { AppErrorPayload } from '../../../src/shared/errors';
import type { PackView } from '../../../src/main/tags/pack-view';
import type { LayoutUnit } from '../../../src/shared/layout';

/**
 * The **wiring** of the card host.
 *
 * Why this layer needs its own test:
 *
 * Every module can be right and the assembly still be wrong — that is not a
 * hypothesis, it is what happened in this round:
 *
 * | Symptom | Whose fault it was |
 * |---|---|
 * | the card area stayed blank | the `frame-src` of the CSP of the shell (not in the card module) |
 * | `window.cockpit` was always undefined | the injected URL missed the instance id (not in the card module) |
 * | editing a file made the card "invalid" | the list of ids that the wiring layer hands to the validator |
 *
 * → The tests of the single modules do not cover the **wiring**, so the wiring
 * needs its own test.
 */

/**
 * The "not verified" of **rule 5** (a hole that was exposed when the
 * application was installed on 2026-11-19).
 *
 * The symptom:
 *
 * After the installation `list_cards` reported: **every card that can write
 * to the board has `status: "degraded"`** — while `degraded: false`,
 * `missing_tags: []` and `unreadable_tags: []` are all empty, which
 * **contradicts itself** and makes an agent read it as "this card is broken".
 *
 * The cause:
 *
 * ① The validation route through the registry hard-codes `availableActions`
 *    to `null`, so **rule 5 always takes the "not verified" branch** and
 *    **always carries a warning**, and `status` counts a **warning** as
 *    degraded, so **the card is degraded right after the installation**.
 * ② **The card is validated at startup**, when the board is not connected
 *    yet, so even a real table cannot be obtained, and **it is not recomputed
 *    after the connection**, so the **warning stays forever**.
 *
 * The route of `validate_card` in MCP, on the other hand, is given a **real
 * table**, so **one product had two answers** — invisible during the
 * development and only exposed after the installation.
 *
 * The fix: **the route through the registry is given a real table as well**
 * and **it is scanned once more after the connection**.
 */
describe('rule 5 · "not verified" may not stay forever', () => {
  it('**the board is connected → the route through the registry does not report "not verified"** (the same wording as the validate_card of MCP)', () => {
    const fx = fixtureWithWrite();
    try {
      const wiring = createCardWiring({
        roots: [{ dir: fx.roots, kind: 'user' }],
        runtime: { readings: () => [], subscribe: () => () => undefined },
        broadcast: () => undefined,
        currentConnectionId: () => 'board-a',
        permsFor: () => ({ read: [], write: ['led.set'] }),
        // **The board pack is bound → a real table is given**
        availableActions: () => ['led.set'],
        packView: () => null,
        // **The two things the wiring layer needs** (the storage directory, the layout
// file — the same as in `wiringOf`)
        storageDir: fx.storageDir,
        layoutFile: join(fx.base, 'layout.json'),
      });
      wiring.refresh();
      const card = wiring.registry.cards().find((c) => c.manifest.id === 'write-card');
      const warnings = card?.issues.filter((i) => i.severity === 'warning') ?? [];
      expect(warnings, 'with the board connected it may not say "not verified"').toEqual([]);
    } finally {
      fx.cleanup();
    }
  });

  it('**offline → it is a warning, not an error** ("not verified" is not "not valid")', () => {
    const fx = fixtureWithWrite();
    try {
      const wiring = createCardWiring({
        roots: [{ dir: fx.roots, kind: 'user' }],
        runtime: { readings: () => [], subscribe: () => () => undefined },
        broadcast: () => undefined,
        currentConnectionId: () => 'board-a',
        permsFor: () => ({ read: [], write: ['led.set'] }),
        // **Offline → null**
        availableActions: () => null,
        packView: () => null,
        // **The two things the wiring layer needs** (the same as in `wiringOf`)
        storageDir: fx.storageDir,
        layoutFile: join(fx.base, 'layout.json'),
      });
      wiring.refresh();
      const card = wiring.registry.cards().find((c) => c.manifest.id === 'write-card');
      const warnings = card?.issues.filter((i) => i.severity === 'warning') ?? [];
      expect(warnings.length, 'offline it has to say "not verified"').toBeGreaterThan(0);
      const errors = card?.issues.filter((i) => i.severity === 'error') ?? [];
      expect(errors, '"not verified" is not "not valid"').toEqual([]);
    } finally {
      fx.cleanup();
    }
  });
});

interface Fixture {
  base: string;
  roots: string;
  storageDir: string;
  cleanup: () => void;
}

function fixture(): Fixture {
  const base = mkdtempSync(join(tmpdir(), 'card-wiring-'));
  const roots = join(base, 'cards');
  const storageDir = join(base, 'card-storage');
  mkdirSync(join(roots, 'cpu-usage'), { recursive: true });
  writeFileSync(
    join(roots, 'cpu-usage', 'manifest.json'),
    JSON.stringify({
      apiVersion: 'devboard/v1',
      kind: 'Card',
      id: 'cpu-usage',
      name: 'CPU usage',
      version: '1.0.0',
      description: 'shows the total CPU usage',
      entry: 'index.html',
      requires: { tags: ['cpu.usage'] },
      layout: { w: 3, h: 2, min_w: 2, min_h: 1 },
      permissions: { read: ['cpu.usage'], write: [] },
      actions: [],
    }),
    'utf8',
  );
  writeFileSync(join(roots, 'cpu-usage', 'index.html'), '<!doctype html><html></html>', 'utf8');
  return {
    base,
    roots,
    storageDir,
    cleanup: () => rmSync(base, { recursive: true, force: true }),
  };
}

const PERMS: CardPermissions = { read: ['cpu.usage'], write: [] };

/** A card **with write permissions** (rule 5 only fires for a card that has write permissions) */
function fixtureWithWrite(): Fixture {
  const fx = fixture();
  mkdirSync(join(fx.roots, 'write-card'), { recursive: true });
  writeFileSync(
    join(fx.roots, 'write-card', 'manifest.json'),
    JSON.stringify({
      apiVersion: 'devboard/v1',
      kind: 'Card',
      id: 'write-card',
      name: 'a card that writes to the board',
      version: '1.0.0',
      entry: 'index.html',
      requires: {},
      permissions: { read: [], write: ['led.set'] },
      actions: [],
    }),
    'utf8',
  );
  writeFileSync(join(fx.roots, 'write-card', 'index.html'), '<!doctype html><html></html>', 'utf8');
  return fx;
}

function wiringOf(fx: Fixture, opts: { connectionId?: () => string | null } = {}) {
  return createCardWiring({
    roots: [{ dir: fx.roots, kind: 'user' }],
    runtime: { readings: () => [], subscribe: () => () => undefined },
    broadcast: () => undefined,
    currentConnectionId: opts.connectionId ?? (() => 'board-a'),
    permsFor: () => PERMS,
    packView: () => null,
    storageDir: fx.storageDir,
    layoutFile: join(fx.base, 'layout.json'),
  });
}

/* ── The default workbench (decision D15: seed once) ────────────────────────
   A new user used to get an empty grid ✗. The seed places the five shipped
   cards once — and only when the layout **file is absent** (a user who
   deliberately removed every card must not get them back).
   ─────────────────────────────────────────────────────────────────────── */

/** A thermal card (it reads `temp.soc` — the pack may or may not provide it) */
function fixtureWithThermal(): Fixture {
  const fx = fixture();
  mkdirSync(join(fx.roots, 'thermal'), { recursive: true });
  writeFileSync(
    join(fx.roots, 'thermal', 'manifest.json'),
    JSON.stringify({
      apiVersion: 'devboard/v1',
      kind: 'Card',
      id: 'thermal',
      name: 'Thermal',
      version: '1.0.0',
      entry: 'index.html',
      requires: {},
      layout: { w: 3, h: 3 },
      permissions: { read: ['temp.soc'], write: [] },
      actions: [],
    }),
    'utf8',
  );
  writeFileSync(join(fx.roots, 'thermal', 'index.html'), '<!doctype html><html></html>', 'utf8');
  return fx;
}

/** A pack view: which tags the current board pack provides */
function packOf(provides: string[]): PackView | null {
  if (provides.length === 0) return null;
  return {
    id: 'rk3588-atk',
    name: 'rk3588-atk',
    version: '1.0.0',
    poll_groups: [],
    readers: provides.map((tag, i) => ({
      id: `r${i}`,
      kind: 'file_read',
      args: {},
      provides: [tag],
      poll_group: null,
      interval_ms: null,
    })),
    actions: [],
  };
}

function wiringForSeed(
  fx: Fixture,
  opts: {
    connectionId?: () => string | null;
    pack?: () => PackView | null;
  } = {},
) {
  return createCardWiring({
    roots: [{ dir: fx.roots, kind: 'user' }],
    runtime: { readings: () => [], subscribe: () => () => undefined },
    broadcast: () => undefined,
    currentConnectionId: opts.connectionId ?? (() => 'board-a'),
    // → **The permissions are one per card** ✓ (the manifest decides ✓) — the
    //   thermal card reads `temp.soc` ✓, the others `cpu.usage` ✓.
    permsFor: (cardId) => (cardId === 'thermal' ? { read: ['temp.soc'], write: [] } : PERMS),
    packView: opts.pack ?? (() => packOf(['cpu.usage', 'mem.usage', 'temp.soc', 'gpu.usage'])),
    storageDir: fx.storageDir,
    layoutFile: join(fx.base, 'layout.json'),
  });
}

describe('the card wiring · the default workbench is seeded once', () => {
  it('**no layout file → the seed is written and true comes back** (the first connect gives a laid-out workbench)', () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx);
      wiring.refresh();
      const file = join(fx.base, 'layout.json');
      expect(existsSync(file)).toBe(false);
      expect(wiring.layoutSeedIfAbsent()).toBe(true);
      expect(existsSync(file)).toBe(true);
      const units = wiring.layoutGet().units;
      // cpu-usage and memory are candidates of the pack → seeded, bound to the connection
      expect(units.some((u) => u.cardId === 'cpu-usage')).toBe(true);
      expect(units.every((u) => u.connectionId === 'board-a')).toBe(true);
    } finally {
      fx.cleanup();
    }
  });

  it('**seeding happens once** (the second call does not touch the file)', () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx);
      wiring.refresh();
      expect(wiring.layoutSeedIfAbsent()).toBe(true);
      const before = readFileSync(join(fx.base, 'layout.json'), 'utf8');
      expect(wiring.layoutSeedIfAbsent()).toBe(false);
      expect(readFileSync(join(fx.base, 'layout.json'), 'utf8')).toBe(before);
    } finally {
      fx.cleanup();
    }
  });

  it('**an existing file is never touched, even with zero units** (a user who removed every card keeps their empty workbench)', () => {
    const fx = fixtureWithThermal();
    try {
      const file = join(fx.base, 'layout.json');
      writeFileSync(
        file,
        JSON.stringify({ version: 3, units: [], density: 'comfortable', promoted: null, updatedAt: 1 }),
        'utf8',
      );
      const wiring = wiringForSeed(fx);
      wiring.refresh();
      expect(wiring.layoutSeedIfAbsent()).toBe(false);
      expect(wiring.layoutGet().units).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });

  it('**a card whose tags the pack does not provide is not seeded** (candidates are filtered by `missingTags`)', () => {
    const fx = fixtureWithThermal();
    try {
      // The pack provides the cpu and mem tags only — the thermal card is unsupported
      const wiring = wiringForSeed(fx, { pack: () => packOf(['cpu.usage', 'mem.usage']) });
      wiring.refresh();
      expect(wiring.layoutSeedIfAbsent()).toBe(true);
      const units = wiring.layoutGet().units;
      expect(units.some((u) => u.cardId === 'thermal')).toBe(false);
      expect(units.some((u) => u.cardId === 'cpu-usage')).toBe(true);
    } finally {
      fx.cleanup();
    }
  });

  it('**reset replaces only the cells of the current connection** (other connections and uninstalled cards keep theirs)', () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx);
      wiring.refresh();
      const cell = (over: Partial<LayoutUnit>): LayoutUnit => ({
        cardId: 'cpu-usage',
        connectionId: 'board-a',
        x: 0,
        y: 0,
        w: 3,
        h: 2,
        ...over,
      });
      // → The cells are written **into the file directly** ✓ — the wiring's
      //   own `layoutSet` re-binds the cells of installed cards onto the
      //   current connection ✓ (the guard of 2026-12-06 ✓), so a board-b
      //   cell of cpu-usage can only be arranged through the file ✓.
      const file = join(fx.base, 'layout.json');
      writeFileSync(
        file,
        JSON.stringify({
          version: 3,
          units: [
            // the current connection: a hand-moved cell (reset must replace it)
            cell({ x: 7, y: 5 }),
            // another connection: untouched (parked far below so the fresh seed keeps its first free spot)
            cell({ cardId: 'cpu-usage', connectionId: 'board-b', x: 0, y: 9 }),
            // an uninstalled card: untouched
            cell({ cardId: 'not-installed', connectionId: 'board-a', x: 6, y: 9 }),
          ],
          density: 'comfortable',
          promoted: null,
          updatedAt: 0,
        }),
        'utf8',
      );

      const state = wiring.layoutResetDefault();

      const current = state.units.filter((u) => u.cardId === 'cpu-usage' && u.connectionId === 'board-a');
      expect(current).toHaveLength(1);
      // **The fresh seed** — not the hand-moved position any more
      expect(current[0]).toMatchObject({ x: 0, y: 0 });
      // The other connection keeps its cell
      expect(state.units.some((u) => u.cardId === 'cpu-usage' && u.connectionId === 'board-b')).toBe(true);
      // The uninstalled card keeps its cell
      expect(state.units.some((u) => u.cardId === 'not-installed')).toBe(true);
    } finally {
      fx.cleanup();
    }
  });

  it('**a kept cell that sits where a default card belongs does not push the default cards away** (it is parked below the default workbench)', () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx);
      wiring.refresh();
      const file = join(fx.base, 'layout.json');
      writeFileSync(
        file,
        JSON.stringify({
          version: 3,
          units: [
            // the current connection: a hand-moved cell (reset must replace it)
            { cardId: 'cpu-usage', connectionId: 'board-a', x: 7, y: 5, w: 3, h: 2 },
            // another connection, sitting exactly where the default CPU card belongs
            { cardId: 'cpu-usage', connectionId: 'board-b', x: 0, y: 0, w: 3, h: 2 },
            // an uninstalled card, in the way of the second default card
            { cardId: 'not-installed', connectionId: 'board-a', x: 6, y: 0, w: 2, h: 2 },
          ],
          density: 'comfortable',
          promoted: null,
          updatedAt: 0,
        }),
        'utf8',
      );

      const state = wiring.layoutResetDefault();

      // **The default positions are the default positions** — whatever else
      // the file held (the promise of "restore the default layout")
      const seeded = state.units.filter((u) => u.cardId === 'cpu-usage' && u.connectionId === 'board-a');
      expect(seeded).toHaveLength(1);
      expect(seeded[0]).toMatchObject({ x: 0, y: 0, w: 5, h: 3 });
      // The kept cells are still there — and none of them covers a default card
      const kept = state.units.filter((u) => u.connectionId === 'board-b' || u.cardId === 'not-installed');
      expect(kept).toHaveLength(2);
      for (const cell of kept) {
        expect(
          seeded.some(
            (s) => cell.x < s.x + s.w && s.x < cell.x + cell.w && cell.y < s.y + s.h && s.y < cell.y + cell.h,
          ),
        ).toBe(false);
      }
    } finally {
      fx.cleanup();
    }
  });
});

describe('the card wiring · the host tells which readings this board does not provide', () => {
  it('**list() carries the display name and the unsupported patterns**', () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx, { pack: () => packOf(['cpu.usage']) });
      wiring.refresh();
      const rows = wiring.list();
      const cpu = rows.find((r) => r.cardId === 'cpu-usage');
      const thermal = rows.find((r) => r.cardId === 'thermal');
      expect(cpu?.name).toBe('CPU usage');
      expect(cpu?.unsupportedTags).toEqual([]);
      expect(thermal?.name).toBe('Thermal');
      expect(thermal?.unsupportedTags).toEqual(['temp.soc']);
    } finally {
      fx.cleanup();
    }
  });

  it('**no board connected → nothing is judged unsupported** (not judged, not guessed)', () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx, { pack: () => null });
      wiring.refresh();
      const thermal = wiring.list().find((r) => r.cardId === 'thermal');
      expect(thermal?.unsupportedTags).toEqual([]);
    } finally {
      fx.cleanup();
    }
  });

  it('**degradation() lists every unsupported pattern as not_found** (the whole chain: wiring → session → tags)', async () => {
    const fx = fixtureWithThermal();
    try {
      const wiring = wiringForSeed(fx, { pack: () => packOf(['cpu.usage']) });
      wiring.refresh();
      const thermal = wiring.list().find((r) => r.cardId === 'thermal');
      expect(thermal).toBeDefined();
      wiring.sessions.open(thermal!.instanceId, 'thermal', 'board-a');
      const res = await wiring.handleRequest({
        instanceId: thermal!.instanceId,
        id: 'r1',
        // **The card API is `cockpit.degradation()`** ✓ (the host method name ✓)
        method: 'degradation',
        args: {},
      });
      expect(res.ok).toBe(true);
      expect(res.value).toEqual([
        { tag: 'temp.soc', reason: 'not_found', detail: 'the board pack does not provide this tag' },
      ]);
    } finally {
      fx.cleanup();
    }
  });
});

describe('the card wiring · rule 2 (the id is unique worldwide)', () => {
  it('**a second refresh does not judge the card itself as a duplicate**', () => {
    const fx = fixture();
    try {
      const wiring = wiringOf(fx);
      wiring.refresh();
      expect(wiring.list()[0]?.degraded).toBe(false);
      // **Once again** — "edit the file and it takes effect" is the central action,
      // and the hot reload necessarily triggers a second refresh
      wiring.refresh();
      expect(wiring.list()[0]?.degraded).toBe(false);
    } finally {
      fx.cleanup();
    }
  });

  it('two cards **really** share an id → the second one has to be reported', () => {
    const fx = fixture();
    try {
      mkdirSync(join(fx.roots, 'other'), { recursive: true });
      writeFileSync(
        join(fx.roots, 'other', 'manifest.json'),
        JSON.stringify({
          apiVersion: 'devboard/v1',
          kind: 'Card',
          id: 'cpu-usage', // ← **the same id**
          name: 'another one',
          version: '1.0.0',
          description: 'x',
          entry: 'index.html',
          permissions: { read: [], write: [] },
          actions: [],
        }),
        'utf8',
      );
      writeFileSync(join(fx.roots, 'other', 'index.html'), '<!doctype html><html></html>', 'utf8');
      const wiring = wiringOf(fx);
      wiring.refresh();
      const degraded = wiring.list().filter((c) => c.degraded);
      expect(degraded.length).toBeGreaterThan(0);
    } finally {
      fx.cleanup();
    }
  });
});

describe('the card wiring · the lifecycle of a session', () => {
  it('the connection changed → **the session of the old instance is closed** (a subscription does not hang around forever)', () => {
    const fx = fixture();
    try {
      let connectionId: string | null = 'board-a';
      const wiring = wiringOf(fx, { connectionId: () => connectionId });
      wiring.refresh();
      const first = wiring.list()[0];
      expect(first).toBeDefined();
      wiring.sessions.open(first!.instanceId, 'cpu-usage', connectionId);

      connectionId = 'board-b';
      const second = wiring.list()[0];
      expect(second?.instanceId).not.toBe(first?.instanceId);
      expect(wiring.sessions.get(first!.instanceId)).toBeUndefined();
    } finally {
      fx.cleanup();
    }
  });
});

/**
 * **The cells of the work area follow the connection.**
 *
 * ── The kind of bug it prevents ──
 *
 * → A cell is bound to `(cardId, connectionId)` ✓ (contract `spec/03` §7 ✓)
 *   and the instances of the cards carry the **current** connection ✓ → when
 *   the connection changes ✓ the cell has to follow it ✓ (**otherwise the card
 *   is not placed any more** ✗ → it disappears from the main area ✗).
 * → The re-binding used to happen **only when the person switched the board
 *   by hand** ✗ — and the board that connects **on its own** at start ✗ (the
 *   usual case ✓) changed the connection id ✗ while the cells kept the old
 *   one ✗ → the card was gone ✗ (found on 2026-11-22 ✓).
 * → The path that matters is the one nobody clicks ✓: the runtime binds on
 *   its own ✓ → the cells have to follow it ✓.
 */
describe('the card wiring · the cells of the work area follow the connection', () => {
  it('**the board connects on its own → the cell follows it** (the card may not disappear ✗)', () => {
    const fx = fixture();
    try {
      // → **Nothing is connected yet** ✓ (the runtime has not bound ✗)
      let connectionId: string | null = null;
      const wiring = wiringOf(fx, { connectionId: () => connectionId });
      wiring.refresh();
      // → The card is placed while nothing is connected ✓ (the cell carries
      //   no connection ✓)
      wiring.layoutSet({
        version: 3,
        units: [{ cardId: 'cpu-usage', connectionId: null, x: 2, y: 1, w: 3, h: 2 }],
        density: 'comfortable',
        promoted: null,
        updatedAt: 0,
      });
      expect(wiring.layoutGet().units[0]?.connectionId).toBeNull();

      // → **The board connects** ✓ (the runtime binds on its own ✓ — nobody
      //   clicked anything ✗)
      connectionId = 'board-a';
      wiring.list();

      expect(
        wiring.layoutGet().units[0]?.connectionId,
        'the cell has to follow the connection — otherwise the card is not placed any more',
      ).toBe('board-a');
      // → **The position is kept** ✓ (the position is a fact about the card ✓)
      expect(wiring.layoutGet().units[0]).toMatchObject({ x: 2, y: 1, w: 3, h: 2 });
    } finally {
      fx.cleanup();
    }
  });

  /**
   * **Measured on the real board on 2026-12-06** ✓: the session before ended
   * while the sampling was on the serial connection of the board ✓ → the next
   * launch sampled the ADB connection of the same board ✓ → the work area was
   * **empty** ✗ ("no cards yet" ✗) — although the layout file held every cell
   * ✓, bound to the connection of the session before ✗.
   *
   * → The re-binding starts from `null` in every process ✓ → it only moves
   *   cells that carry **no** connection ✗ → cells left on a connection stayed
   *   there for good ✗.
   * → **The first board a process samples takes the cells of the session
   *   before** ✓ — the same thing a switch by hand does ✓ (the cells follow
   *   the connection that is sampled, whatever connection it is ✓).
   */
  it('**the cells the session before left on another connection come back with the first board that connects** (measured 2026-12-06 ✓)', () => {
    const fx = fixture();
    try {
      // → The session before: everything sits on the connection it ended on
      const before = wiringOf(fx, { connectionId: () => 'board-serial' });
      before.refresh();
      before.layoutSet({
        version: 3,
        units: [{ cardId: 'cpu-usage', connectionId: 'board-serial', x: 0, y: 0, w: 5, h: 3 }],
        density: 'comfortable',
        promoted: null,
        updatedAt: 0,
      });

      // → The next launch: a new process over the same data directory ✓ and
      //   another connection of the board ✓
      let connectionId: string | null = null;
      const after = wiringOf(fx, { connectionId: () => connectionId });
      after.refresh();
      // (the page asks for the cards while nothing is connected yet ✓)
      after.list();
      connectionId = 'board-adb';
      after.list();

      expect(
        after.layoutGet().units,
        'the cell follows — otherwise the work area of a returning person is empty',
      ).toEqual([expect.objectContaining({ cardId: 'cpu-usage', connectionId: 'board-adb', x: 0, y: 0, w: 5, h: 3 })]);
    } finally {
      fx.cleanup();
    }
  });

  it('**a switch afterwards moves only the cells of the connection that is left** (a cell kept for another connection stays kept)', () => {
    const fx = fixture();
    try {
      let connectionId: string | null = 'board-a';
      const wiring = wiringOf(fx, { connectionId: () => connectionId });
      wiring.refresh();
      wiring.list();
      wiring.layoutSet({
        version: 3,
        units: [
          { cardId: 'cpu-usage', connectionId: 'board-a', x: 0, y: 0, w: 3, h: 2 },
          { cardId: 'not-installed', connectionId: 'board-old', x: 0, y: 4, w: 3, h: 2 },
        ],
        density: 'comfortable',
        promoted: null,
        updatedAt: 0,
      });

      connectionId = 'board-b';
      wiring.list();

      expect(wiring.layoutGet().units).toEqual([
        expect.objectContaining({ cardId: 'cpu-usage', connectionId: 'board-b' }),
        expect.objectContaining({ cardId: 'not-installed', connectionId: 'board-old' }),
      ]);
    } finally {
      fx.cleanup();
    }
  });

  it('**the connection is lost → the cell follows it back** (the card stays in the work area ✓)', () => {
    const fx = fixture();
    try {
      let connectionId: string | null = 'board-a';
      const wiring = wiringOf(fx, { connectionId: () => connectionId });
      wiring.refresh();
      wiring.layoutSet({
        version: 3,
        units: [{ cardId: 'cpu-usage', connectionId: 'board-a', x: 0, y: 0, w: 3, h: 2 }],
        density: 'comfortable',
        promoted: null,
        updatedAt: 0,
      });

      // → The page asks for the cards ✓ (the wiring sees the connection ✓)
      wiring.list();

      // → **The board is gone** ✓ (the connection failed ✗)
      connectionId = null;
      wiring.list();

      expect(wiring.layoutGet().units[0]?.connectionId).toBeNull();    } finally {
      fx.cleanup();
    }
  });

  /**
   * **Measured on 2026-12-06** ✓ (a real board that connects on its own in the
   * first second after the launch ✓ — four e2e judgments were red ✓, with a
   * different subset every run ✓):
   *
   * → 0.6 s: a card is placed ✓ → the work area shows it ✓.
   * → 3.5 s: **the card is gone** ✓ and it never comes back ✗.
   * → The page had read its card list **while nothing was connected** ✓ → the
   *   instances carried `null` ✓. The board connected ✓ and the next `list()`
   *   consumed the transition ✓ (`null → board-adb` ✓). The click of the
   *   person was built from the **instance of the earlier list** ✓ → the cell
   *   was written as `(card, null)` ✓ → no instance carries `null` any more ✗
   *   → the cell matches nothing ✗ → the card is not placed any more ✗.
   * → `rebind` cannot help here ✓ — it only follows a transition it **sees** ✓.
   */
  it('**a card placed from a card list that is one step behind → the cell follows the connection anyway** (measured 2026-12-06 ✓)', () => {
    const fx = fixture();
    try {
      let connectionId: string | null = null;
      const wiring = wiringOf(fx, { connectionId: () => connectionId });
      wiring.refresh();
      // → The page reads the cards **while nothing is connected** ✓
      expect(wiring.list()[0]?.connectionId).toBeNull();
      // → The board connects on its own ✓ · the page asks again ✓ → the
      //   transition is **consumed** here ✓ (this is the start-up path ✓)
      connectionId = 'board-a';
      expect(wiring.list()[0]?.connectionId).toBe('board-a');
      // → …and the click that was already on its way arrives **now** ✓ — built
      //   from the instance of the first list ✓ (`connectionId: null` ✓)
      wiring.layoutSet({
        version: 3,
        units: [{ cardId: 'cpu-usage', connectionId: null, x: 2, y: 1, w: 3, h: 2 }],
        density: 'comfortable',
        promoted: null,
        updatedAt: 0,
      });
      // → The cell has to sit where the instance is ✓ — **no matter in which
      //   order the two messages arrived** ✓
      expect(
        wiring.layoutGet().units[0]?.connectionId,
        'the cell is bound to the connection the runtime is on now',
      ).toBe('board-a');
      expect(wiring.layoutGet().units[0]).toMatchObject({ cardId: 'cpu-usage', x: 2, y: 1, w: 3, h: 2 });
    } finally {
      fx.cleanup();
    }
  });

  it('**the cell of a card that is not installed is left as it was sent** (the page cannot be behind for a card it does not show ✓)', () => {
    const fx = fixture();
    try {
      const wiring = wiringOf(fx, { connectionId: () => 'board-a' });
      wiring.refresh();
      wiring.layoutSet({
        version: 3,
        units: [{ cardId: 'not-installed', connectionId: 'board-old', x: 0, y: 4, w: 3, h: 2 }],
        density: 'comfortable',
        promoted: null,
        updatedAt: 0,
      });
      expect(wiring.layoutGet().units[0]).toMatchObject({
        cardId: 'not-installed',
        connectionId: 'board-old',
      });
    } finally {
      fx.cleanup();
    }
  });
});

/**
 * **The failure of a card that does not come back as an IPC failure** ✓.
 *
 * → A host call that threw is answered to the card as `{ok:false, reason}` ✓
 *   → that answer is a **successful invoke** ✓ → the renderer never sees it
 *   ✗ → without the hook nobody would know that the call broke ✗.
 * → The wiring is the place where the hook of the main process arrives ✓ →
 *   the wiring has to **pass it on** ✓ (a hook that stops here would be a
 *   hole in the plumbing ✗ — and a hole that nobody sees ✗).
 */
describe('the card wiring · the failure of a card reaches the one place that shows it', () => {
  it('the hook of the wiring arrives at the session — the answer of the card does not change', async () => {
    const fx = fixture();
    try {
      const seen: AppErrorPayload[] = [];
      const wiring = createCardWiring({
        roots: [{ dir: fx.roots, kind: 'user' }],
        // → **The read side of the host throws** ✓ (the tag store is gone ✓)
        runtime: {
          readings: () => {
            throw new Error('the tag store is not there');
          },
          subscribe: () => () => undefined,
        },
        broadcast: () => undefined,
        currentConnectionId: () => 'board-a',
        permsFor: () => PERMS,
        packView: () => null,
        storageDir: fx.storageDir,
        layoutFile: join(fx.base, 'layout.json'),
        onError: (p) => seen.push(p),
      });
      wiring.refresh();
      const first = wiring.list()[0];
      expect(first).toBeDefined();
      wiring.sessions.open(first!.instanceId, 'cpu-usage', 'board-a');

      const res = await wiring.handleRequest({
        instanceId: first!.instanceId,
        id: 'r1',
        method: 'tags.get',
        args: { name: 'cpu.usage' },
      });

      // → **The shape the card sees does not change** ✓ (contract §7.7 ✓)
      expect(res).toMatchObject({ ok: false, reason: 'the tag store is not there' });
      // → And behind it the failure went to the one place that shows it ✓
      expect(seen).toHaveLength(1);
      expect(seen[0]).toMatchObject({
        code: 'UNCLASSIFIED',
        scope: { cardId: 'cpu-usage' },
      });
    } finally {
      fx.cleanup();
    }
  });
});
