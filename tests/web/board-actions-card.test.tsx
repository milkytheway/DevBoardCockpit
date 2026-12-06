// The judgments pin the 'zh-Hans' locale: the Chinese sentences below are asserted on purpose.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * The presentation of the "board actions" card (`cards/board-actions/card.js`).
 *
 * ── Why it is tested ──
 *
 * → The card code is outside the include list of vitest (it lives under
 *   `cards/`), so nothing runs it.
 * → The third invariant (AGENTS.md §1): the interface reports the board's
 *   real state, not the state the application believes it set. The LED switch
 *   used to claim "off" from the first frame although nobody had read the LED
 *   (finding N30) — a state the card invented.
 *
 * ── Three judgments ──
 *
 * | # | Judgment | Why |
 * |---|---|---|
 * | 1 | A fresh card shows an unknown state ("—") and claims nothing via aria-checked | a switch that never read the board may not claim a state |
 * | 2 | Only a write the host verified by readback may set a state | `led.set` of the shipped pack reads the brightness back (profiles/boards/rk3588-atk §led.set) |
 * | 3 | A failed or unconfirmed write leaves the state unknown | "sent but not confirmed" is not a board state |
 *
 * (No LED brightness reading is fed: the contract cannot declare a read
 * "optional", so the card must not subscribe to a tag the shipped pack
 * does not provide — that would degrade the card, see
 * tests/unit/cards/builtin-cards-invoke.test.ts.)
 */
const REPO_ROOT = resolve(__dirname, '../..');
const CARD_DIR = join(REPO_ROOT, 'cards', 'board-actions');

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
 * A fake of the host: subscriptions behave like the host's (a named
 * subscription receives only its tag, a pattern only matching tags) and
 * `actions.invoke` answers with the result the test queued.
 */
function installCockpit(invokeResult: unknown = { ok: true, verified: true }): {
  push: (reading: Reading) => void;
  invokes: { id: string; params: Record<string, unknown> }[];
} {
  const subs: Sub[] = [];
  const invokes: { id: string; params: Record<string, unknown> }[] = [];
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
    actions: {
      invoke: async (id: string, params: Record<string, unknown>) => {
        invokes.push({ id, params });
        return invokeResult;
      },
    },
  };
  return {
    invokes,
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
  if (loaded === null) loaded = import('../../cards/board-actions/card.js');
  await loaded;
}

beforeEach(() => {
  mountCard();
  vi.resetModules();
  loaded = null;
});

/** Lets the awaited invoke chain of the card settle */
async function flush(): Promise<void> {
  for (let i = 0; i < 4; i += 1) await Promise.resolve();
}

describe('The "board actions" card', () => {
  it('a fresh card shows an unknown LED state and **claims nothing** (it does not say 「关」)', async () => {
    installCockpit();
    await loadCard();
    expect(document.getElementById('led-text')?.textContent).toBe('—');
    const led = document.getElementById('led');
    // An ARIA switch has no honest "unknown" value → while unknown it must not carry aria-checked at all
    expect(led?.hasAttribute('aria-checked')).toBe(false);
  });

  it('a write the host **verified by readback** may claim a state (开, then 关)', async () => {
    const host = installCockpit({ ok: true, verified: true });
    await loadCard();
    const led = document.getElementById('led') as HTMLElement;
    led.click();
    await flush();
    expect(host.invokes[0]?.id).toBe('led.set');
    expect(host.invokes[0]?.params).toEqual({ value: 1 });
    expect(document.getElementById('led-text')?.textContent).toBe('开');
    expect(led.getAttribute('aria-checked')).toBe('true');

    led.click();
    await flush();
    expect(host.invokes[1]?.params).toEqual({ value: 0 });
    expect(document.getElementById('led-text')?.textContent).toBe('关');
    expect(led.getAttribute('aria-checked')).toBe('false');
  });

  it('a write that was **sent but not confirmed** leaves the state unknown', async () => {
    const host = installCockpit({ ok: true, verified: false });
    await loadCard();
    const led = document.getElementById('led') as HTMLElement;
    led.click();
    await flush();
    expect(host.invokes[0]?.id).toBe('led.set');
    expect(document.getElementById('led-text')?.textContent).toBe('—');
    expect(led.hasAttribute('aria-checked')).toBe(false);
    expect(document.getElementById('led-note')?.textContent).toBe('已发出 · 未确认');
  });

  it('a **failed** write leaves the state unknown', async () => {
    const host = installCockpit({ ok: false, reason: 'denied' });
    await loadCard();
    const led = document.getElementById('led') as HTMLElement;
    led.click();
    await flush();
    expect(host.invokes[0]?.id).toBe('led.set');
    expect(document.getElementById('led-text')?.textContent).toBe('—');
    expect(led.hasAttribute('aria-checked')).toBe(false);
  });
});
