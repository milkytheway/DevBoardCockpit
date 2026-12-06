import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The presentation of the "per-core load" card (`cards/core-load/card.js`).
 *
 * ── Why it is tested ──
 *
 * → The card code is outside the include list of vitest (it lives under
 *   `cards/`), so nothing runs it.
 * → The card draws one bar per core of **the board** (finding N21): hard-coding
 *   8 cores drew 8 bars on a 4-core board and cut a 12-core board off, and the
 *   peak was computed over the invented cores instead of the real ones.
 *
 * ── Three judgments ──
 *
 * | # | Judgment | Why |
 * |---|---|---|
 * | 1 | Before the first reading no bar exists | eight invented bars are a lie about a board nobody has measured yet |
 * | 2 | The bars follow the cores the readings carry (4 and 10) | one bar per core, captioned by index, however many the board has |
 * | 3 | The peak is taken over the cores the board really has | a peak over invented cores is a number nobody measured |
 *
 * The language of these assertions: the card protocol carries no locale, a
 * card is one document in one language ('zh-Hans'), so the Chinese interface
 * strings are quoted on purpose.
 */
const REPO_ROOT = resolve(__dirname, '../..');
const CARD_DIR = join(REPO_ROOT, 'cards', 'core-load');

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
  if (loaded === null) loaded = import('../../cards/core-load/card.js');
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

describe('The "per-core load" card', () => {
  it('before the first reading **no bar exists** (it does not invent eight cores)', async () => {
    installCockpit();
    await loadCard();
    expect(document.querySelectorAll('.core__bar').length).toBe(0);
    // The waiting presentation of the headline is kept (the five states: pending)
    expect(document.getElementById('value')?.textContent).toBe('…');
    expect(document.getElementById('note')?.textContent).toContain('等待第一次采样');
  });

  it('**the bars follow the cores the readings carry** (a 4-core board gets 4)', async () => {
    const host = installCockpit();
    await loadCard();
    host.push(reading('cpu.usage', 12.5));
    for (let index = 0; index < 4; index += 1) host.push(coreReading(index, index * 10));
    const bars = [...document.querySelectorAll('.core__bar')];
    expect(bars.length).toBe(4);
    // Captioned by core index
    expect(bars.map((bar) => bar.querySelector('.core__caption')?.textContent)).toEqual([
      '0',
      '1',
      '2',
      '3',
    ]);
  });

  it('**a 10-core board gets 10 bars** and the peak is over those 10 (nothing truncated)', async () => {
    const host = installCockpit();
    await loadCard();
    host.push(reading('cpu.usage', 5));
    // Delivered in a shuffled order on purpose: the card has to sort by index.
    // Core 9 is the busy one — a peak computed over the first 8 only would miss it.
    for (const index of [9, 4, 1, 7, 2, 0, 8, 3, 6, 5]) {
      host.push(coreReading(index, index === 9 ? 100 : index * 5));
    }
    const bars = [...document.querySelectorAll('.core__bar')];
    expect(bars.length).toBe(10);
    expect(bars.map((bar) => bar.querySelector('.core__caption')?.textContent)).toEqual(
      Array.from({ length: 10 }, (_, i) => String(i)),
    );
    expect(document.getElementById('peak')?.textContent).toBe('100%');
  });
});
