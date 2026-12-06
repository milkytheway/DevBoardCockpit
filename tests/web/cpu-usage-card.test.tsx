import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The presentation of the "CPU usage" card (`cards/cpu-usage/card.js`).
 *
 * ── Why it is tested ──
 *
 * → The card code is outside the include list of vitest (it lives under
 *   `cards/`), so nothing runs it.
 * → The card draws one bar per core of **the board** (finding N21): hard-coding
 *   8 cores drew 8 cells on a 4-core board and cut a 12-core board off — the
 *   interface would lie about the shape of the hardware.
 *
 * ── Three judgments ──
 *
 * | # | Judgment | Why |
 * |---|---|---|
 * | 1 | Before the first reading no per-core cell exists | eight invented cells are a lie about a board nobody has measured yet |
 * | 2 | The cells follow the cores the readings carry (4 and 10), ordered by index | however many cores the board has, each gets exactly one bar |
 * | 3 | The cores group by the cluster the board reports | the group label is what `/proc/cpuinfo` says (A55 / A76), not a guess |
 *
 * The language of these assertions: the card protocol carries no locale, a
 * card is one document in one language ('zh-Hans'), so the Chinese interface
 * strings are quoted on purpose.
 */
const REPO_ROOT = resolve(__dirname, '../..');
const CARD_DIR = join(REPO_ROOT, 'cards', 'cpu-usage');

/** The shape of a reading the host pushes (contract `spec/01`) */
interface Reading {
  tag: string;
  value: unknown;
  status: string;
  at: number;
}

interface Sub {
  name: string;
  pattern: boolean;
  cb: (reading: Reading) => void;
}

/** The pattern matcher of the host (`matchTagPattern`: one segment per `*`) */
function matches(pattern: string, tag: string): boolean {
  const ps = pattern.split('.');
  const ns = tag.split('.');
  if (ps.length !== ns.length) return false;
  return ps.every((p, i) => p === '*' || p === ns[i]);
}

/**
 * A fake of the host read side: a named subscription receives only its tag, a
 * pattern subscription only the tags the pattern covers — **the substitute is
 * modelled by behaviour**, the card never sees a push it could not get.
 */
function installCockpit(): { push: (reading: Reading) => void } {
  const subs: Sub[] = [];
  (window as unknown as { cockpit: unknown }).cockpit = {
    tags: {
      subscribe: async (name: string, cb: (r: Reading) => void) => {
        subs.push({ name, pattern: false, cb });
        return { ok: true };
      },
      subscribePattern: async (pattern: string, cb: (r: Reading) => void) => {
        subs.push({ name: pattern, pattern: true, cb });
        return { ok: true };
      },
    },
  };
  return {
    push: (reading) => {
      for (const sub of subs) {
        const hit = sub.pattern ? matches(sub.name, reading.tag) : sub.name === reading.tag;
        if (hit) sub.cb(reading);
      }
    },
  };
}

function mountCard(): void {
  const html = readFileSync(join(CARD_DIR, 'index.html'), 'utf8');
  const body = /<body>([\s\S]*)<\/body>/.exec(html);
  document.body.innerHTML = (body?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/g, '');
}

let loaded: Promise<unknown> | null = null;
async function loadCard(): Promise<void> {
  if (loaded === null) loaded = import('../../cards/cpu-usage/card.js');
  await loaded;
}

beforeEach(() => {
  mountCard();
  vi.resetModules();
  loaded = null;
});

function reading(tag: string, value: unknown): Reading {
  return { tag, value, status: 'ok', at: Date.now() };
}

function coreReading(index: number, value: number): Reading {
  return reading(`cpu.core.${index}.usage`, value);
}

describe('The "CPU usage" card', () => {
  it('before the first reading **no per-core cell exists** (it does not invent eight cores)', async () => {
    installCockpit();
    await loadCard();
    expect(document.querySelectorAll('.cpu__bar').length).toBe(0);
    // The waiting presentation of the headline is kept (the five states: pending)
    expect(document.getElementById('value')?.textContent).toBe('…');
    expect(document.getElementById('note')?.textContent).toContain('等待第一次采样');
  });

  it('**the cells follow the cores the readings carry** (a 4-core board gets 4)', async () => {
    const host = installCockpit();
    await loadCard();
    host.push(reading('cpu.usage', 12.5));
    for (let index = 0; index < 4; index += 1) host.push(coreReading(index, index * 10));
    const bars = [...document.querySelectorAll('.cpu__bar')];
    expect(bars.length).toBe(4);
    // Ordered by core index
    expect(bars.map((bar) => bar.getAttribute('title'))).toEqual([
      '核心 0',
      '核心 1',
      '核心 2',
      '核心 3',
    ]);
  });

  it('**a 10-core board gets 10 cells** (nothing truncated, none invented)', async () => {
    const host = installCockpit();
    await loadCard();
    host.push(reading('cpu.usage', 5));
    // Delivered in a shuffled order on purpose: the card has to sort by index
    for (const index of [9, 4, 1, 7, 2, 0, 8, 3, 6, 5]) host.push(coreReading(index, index * 5));
    const bars = [...document.querySelectorAll('.cpu__bar')];
    expect(bars.length).toBe(10);
    expect(bars.map((bar) => bar.getAttribute('title'))).toEqual(
      Array.from({ length: 10 }, (_, i) => `核心 ${i}`),
    );
  });

  it('the cores group by the cluster the board reports (A55 / A76)', async () => {
    const host = installCockpit();
    await loadCard();
    host.push(reading('cpu.usage', 5));
    for (let index = 0; index < 8; index += 1) {
      host.push(coreReading(index, 10));
      host.push(reading(`cpu.core.${index}.cluster`, index < 4 ? 'A55' : 'A76'));
    }
    const groups = [...document.querySelectorAll('.cpu__group')];
    expect(groups.map((g) => g.querySelector('.cpu__group-label')?.textContent)).toEqual([
      'A55',
      'A76',
    ]);
    expect(groups.map((g) => g.querySelectorAll('.cpu__bar').length)).toEqual([4, 4]);
  });
});
