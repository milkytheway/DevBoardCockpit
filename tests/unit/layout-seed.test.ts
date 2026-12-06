import { describe, it, expect } from 'vitest';
import { DEFAULT_WORKBENCH, seedLayout, connectionTarget, type LayoutUnit } from '../../src/shared/layout';

/**
 * **The default workbench** (decision D15: seed once).
 *
 * Why it exists:
 *
 * A new user used to get an **empty grid** ✗ — the first connect showed an
 * empty main area and the person had to discover the card catalogue by
 * themselves. The seed places the five shipped cards once, at the first free
 * spot, and **only when the layout file is absent** (a user who deliberately
 * removed every card must not get them back — the trigger is file absence,
 * never "units is empty").
 */

const unit = (over: Partial<LayoutUnit>): LayoutUnit => ({
  cardId: 'x',
  connectionId: null,
  x: 0,
  y: 0,
  w: 3,
  h: 2,
  ...over,
});

const cand = (cardId: string, w = 4, h = 3) => ({ cardId, w, h });

describe('seedLayout · the pure function', () => {
  it('**the kept cells stay first, unchanged** (cells of other connections and of hand-placed cards)', () => {
    const kept = [
      unit({ cardId: 'other-card', connectionId: 'board-b', x: 0, y: 0, w: 3, h: 2 }),
      unit({ cardId: 'my-tool', connectionId: 'board-a', x: 4, y: 0, w: 3, h: 2 }),
    ];
    const units = seedLayout(kept, [cand('cpu-usage')], 'board-a');
    // **The kept ones come first** and are byte-identical
    expect(units.slice(0, 2)).toEqual(kept);
    expect(units[0]).toMatchObject({ cardId: 'other-card', connectionId: 'board-b', x: 0, y: 0 });
  });

  it('**the entries are seeded in the order of DEFAULT_WORKBENCH** (row 0 fills left to right)', () => {
    const units = seedLayout(
      [],
      DEFAULT_WORKBENCH.map((e) => cand(e.cardId, e.w, e.h)),
      'board-a',
    );
    // cpu-usage 5×3 → 0,0 · memory 4×3 → 5,0 · thermal 3×3 → 9,0
    expect(units[0]).toMatchObject({ cardId: 'cpu-usage', x: 0, y: 0, w: 5, h: 3 });
    expect(units[1]).toMatchObject({ cardId: 'memory', x: 5, y: 0, w: 4, h: 3 });
    expect(units[2]).toMatchObject({ cardId: 'thermal', x: 9, y: 0, w: 3, h: 3 });
    // gpu-npu 4×3 → the first row is full → the next free row
    expect(units[3]).toMatchObject({ cardId: 'gpu-npu', x: 0, y: 3, w: 4, h: 3 });
    expect(units[4]).toMatchObject({ cardId: 'board-identity', x: 4, y: 3, w: 4, h: 3 });
  });

  it('**no cell overlaps and every cell stays inside the 12 columns**', () => {
    const units = seedLayout(
      [],
      DEFAULT_WORKBENCH.map((e) => cand(e.cardId, e.w, e.h)),
      'board-a',
    );
    for (const u of units) {
      expect(u.x).toBeGreaterThanOrEqual(0);
      expect(u.x + u.w).toBeLessThanOrEqual(12);
      expect(u.y).toBeGreaterThanOrEqual(0);
    }
    for (let i = 0; i < units.length; i += 1) {
      for (let j = i + 1; j < units.length; j += 1) {
        const a = units[i]!;
        const b = units[j]!;
        const overlaps = a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
        expect(overlaps, `${a.cardId} overlaps ${b.cardId}`).toBe(false);
      }
    }
  });

  it('**a card that is not a candidate is never seeded** (tools are placed by hand)', () => {
    const units = seedLayout([], [cand('my-tool')], 'board-a');
    expect(units).toEqual([]);
  });

  it('**a card that is already placed for this connection is skipped** (no second cell of the same card)', () => {
    const kept = [unit({ cardId: 'cpu-usage', connectionId: 'board-a', x: 6, y: 0, w: 5, h: 3 })];
    const units = seedLayout(kept, [cand('cpu-usage', 5, 3)], 'board-a');
    expect(units).toEqual(kept);
  });

  it('**the same card on another connection is not "already placed"** (one cell per (card, connection))', () => {
    const kept = [unit({ cardId: 'cpu-usage', connectionId: 'board-b', x: 0, y: 0, w: 5, h: 3 })];
    const units = seedLayout(kept, [cand('cpu-usage', 5, 3)], 'board-a');
    expect(units).toHaveLength(2);
    expect(units[1]).toMatchObject({ cardId: 'cpu-usage', connectionId: 'board-a' });
  });

  it('**the first free spot is found around the kept cells** (y from 0 upward, x from 0 to 12−w)', () => {
    // A kept cell blocks the left of rows 0-1 and another one the right of them:
    // only the x=5..8 gap of rows 0-1 stays — too narrow for a 5-wide card.
    const kept = [
      unit({ cardId: 'left', connectionId: 'board-a', x: 0, y: 0, w: 5, h: 2 }),
      unit({ cardId: 'right', connectionId: 'board-a', x: 9, y: 0, w: 3, h: 2 }),
    ];
    const units = seedLayout(kept, [cand('cpu-usage', 5, 3), cand('memory', 4, 3)], 'board-a');
    // cpu-usage 5×3 → row 0 does not fit (5..9 touches right, 6..10 overlaps it) → the next free row
    expect(units[2]).toMatchObject({ cardId: 'cpu-usage', x: 0, y: 2 });
    // memory 4×3 → the x=5..8 gap of rows 0-2 takes it (cpu-usage sits at x=0..5)
    expect(units[3]).toMatchObject({ cardId: 'memory', x: 5, y: 0 });
  });
});

/**
 * **Where the connection points** ✓ (`ConnectionInfo.target` ✓).
 *
 * → serial → the port ✓ · adb → the device serial ✓ · ssh → the host ✓
 *   (user@host or host ✓) · local and unknown → "" ✓.
 */
describe('connectionTarget', () => {
  it('serial → the port', () => {
    expect(connectionTarget('serial', { port: 'COM3' })).toBe('COM3');
  });

  it('adb → the device serial (empty when there is none)', () => {
    expect(connectionTarget('adb', { serial: 'ABC123' })).toBe('ABC123');
    expect(connectionTarget('adb', {})).toBe('');
  });

  it('ssh → user@host, or the host alone', () => {
    expect(connectionTarget('ssh', { host: '192.168.100.10', username: 'root' })).toBe(
      'root@192.168.100.10',
    );
    expect(connectionTarget('ssh', { host: '192.168.100.10' })).toBe('192.168.100.10');
  });

  it('local → empty', () => {
    expect(connectionTarget('local', {})).toBe('');
  });
});
