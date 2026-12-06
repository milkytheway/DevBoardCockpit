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
 *   the waiting note (the wording the assertions below pin) until second 31 ✗
 *   — the value had been in the runtime since second 3 ✓. The backlight of
 *   the actions card and the banner of the hardware card behaved the same ✗.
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
 *
 * **The language of these assertions**: the card protocol carries no locale,
 * a card is one document in one language, and the built-in cards speak
 * 'zh-Hans' — so the Chinese interface strings are quoted here on purpose.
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
function installCockpit(
  holds: () => Reading[] | Promise<Reading[]>,
  degradation: { tag: string; reason: string; detail: string }[] = [],
): { push: (r: Reading) => void } {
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
    // spec/03 §7.2: one entry per read pattern this board's pack does not provide
    degradation: async () => degradation,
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
    expect(document.querySelector('#note')?.textContent).toBe('这块板上读不到板型号');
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

/** The one entry shape of spec/03 §7.2 for a read pattern the pack does not provide */
function notProvided(tag: string): { tag: string; reason: string; detail: string } {
  return { tag, reason: 'not_found', detail: 'the board pack does not provide this tag' };
}

/**
 * **A reading the board does not provide is said, not waited for** (R8).
 *
 * → Before: on a board whose pack lacks a tag, the slot showed an ellipsis and
 *   the waiting note forever — a false sentence: no sample was ever going
 *   to come.
 * → Now the card asks `cockpit.degradation()` once when it starts; every slot
 *   whose read pattern is missing shows the not-provided value and the note
 *   names the reading. A card with nothing missing keeps the waiting
 *   presentation. (The exact wording lives in the assertions.)
 */
describe('a reading the board does not provide is said, not waited for', () => {
  it('thermal: the pack does not provide temp.soc → the slot shows the not-provided value, the note names the reading, and no waiting note remains', async () => {
    mountCard('thermal');
    installCockpit(() => [], [notProvided('temp.soc')]);
    await LOAD['thermal']();
    await flush();
    expect(document.querySelector('#soc')?.textContent).toBe('不提供');
    expect(document.querySelector('#note')?.textContent).toBe('这块板不提供温度');
    expect(document.body.textContent).not.toContain('等待第一次采样');
  });

  it('thermal: only the rows that are missing say so (gpu missing, soc still waits normally)', async () => {
    mountCard('thermal');
    installCockpit(() => [], [notProvided('temp.gpu')]);
    await LOAD['thermal']();
    await flush();
    const gpu = document.querySelector('#gpu');
    expect(gpu?.textContent).toBe('不提供');
    expect(gpu?.getAttribute('title')).toBe('这块板不提供 GPU 温度');
    expect(document.querySelector('#soc')?.textContent).toBe('…');
    expect(document.querySelector('#note')?.textContent).toBe('等待第一次采样');
  });

  it('thermal: nothing missing keeps the waiting presentation (the ellipsis and the waiting note)', async () => {
    mountCard('thermal');
    installCockpit(() => []);
    await LOAD['thermal']();
    await flush();
    expect(document.querySelector('#soc')?.textContent).toBe('…');
    expect(document.querySelector('#note')?.textContent).toBe('等待第一次采样');
  });

  it('board-identity: no board.model → the headline says not-provided and the note names the board model', async () => {
    mountCard('board-identity');
    installCockpit(() => [], [notProvided('board.model')]);
    await LOAD['board-identity']();
    await flush();
    expect(document.querySelector('#model')?.textContent).toBe('不提供');
    expect(document.querySelector('#note')?.textContent).toBe('这块板不提供板型号');
  });

  it('board-actions: no cpu.governor → the control says not-provided and the note names the governor', async () => {
    mountCard('board-actions');
    installCockpit(() => [], [notProvided('cpu.governor')]);
    await LOAD['board-actions']();
    await flush();
    expect(document.querySelector('#gov-text')?.textContent).toBe('不提供');
    expect(document.querySelector('#gov-note')?.textContent).toBe('这块板不提供调频策略');
  });

  it('gpu-npu: no npu.usage → the slot says not-provided', async () => {
    mountCard('gpu-npu');
    installCockpit(() => [], [notProvided('npu.usage')]);
    await LOAD['gpu-npu']();
    await flush();
    const npu = document.querySelector('#npu');
    expect(npu?.textContent).toBe('不提供');
    expect(npu?.getAttribute('title')).toBe('这块板不提供 NPU 负载');
  });

  it('memory: no mem.usage → the not-provided value and the note that names memory', async () => {
    mountCard('memory');
    installCockpit(() => [], [notProvided('mem.usage')]);
    await LOAD['memory']();
    await flush();
    expect(document.querySelector('#value')?.textContent).toBe('不提供');
    expect(document.querySelector('#note')?.textContent).toBe('这块板不提供内存');
  });

  it('cpu-usage: no cpu.usage → the not-provided value and the note that names the CPU reading', async () => {
    mountCard('cpu-usage');
    installCockpit(() => [], [notProvided('cpu.usage')]);
    await LOAD['cpu-usage']();
    await flush();
    expect(document.querySelector('#value')?.textContent).toBe('不提供');
    expect(document.querySelector('#note')?.textContent).toBe('这块板不提供 CPU 占用');
  });

  it('core-load: no cpu.usage → the not-provided value and the note that names the CPU reading', async () => {
    mountCard('core-load');
    installCockpit(() => [], [notProvided('cpu.usage')]);
    await LOAD['core-load']();
    await flush();
    expect(document.querySelector('#value')?.textContent).toBe('不提供');
    expect(document.querySelector('#note')?.textContent).toBe('这块板不提供 CPU 占用');
  });

  it('board-hardware: no temp.soc → the live slot says not-provided and the title names the reading', async () => {
    mountCard('board-hardware');
    installCockpit(() => [], [notProvided('temp.soc')]);
    await LOAD['board-hardware']();
    await flush();
    const live = document.querySelector('.hw__live[data-tag="temp.soc"]');
    expect(live?.textContent).toBe('不提供');
    expect(live?.getAttribute('title')).toBe('这块板不提供主芯片温度');
  });
});

/**
 * **One vocabulary for the five states** — the same sentence about the board
 * in every reading card (contract spec/01 §2):
 *
 * | state | note under the value |
 * |---|---|
 * | pending | the waiting note |
 * | not provided | the not-provided sentence, naming the reading |
 * | unavailable | the cannot-read sentence, naming the reading |
 * | stale | the data-age sentence ("the data is n seconds old") |
 * | error, a previous value on screen | the read-failed sentence plus the previous value's age |
 * | error, no previous value | the bare read-failed note |
 * | ok | the sampling-age note |
 *
 * The assertions quote the Chinese wording on purpose ('zh-Hans' — the cards'
 * one language, see the header of this file).
 */
describe('one vocabulary for the five states', () => {
  it('error with no previous value → the headline is a dash and the note is the bare read-failed note (the old card showed the previous-value sentence while showing a dash)', async () => {
    mountCard('thermal');
    const host = installCockpit(() => []);
    await LOAD['thermal']();
    host.push(reading('temp.soc', null, 'error', 'parse_error'));
    await flush();
    expect(document.querySelector('#soc')?.textContent).toBe('—');
    expect(document.querySelector('#note')?.textContent).toBe('读取失败');
    expect(document.body.textContent).not.toContain('显示的是上一次的值');
  });

  it('error with a previous value → the previous number stays and the note says how old it is', async () => {
    mountCard('thermal');
    const host = installCockpit(() => []);
    await LOAD['thermal']();
    host.push(reading('temp.soc', 33.3, 'ok'));
    host.push(reading('temp.soc', null, 'error', 'parse_error'));
    await flush();
    expect(document.querySelector('#soc')?.textContent).toBe('33.3');
    expect(document.querySelector('#note')?.textContent).toMatch(/^读取失败 · 显示的是 .+的值$/);
  });

  it('stale is the same data-age sentence in every card', async () => {
    mountCard('thermal');
    const host = installCockpit(() => []);
    await LOAD['thermal']();
    host.push(reading('temp.soc', 33.3, 'stale'));
    await flush();
    expect(document.querySelector('#note')?.textContent).toBe('数据是 20 秒前的');

    mountCard('memory');
    const host2 = installCockpit(() => []);
    await LOAD['memory']();
    host2.push(reading('mem.usage', 6, 'stale'));
    await flush();
    expect(document.querySelector('#note')?.textContent).toBe('数据是 20 秒前的');
  });

  it('unavailable is the same cannot-read sentence pattern in every card', async () => {
    mountCard('thermal');
    installCockpit(() => [reading('temp.soc', null, 'unavailable', 'device_absent')]);
    await LOAD['thermal']();
    await flush();
    expect(document.querySelector('#soc')?.textContent).toBe('不可用');
    expect(document.querySelector('#note')?.textContent).toBe('这块板上读不到温度');

    mountCard('memory');
    installCockpit(() => [reading('mem.usage', null, 'unavailable', 'device_absent')]);
    await LOAD['memory']();
    await flush();
    expect(document.querySelector('#value')?.textContent).toBe('不可用');
    expect(document.querySelector('#note')?.textContent).toBe('这块板上读不到内存');
  });

  it('ok keeps the sampling-age note (the held value arrives 20 s old)', async () => {
    mountCard('memory');
    installCockpit(() => [reading('mem.usage', 6)]);
    await LOAD['memory']();
    await flush();
    expect(document.querySelector('#note')?.textContent).toBe('可用 — · 采样 20s 前');
  });
});

/**
 * **Presentation defects seen on the real board** (screenshots
 * `shots/realboard/s2a-t5-cards-52s.png`, `s1-t17-cards-made-board.png`):
 * the GPU/NPU status line was three unlabelled numbers, and the model of the
 * board-identity card was cut to an ellipsis at its declared size.
 */
describe('the status line labels its numbers and the model is never cut', () => {
  it('gpu-npu: the ok note labels the three numbers (freq, temp, age) and puts a space before the unit', async () => {
    mountCard('gpu-npu');
    const host = installCockpit(() => []);
    await LOAD['gpu-npu']();
    host.push(reading('gpu.usage', 1));
    host.push(reading('gpu.freq_hz', 300_000_000));
    host.push(reading('temp.gpu', 33.3));
    await flush();
    expect(document.querySelector('#note')?.textContent).toMatch(
      /频率 300 MHz · 温度 33\.3 °C · 采样 20s 前/,
    );
  });

  it('board-identity: the full model stays in the title (nothing truncated)', async () => {
    mountCard('board-identity');
    installCockpit(() => [reading('board.model', 'ATK-DLRK3588 Board')]);
    await LOAD['board-identity']();
    await flush();
    expect(document.querySelector('#model')?.textContent).toBe('ATK-DLRK3588 Board');
    expect(document.querySelector('#model')?.getAttribute('title')).toBe('ATK-DLRK3588 Board');
  });
});
