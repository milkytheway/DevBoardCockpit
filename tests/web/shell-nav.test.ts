import { describe, it, expect, vi } from 'vitest';
import type { CardInstanceInfo } from '../../src/shared/ipc-contract';
import type { RuntimeStatus } from '../../src/shared/runtime-status';
import { secondaryGroupsFor, type SecondaryContext } from '../../src/renderer/shell/nav';
import { slotKey } from '../../src/renderer/shell/layout-utils';

/**
 * The data behind the secondary sidebar (`nav.ts`).
 *
 * ── Why it is data, and why that deserves a unit test ──
 *
 * "Which rows there are, in which state, and what a click does" is all data,
 * so it can be checked by reading it, without starting the application. And
 * this is exactly where a silent failure once lived:
 *
 * "already in the work area" used to be decided by the card id alone, while
 * the layout key is (card id, connection id) — the same card on two
 * connections is two instances, each occupying its own cell.
 * → After a connection switch the unit of the old connection was still in the
 * file, so the catalogue said "already in the work area" while the work area
 * did not hold it.
 * → The next click only tried to remove it (filtered by the current connection
 * key, so nothing was removed) →
 * **the card could never be placed on the new connection again**.
 */

function card(cardId: string, connectionId: string | null): CardInstanceInfo {
  return {
    instanceId: `${cardId}@${connectionId ?? 'none'}`,
    cardId,
    name: '',
    url: `cockpit://card/${cardId}@${connectionId ?? 'none'}/index.html`,
    connectionId,
    degraded: false,
    unsupportedTags: [],
  };
}

const RUNTIME: RuntimeStatus = { state: 'idle' };

function context(overrides: Partial<SecondaryContext> = {}): SecondaryContext {
  return {
    locale: 'zh-Hans',
    runtime: RUNTIME,
    connections: [],
    cards: [],
    placedSlotKeys: [],
    sessions: [],
    activeSessionId: null,
    activity: [],
    activityFilter: 'all',
    onActivityFilter: () => undefined,
    onPlaceCard: () => undefined,
    onRemoveCard: () => undefined,
    onOpenSession: () => undefined,
    onSelectSession: () => undefined,
    onCloseSession: () => undefined,
    ...overrides,
  };
}

function cardItems(ctx: SecondaryContext) {
  return secondaryGroupsFor('workbench', ctx).flatMap((group) => group.items);
}

describe('Shell · the card catalogue (the work area is decided by the instance key)', () => {
  it('draws semantic card groups instead of one collapsible cards group', () => {
    const groups = secondaryGroupsFor(
      'workbench',
      context({
        cards: [
          card('cpu-usage', 'conn-a'),
          card('core-load', 'conn-a'),
          card('memory', 'conn-a'),
          card('build-deploy', 'conn-a'),
          card('own-card', 'conn-a'),
        ],
      }),
    );
    expect(groups.find((group) => group.id === 'cards')).toBeUndefined();
    expect(groups.find((group) => group.id === 'cards:performance')?.items.map((item) => item.cardId)).toEqual(
      expect.arrayContaining(['cpu-usage', 'core-load']),
    );
    expect(groups.find((group) => group.id === 'cards:memory')?.items.map((item) => item.cardId)).toEqual([
      'memory',
    ]);
    expect(groups.find((group) => group.id === 'cards:system')?.items.map((item) => item.cardId)).toContain(
      'build-deploy',
    );
    expect(groups.find((group) => group.id === 'cards:custom')?.items.map((item) => item.cardId)).toEqual([
      'own-card',
    ]);
  });

  it('a pinned card has its own group and is not duplicated in its semantic group', () => {
    const groups = secondaryGroupsFor(
      'workbench',
      context({
        cards: [card('cpu-usage', 'conn-a'), card('core-load', 'conn-a')],
        pinnedCardIds: ['cpu-usage'],
      }),
    );
    expect(groups.find((group) => group.id === 'cards:pinned')?.items.map((item) => item.cardId)).toEqual([
      'cpu-usage',
    ]);
    expect(groups.find((group) => group.id === 'cards:performance')?.items.map((item) => item.cardId)).toEqual([
      'core-load',
    ]);
  });

  it('the placed card is marked by state; the id is dropped (the placed mark says what it is doing there)', () => {
    const items = cardItems(
      context({
        cards: [card('cpu-curve', 'conn-a')],
        placedSlotKeys: [slotKey('cpu-curve', 'conn-a')],
      }),
    );
    expect(items[0]?.hint).toBeUndefined();
    expect(items[0]?.tone).toBe('active');
    expect(items[0]?.placed).toBe(true);
  });

  it('the same card on another connection is not marked as placed (and keeps its id as the hint)', () => {
    const items = cardItems(
      context({
        cards: [card('cpu-curve', 'conn-b')],
        // The unit of the old connection is still in the layout file
        placedSlotKeys: [slotKey('cpu-curve', 'conn-a')],
      }),
    );
    expect(items[0]?.hint?.['zh-Hans']).toBe('cpu-curve');
    expect(items[0]?.tone).toBe('default');
    expect(items[0]?.placed).toBe(false);
  });

  it('clicking a placed card removes it; the minus action communicates the result', () => {
    const onRemoveCard = vi.fn();
    const items = cardItems(
      context({
        cards: [card('cpu-curve', 'conn-a')],
        placedSlotKeys: [slotKey('cpu-curve', 'conn-a')],
        onRemoveCard,
      }),
    );
    items[0]?.onSelect?.();
    expect(onRemoveCard).toHaveBeenCalledTimes(1);
  });

  it('the card row carries a stable e2e hook (no class names)', () => {
    const items = cardItems(context({ cards: [card('cpu-curve', 'conn-a')] }));
    expect(items[0]?.cardId).toBe('cpu-curve');
  });
});

describe('Shell · the sessions of the terminal page', () => {
  it('the session row has a close button (a serial or SSH connection is exclusive; without a way to close it, it holds the port for good)', () => {
    const ctx = context({
      sessions: [{ sessionId: 's-1', profileId: 'board-serial', label: 'Board · Serial' }],
      activeSessionId: 's-1',
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id.startsWith('sessions'));
    expect(group).toBeDefined();
    const item = group!.items[0]!;
    expect(item.sessionId).toBe('s-1');
    expect(item.onClose).toBeTypeOf('function');
    expect(item.onSelect).toBeTypeOf('function');
  });

  it('the files page names the link the host picked (a transfer that goes somewhere else is a surprise)', () => {
    // → **The files page does not need a terminal session** ✓ → the host
    //   picks the link ✓ → the sidebar says which one ✓.
    const ctx = context({
      fileEndpoint: {
        id: 'file-endpoint',
        profileId: 'board-adb',
        label: 'Board · ADB',
        transport: 'adb',
        capabilities: { exec: true, pty: false, files: true, exitCode: true },
      },
    });
    const group = secondaryGroupsFor('files', ctx).find((g) => g.id === 'endpoint');
    expect(group).toBeDefined();
    expect(group!.items[0]?.label['zh-Hans']).toBe('Board · ADB');
    expect(group!.items[0]?.hint?.['zh-Hans']).toBe('adb');
  });

  it('the files page draws no group when there is no link (an empty group says nothing)', () => {
    expect(secondaryGroupsFor('files', context({ fileEndpoint: null }))).toEqual([]);
  });
});

/**
 * **One board at a time** ✓ — the sidebar must not make the fake board look
 * like a peer of the 3588 ✓ (found on 2026-11-21 ✓).
 */
function boardConnection(id: string, deviceKey: string, current = false) {
  return {
    id,
    label: id,
    transport: 'adb' as const,
    boardPack: 'rk3588-atk',
    deviceKey,
    current,
    synthetic: false,
    target: '',
    capabilities: { exec: true, pty: false, files: false, exitCode: true },
  };
}

const MACHINE = {
  id: 'local',
  label: 'Local machine',
  transport: 'local' as const,
  boardPack: null,
  deviceKey: 'local',
  current: false,
  synthetic: false,
  target: '',
  capabilities: { exec: true, pty: true, files: true, exitCode: true },
};

describe('Shell · the terminal sidebar (one board at a time)', () => {
  const connections = [
    boardConnection('board-adb', 'ATK-DLRK3588', true),
    boardConnection('fake-board', 'fake-board'),
    MACHINE,
  ];

  it('**a group with no rows is not drawn** ✓ (an empty group looks like a board that is there but has nothing ✓)', () => {
    const groups = secondaryGroupsFor(
      'terminal',
      context({ connections, sessions: [{ sessionId: 's-1', profileId: 'fake-board', label: 'fake' }] }),
    );
    // → The connections of the fake board are not listed ✓ (the board that is
    //   current is the 3588 ✓) → no empty group ✓
    expect(groups.find((g) => g.id === 'connections:fake-board')).toBeUndefined();
    // → Every group that is drawn has rows ✓
    for (const group of groups) {
      expect(group.items.length).toBeGreaterThan(0);
    }
  });

  it('**the sessions of the other boards are in one group** ✓ (they have to stay closable ✓)', () => {
    const groups = secondaryGroupsFor(
      'terminal',
      context({
        connections,
        sessions: [
          { sessionId: 's-real', profileId: 'board-adb', label: 'Board · ADB' },
          { sessionId: 's-fake', profileId: 'fake-board', label: 'fake board' },
        ],
      }),
    );
    const other = groups.find((g) => g.id === 'sessions:other-boards');
    expect(other).toBeDefined();
    expect(other!.items.map((item) => item.sessionId)).toEqual(['s-fake']);
    expect(other!.items[0]?.onClose).toBeTypeOf('function');
  });

  it('**the sessions of the machines are in their own group** ✓', () => {
    const groups = secondaryGroupsFor(
      'terminal',
      context({
        connections,
        sessions: [{ sessionId: 's-local', profileId: 'local', label: 'Local machine' }],
      }),
    );
    const machines = groups.find((g) => g.id === 'sessions:machines');
    expect(machines).toBeDefined();
    expect(machines!.items.map((item) => item.sessionId)).toEqual(['s-local']);
  });
});

describe('Shell · the card catalogue (English)', () => {
  it('the card label switches language while the id stays stable', () => {
    const items = cardItems(
      context({
        locale: 'en',
        cards: [card('cpu-usage', 'conn-a')],
      }),
    );
    expect(items[0]?.hint?.en).toBe('cpu-usage');
    expect(items[0]?.label?.en).toBe('CPU usage');
  });
});

/**
 * **The catalogue names a card what its manifest names it** — the hard-coded
 * table in `cards.ts` is only the fallback for a card without a name.
 */
describe('Shell · the card catalogue takes the name from the manifest', () => {
  it('shows card.name when the manifest carries one (the hard-coded name is only the fallback)', () => {
    const items = cardItems(context({ cards: [{ ...card('cpu-usage', 'conn-a'), name: 'CPU 占用率' }] }));
    expect(items[0]?.label?.['zh-Hans']).toBe('CPU 占用率');
    expect(items[0]?.label?.en).toBe('CPU 占用率');
    // An empty manifest name falls back to the built-in wording.
    const fallback = cardItems(context({ cards: [{ ...card('cpu-usage', 'conn-a'), name: '' }] }));
    expect(fallback[0]?.label?.['zh-Hans']).toBe('CPU 占用');
  });

  it('a placed row drops the card id from the hint (the placed mark stays); an unplaced row keeps it', () => {
    const placed = cardItems(
      context({ cards: [card('cpu-usage', 'conn-a')], placedSlotKeys: [slotKey('cpu-usage', 'conn-a')] }),
    );
    expect(placed[0]?.placed).toBe(true);
    expect(placed[0]?.hint).toBeUndefined();

    const unplaced = cardItems(context({ cards: [card('cpu-usage', 'conn-a')] }));
    expect(unplaced[0]?.hint?.['zh-Hans']).toBe('cpu-usage');
  });

  it('a card the board does not provide carries the unsupported tags (the fit mark is data, the drawing reads it)', () => {
    const items = cardItems(
      context({
        cards: [
          { ...card('gpu-npu', 'conn-a'), unsupportedTags: ['gpu.usage', 'npu.usage'] },
          card('cpu-usage', 'conn-a'),
        ],
      }),
    );
    expect(items.find((item) => item.cardId === 'gpu-npu')?.unsupportedTags).toEqual([
      'gpu.usage',
      'npu.usage',
    ]);
    // Fit is a mark, not a gate — the row stays placeable.
    expect(items.find((item) => item.cardId === 'gpu-npu')?.onSelect).toBeTypeOf('function');
    expect(items.find((item) => item.cardId === 'cpu-usage')?.unsupportedTags).toEqual([]);
  });
});

/**
 * **The terminal sidebar says what its rows are**: the connections of this
 * board under the "Connections" group, the open terminals under the
 * "Open terminals" group — with the transport as the label and the opening
 * time as the hint, never a hex id.
 */
describe('Shell · the terminal sidebar groups and rows say what they are', () => {
  const BASE = {
    label: 'Board · Serial',
    boardPack: 'rk3588-atk',
    current: false,
    synthetic: false,
    target: '',
    capabilities: { exec: true, pty: true, files: false, exitCode: false },
  };
  const serialConn = (id: string, deviceKey: string, overrides: Partial<typeof BASE> = {}) => ({
    ...BASE,
    id,
    deviceKey,
    transport: 'serial' as const,
    ...overrides,
  });
  const adbConn = (id: string, deviceKey: string) => ({
    ...BASE,
    id,
    deviceKey,
    transport: 'adb' as const,
  });

  it('the connections of this board sit in one Connections group: label = transport, hint = target', () => {
    const ctx = context({
      runtime: { state: 'idle' },
      connections: [
        serialConn('serial-1', 'ATK', { label: 'Board · Serial', current: true }),
        { ...adbConn('adb-1', 'ATK'), label: 'Board · ADB' },
      ],
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:ATK');
    expect(group?.title['zh-Hans']).toBe('连接');
    expect(group?.title.en).toBe('Connections');
    expect(group?.items[0]?.label).toEqual({ 'zh-Hans': '串口', en: 'Serial' });
    expect(group?.items[0]?.hint?.['zh-Hans']).toBe('Board · Serial');
    expect(group?.items[1]?.label).toEqual({ 'zh-Hans': 'ADB', en: 'ADB' });
  });

  it('a connection hint shows the target (COM3) when the host knows one', () => {
    const ctx = context({
      runtime: { state: 'idle' },
      connections: [serialConn('serial-1', 'ATK', { target: 'COM3' })],
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:ATK');
    expect(group?.items[0]?.hint?.['zh-Hans']).toBe('COM3');
  });

  it('the serial connection the runtime samples on is marked occupied and offers pause → open and switch', async () => {
    const order: string[] = [];
    const ctx = context({
      runtime: { state: 'running', profileId: 'serial-1' },
      connections: [
        serialConn('serial-1', 'ATK', { current: true, target: 'COM3' }),
        adbConn('adb-1', 'ATK'),
      ],
      onOpenSession: (id: string) => order.push(`open:${id}`),
      runtimePause: () => {
        order.push('pause');
        return new Promise<void>((resolve) => window.setTimeout(resolve, 0));
      },
      runtimeResume: (exceptProfileId?: string) => {
        order.push(`resume:${exceptProfileId ?? 'all'}`);
        return Promise.resolve();
      },
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:ATK');
    const serial = group?.items[0];
    expect(serial?.label?.['zh-Hans']).toBe('串口 · COM3');
    expect(serial?.state?.tone).toBe('warn');
    expect(serial?.state?.label['zh-Hans']).toBe('采样正占用');
    // → The label already carries the port; a second line that repeats it
    //   says nothing (seen on the real board on 2026-12-06: "Serial · COM3"
    //   over the hint "COM3").
    expect(serial?.hint).toBeUndefined();
    expect(serial?.actions).toHaveLength(2);
    // pause → open, in that order (the pause has to finish before the session opens)
    await serial?.actions?.[0]?.run();
    await serial?.actions?.[1]?.run();
    expect(order).toEqual(['pause', 'open:serial-1', 'resume:serial-1', 'open:serial-1']);
  });

  it('a single-connection board shows no switch action (there is nothing to switch to)', () => {
    const ctx = context({
      runtime: { state: 'running', profileId: 'serial-1' },
      connections: [serialConn('serial-1', 'ATK', { current: true })],
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:ATK');
    const serial = group?.items[0];
    expect(serial?.state?.tone).toBe('warn');
    expect(serial?.actions ?? []).toHaveLength(1);
    expect(serial?.actions?.[0]?.label['zh-Hans']).toBe('暂停采样并打开终端');
  });

  it('the paused connection shows a muted chip and one resume action, and opens no terminal', async () => {
    const onOpenSession = vi.fn();
    const onResume = vi.fn();
    const ctx = context({
      runtime: { state: 'paused', profileId: 'serial-1' },
      connections: [
        serialConn('serial-1', 'ATK', { current: true, target: 'COM3' }),
        adbConn('adb-1', 'ATK'),
      ],
      onOpenSession,
      runtimeResume: onResume,
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:ATK');
    const serial = group?.items[0];
    expect(serial?.state?.tone).toBe('muted');
    expect(serial?.state?.label['zh-Hans']).toBe('采样已暂停');
    expect(serial?.label?.['zh-Hans']).toBe('串口 · COM3');
    // → The port is in the label; the hint does not repeat it.
    expect(serial?.hint).toBeUndefined();
    expect(serial?.actions).toHaveLength(1);
    expect(serial?.actions?.[0]?.label['zh-Hans']).toBe('恢复采样');
    await serial?.actions?.[0]?.run();
    expect(onResume).toHaveBeenCalledWith();
    expect(onOpenSession).not.toHaveBeenCalled();
  });

  it('an ADB connection row stays a plain row (no chips, no actions)', () => {
    const ctx = context({
      runtime: { state: 'running', profileId: 'serial-1' },
      connections: [
        serialConn('serial-1', 'ATK', { current: true, target: 'COM3' }),
        adbConn('adb-1', 'ATK'),
      ],
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:ATK');
    const adb = group?.items[1];
    expect(adb?.state).toBeUndefined();
    expect(adb?.actions).toBeUndefined();
    expect(adb?.onSelect).toBeTypeOf('function');
  });

  it('open terminals are named by transport and carry the opening time, not the hex id', () => {
    const openedAt = Date.parse('2026-12-06T09:05:00');
    const ctx = context({
      runtime: { state: 'idle' },
      connections: [
        serialConn('serial-1', 'ATK', { current: true }),
        adbConn('adb-1', 'ATK'),
      ],
      sessions: [
        { sessionId: 'sess-aaaaaaaa', profileId: 'serial-1', label: 'Board · Serial' },
        { sessionId: 'sess-bbbbbbbb', profileId: 'adb-1', label: 'Board · ADB' },
      ],
      sessionOpenedAt: { 'sess-aaaaaaaa': openedAt, 'sess-bbbbbbbb': openedAt },
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'sessions:ATK');
    expect(group?.title['zh-Hans']).toBe('已打开的终端');
    expect(group?.title.en).toBe('Open terminals');
    expect(group?.items[0]?.label).toEqual({ 'zh-Hans': '串口终端', en: 'Serial terminal' });
    expect(group?.items[1]?.label).toEqual({ 'zh-Hans': 'ADB 终端', en: 'ADB terminal' });
    expect(group?.items[0]?.hint?.['zh-Hans']).toBe('09:05');
    // The e2e hook and the close button stay (a serial port is exclusive).
    expect(group?.items[0]?.sessionId).toBe('sess-aaaaaaaa');
    expect(group?.items[0]?.onClose).toBeTypeOf('function');
  });

  it('without a recorded opening time the hint falls back to the short id', () => {
    const ctx = context({
      runtime: { state: 'idle' },
      connections: [serialConn('serial-1', 'ATK', { current: true })],
      sessions: [{ sessionId: 'sess-aaaaaaaa', profileId: 'serial-1', label: 'Board · Serial' }],
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'sessions:ATK');
    expect(group?.items[0]?.hint?.['zh-Hans']).toBe('sess-aaa');
  });

  it('the local machine is labelled with the local word and keeps its group; other machines keep their own labels', () => {
    const ctx = context({
      runtime: { state: 'idle' },
      connections: [
        { ...BASE, id: 'local', deviceKey: 'local', transport: 'local' as const, label: 'Local machine', boardPack: null },
        { ...BASE, id: 'ubuntu', deviceKey: 'ubuntu', transport: 'ssh' as const, label: 'Ubuntu · SSH', boardPack: null },
      ],
    });
    const group = secondaryGroupsFor('terminal', ctx).find((g) => g.id === 'connections:machines');
    expect(group?.title['zh-Hans']).toBe('机器');
    expect(group?.items[0]?.label['zh-Hans']).toBe('本机');
    expect(group?.items[1]?.label['zh-Hans']).toBe('Ubuntu · SSH');
  });

  it('the library filter names validation errors, not the internal degraded word', () => {
    const groups = secondaryGroupsFor(
      'library',
      context({ cards: [card('cpu-usage', 'conn-a')] }),
    );
    const filter = groups.find((g) => g.id === 'library');
    expect(filter?.items[1]?.label).toEqual({ 'zh-Hans': '有校验错误', en: 'Validation errors' });
  });
});
