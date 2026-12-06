// The judgments pin the 'zh-Hans' locale: the Chinese sentences below are asserted on purpose.
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

/**
 * **A card that is placed between two samples shows the value the runtime
 * already holds** — added 2026-12-06.
 *
 * ── Measured on the real board ──
 *
 * → The model of the board is sampled every 30 s (the `rare` poll group ✓).
 * → The identity card was placed 17 s after the launch: its model stayed on
 *   "waiting for the first sample" until second 31 ✗ — the value had been in the runtime
 *   since second 3 ✓. The backlight of the actions card and the banner of the
 *   hardware card behaved the same ✗.
 *
 * ── The cause ──
 *
 * → Contract `spec/03` §7.1: `tags.subscribe` delivers the **later** values;
 *   what the runtime holds is read (`tags.get` · `tags.list` ✓). The cards
 *   only subscribed ✗ → a slow tag was "waiting" for up to a whole period ✓.
 *
 * ── The substitute ──
 *
 * The fake of the host follows the contract: `subscribe` pushes **nothing**
 * on its own; the readings the runtime holds are what `tags.list()` answers.
 */
interface Reading {
  tag: string;
  value: unknown;
  status: string;
  at: number;
  reason?: string;
}

const REPO_ROOT = resolve(__dirname, '../..');

/** The pattern matcher of the host (`matchTagPattern`: one segment per `*`) */
function matches(pattern: string, tag: string): boolean {
  const ps = pattern.split('.');
  const ns = tag.split('.');
  return ps.length === ns.length && ps.every((p, i) => p === '*' || p === ns[i]);
}

function reading(tag: string, value: unknown, status = 'ok', reason?: string): Reading {
  return { tag, value, status, at: Date.now() - 20_000, ...(reason === undefined ? {} : { reason }) };
}

/** The host read side of the contract: no push without a sample; `list` is what the runtime holds */
function installCockpit(holds: () => Reading[] | Promise<Reading[]>): { push: (r: Reading) => void } {
  const subs = new Map<string, (r: Reading) => void>();
  const patterns: [string, (r: Reading) => void][] = [];
  (window as unknown as { cockpit: unknown }).cockpit = {
    tags: {
      subscribe: async (name: string, cb: (r: Reading) => void) => {
        subs.set(name, cb);
        return { ok: true };
      },
      subscribePattern: async (pattern: string, cb: (r: Reading) => void) => {
        patterns.push([pattern, cb]);
        return { ok: true };
      },
      list: async () => holds(),
    },
    invoke: async () => ({ ok: false, reason: 'not_connected' }),
  };
  return {
    push: (r) => {
      subs.get(r.tag)?.(r);
      for (const [pattern, cb] of patterns) if (matches(pattern, r.tag)) cb(r);
    },
  };
}

function mountCard(card: string): void {
  const html = readFileSync(join(REPO_ROOT, 'cards', card, 'index.html'), 'utf8');
  const body = /<body>([\s\S]*)<\/body>/.exec(html);
  document.body.innerHTML = (body?.[1] ?? '').replace(/<script[\s\S]*?<\/script>/g, '');
}

async function flush(times = 6): Promise<void> {
  for (let i = 0; i < times; i += 1) await new Promise((resolveTick) => setTimeout(resolveTick, 0));
}

const LOAD = {
  'board-identity': () => import('../../cards/board-identity/card.js'),
  'board-hardware': () => import('../../cards/board-hardware/card.js'),
  'board-actions': () => import('../../cards/board-actions/card.js'),
  'gpu-npu': () => import('../../cards/gpu-npu/card.js'),
  memory: () => import('../../cards/memory/card.js'),
  thermal: () => import('../../cards/thermal/card.js'),
  'core-load': () => import('../../cards/core-load/card.js'),
  'cpu-usage': () => import('../../cards/cpu-usage/card.js'),
};

beforeEach(() => {
  vi.resetModules();
});

/** Every built-in card that subscribes to a tag by name: what the runtime holds → what has to be on screen at once */
const CASES: {
  card: keyof typeof LOAD;
  holds: Reading[];
  element: string;
  text: string;
}[] = [
  {
    card: 'board-identity',
    holds: [reading('board.model', 'ATK-DLRK3588 Board')],
    element: '#model',
    text: 'ATK-DLRK3588 Board',
  },
  {
    card: 'board-hardware',
    holds: [reading('board.model', 'ALIENTEK ATK-DLRK3588')],
    element: '#applies',
    text: '本板：ALIENTEK ATK-DLRK3588',
  },
  {
    card: 'board-actions',
    holds: [
      reading('custom.rk3588-atk.backlight.brightness', 200),
      reading('cpu.governor', 'schedutil'),
    ],
    element: '#bl-text',
    text: '200',
  },
  { card: 'gpu-npu', holds: [reading('gpu.usage', 7)], element: '#gpu', text: '7' },
  { card: 'memory', holds: [reading('mem.usage', 6)], element: '#value', text: '6' },
  { card: 'thermal', holds: [reading('temp.soc', 33.3)], element: '#soc', text: '33.3' },
  { card: 'core-load', holds: [reading('cpu.usage', 1.5)], element: '#value', text: '1.5' },
  { card: 'cpu-usage', holds: [reading('cpu.usage', 12.5)], element: '#value', text: '12.5' },
];

describe('a card placed between two samples shows the value the runtime already holds', () => {
  for (const item of CASES) {
    it(`${item.card}: ${item.holds.map((r) => r.tag).join(', ')} → ${item.element} shows "${item.text}" without any push`, async () => {
      mountCard(item.card);
      installCockpit(() => item.holds);
      await LOAD[item.card]();
      await flush();
      expect(document.querySelector(item.element)?.textContent).toBe(item.text);
    });
  }

  it('board-actions: the governor the runtime holds is selected at once', async () => {
    mountCard('board-actions');
    installCockpit(() => [reading('cpu.governor', 'powersave')]);
    await LOAD['board-actions']();
    await flush();
    expect(document.querySelector('#gov-text')?.textContent).toBe('powersave');
  });

  it('board-identity: nothing was sampled yet → it keeps waiting (no value is invented)', async () => {
    mountCard('board-identity');
    installCockpit(() => []);
    await LOAD['board-identity']();
    await flush();
    expect(document.querySelector('#note')?.textContent).toBe('等待第一次采样');
    expect(document.querySelector('#model')?.textContent).toBe('…');
  });

  it('board-identity: a reading that is really unavailable is shown as such at once', async () => {
    mountCard('board-identity');
    installCockpit(() => [reading('board.model', null, 'unavailable', 'service_down')]);
    await LOAD['board-identity']();
    await flush();
    expect(document.querySelector('#model')?.textContent).toBe('不可用');
    expect(document.querySelector('#note')?.textContent).toBe('这块板不提供型号');
  });

  it('board-identity: a value the runtime held does not overwrite a newer push that arrived first', async () => {
    mountCard('board-identity');
    // → The read of the held value comes back **late** ✓ (it was asked for
    //   before the push ✓ and answered after it ✓ — the two travel on
    //   different channels ✓).
    let answer: ((r: Reading[]) => void) | undefined;
    const host = installCockpit(() => new Promise<Reading[]>((resolveHeld) => (answer = resolveHeld)));
    await LOAD['board-identity']();
    await flush(2);
    const newer = { ...reading('board.model', 'NEW BOARD'), at: Date.now() };
    host.push(newer);
    answer?.([reading('board.model', 'OLD BOARD')]);
    await flush();
    expect(document.querySelector('#model')?.textContent).toBe('NEW BOARD');
  });
});
