import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import type { ConnectionInfo } from '../../src/shared/ipc-contract';
import type { RuntimeStatus } from '../../src/shared/runtime-status';
import { DevicePicker } from '../../src/renderer/shell/DevicePicker';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * The interface lists boards only (`DevicePicker.tsx`).
 *
 * The user was explicit on 2026-11-16: "put the device at the very top of
 * the interface, support the selection of a board only — there is a fake and
 * the real 3588 — do not put the connections in there".
 *
 * → What this file guards is exactly that sentence: the menu must not offer
 *   the connections.
 *
 * The locale is pinned to English, so the wording under test is fixed.
 */
function conn(
  id: string,
  deviceKey: string,
  label: string,
  overrides: Partial<ConnectionInfo> = {},
): ConnectionInfo {
  return {
    id,
    label,
    transport: 'adb',
    boardPack: 'rk3588-atk',
    deviceKey,
    current: false,
    synthetic: false,
    target: '',
    capabilities: { exec: true, pty: false, files: true, exitCode: true },
    ...overrides,
  };
}

const CONNECTIONS: ConnectionInfo[] = [
  conn('board-adb', 'atk-01', 'Board · ADB'),
  conn('board-serial', 'atk-01', 'Board · Serial', { transport: 'serial' }),
  conn('board-ssh', 'atk-01', 'Board · SSH', { transport: 'ssh' }),
  conn('fake-board', 'fake-board', 'Fake board · synthetic data', { transport: 'ssh' }),
  conn('local', 'local', 'Local', { boardPack: null, transport: 'local' }),
  conn('ubuntu-ssh', 'ubuntu-ssh', 'Ubuntu · SSH', { boardPack: null, transport: 'ssh' }),
];

function open(onAddBoard?: () => void): HTMLElement {
  render(
    <LocaleContext.Provider value="en">
      <DevicePicker
        connections={CONNECTIONS}
        onSelect={() => undefined}
        onAddBoard={onAddBoard}
        busy={false}
      />
    </LocaleContext.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: /Board/ }));
  return screen.getByRole('listbox');
}

describe('The device picker (boards only)', () => {
  it('the menu lists boards (two of them: the real board and the fake one)', () => {
    const menu = open();
    expect(within(menu).getByText('atk-01')).toBeTruthy();
    expect(within(menu).getByText('fake-board')).toBeTruthy();
  });

  it('the menu holds no connection (an entry such as "Board · ADB" must not appear)', () => {
    const menu = open();
    expect(within(menu).queryByText('Board · ADB')).toBeNull();
    expect(within(menu).queryByText('Board · SSH')).toBeNull();
    expect(within(menu).queryByText('Board · Serial')).toBeNull();
  });

  it('the local machine and the guest are not boards (a connection without a board pack is not listed)', () => {
    const menu = open();
    expect(within(menu).queryByText('Local')).toBeNull();
    expect(within(menu).queryByText('Ubuntu · SSH')).toBeNull();
  });

  it('clicking a board hands over the board identity, not a connection id (the host picks the connection)', () => {
    const onSelect = vi.fn();
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker connections={CONNECTIONS} onSelect={onSelect} busy={false} />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Board/ }));
    fireEvent.click(screen.getByRole('option', { name: /fake-board/ }));
    expect(onSelect).toHaveBeenCalledWith('fake-board');
  });

  it('the current board is shown on the button (it is obvious which one is in use)', () => {
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker
          connections={CONNECTIONS.map((c) =>
            c.id === 'board-adb' ? { ...c, current: true } : c,
          )}
          onSelect={() => undefined}
          busy={false}
        />
      </LocaleContext.Provider>,
    );
    expect(screen.getByRole('button', { name: /Board/ }).textContent).toContain('atk-01');
  });

  it('with no board the picker says so (it does not pretend there is one)', () => {
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker
          connections={[conn('local', 'local', 'Local', { boardPack: null })]}
          onSelect={() => undefined}
          busy={false}
        />
      </LocaleContext.Provider>,
    );
    expect(screen.getByRole('button', { name: /Board/ }).textContent).toContain('No board');
  });

  it('offers the board wizard from the board menu instead of the main navigation', () => {
    const onAddBoard = vi.fn();
    open(onAddBoard);

    fireEvent.click(screen.getByRole('button', { name: 'Add board' }));

    expect(onAddBoard).toHaveBeenCalledTimes(1);
  });

  it('offers deletion only for a user-added board', async () => {
    const onDeleteBoard = vi.fn(async () => undefined);
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker
          connections={[
            conn('shipped', 'SHIPPED', 'Shipped'),
            conn('mine', 'MY-BOARD', 'Mine', { deletable: true }),
          ]}
          onSelect={() => undefined}
          onDeleteBoard={onDeleteBoard}
          busy={false}
        />
      </LocaleContext.Provider>,
    );

    fireEvent.click(screen.getByRole('button', { name: /Board/ }));
    expect(screen.queryByRole('button', { name: 'Delete SHIPPED' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Delete MY-BOARD' }));
    expect(screen.getByRole('alertdialog', { name: 'Delete MY-BOARD' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
    await waitFor(() => expect(onDeleteBoard).toHaveBeenCalledWith('MY-BOARD'));
  });
});

/**
 * **The trigger and the current row name the board**: `<board> · <transport>
 * · <state>` — and every state has its own sentence.
 *
 * The locale is pinned to English so the wording under test is fixed.
 */
describe('The device picker names the state of the board', () => {
  function renderPicker(connections: ConnectionInfo[], runtime?: RuntimeStatus): HTMLElement {
    return render(
      <LocaleContext.Provider value="en">
        <DevicePicker connections={connections} onSelect={() => undefined} busy={false} runtime={runtime} />
      </LocaleContext.Provider>,
    ).container;
  }

  it('sampling says: <board> · ADB · Sampling', () => {
    renderPicker(
      [conn('board-adb', 'atk-01', 'Board · ADB', { current: true })],
      { state: 'running', profileId: 'board-adb' },
    );
    const trigger = screen.getByRole('button', { name: /Board/ });
    expect(trigger.textContent).toContain('atk-01 · ADB · Sampling');
  });

  it('a paused sampling says: <board> · ADB · Sampling paused (its own sentence, not "idle")', () => {
    renderPicker(
      [conn('board-adb', 'atk-01', 'Board · ADB', { current: true })],
      { state: 'paused', profileId: 'board-adb' },
    );
    expect(screen.getByRole('button', { name: /Board/ }).textContent).toContain(
      'atk-01 · ADB · Sampling paused',
    );
  });

  it('a runtime error on that board says Connection failed — not "Not connected"', () => {
    renderPicker(
      [conn('board-adb', 'atk-01', 'Board · ADB', { current: true })],
      { state: 'error', profileId: 'board-adb' },
    );
    expect(screen.getByRole('button', { name: /Board/ }).textContent).toContain(
      'atk-01 · ADB · Connection failed',
    );
    expect(screen.getByRole('button', { name: /Board/ }).textContent).not.toContain('Not connected');
  });

  it('boards exist but none is in use: Not connected', () => {
    renderPicker([conn('board-adb', 'atk-01', 'Board · ADB')]);
    expect(screen.getByRole('button', { name: /Board/ }).textContent).toContain('Not connected');
  });

  it('no board at all: No board detected', () => {
    renderPicker([conn('local', 'local', 'Local', { boardPack: null })]);
    expect(screen.getByRole('button', { name: /Board/ }).textContent).toContain('No board detected');
  });

  it('a non-current board row shows its transports as the hint', () => {
    const menu = (() => {
      renderPicker([
        conn('board-adb', 'atk-01', 'Board · ADB', { current: true }),
        conn('board-serial', 'other-01', 'Other · Serial', { transport: 'serial' }),
      ]);
      fireEvent.click(screen.getByRole('button', { name: /Board/ }));
      return screen.getByRole('listbox');
    })();
    const row = within(menu).getByRole('option', { name: /other-01/ });
    expect(row.textContent).toContain('Serial');
    expect(row.textContent).not.toContain('Sampling');
  });

  it('the row of the board whose sampling is paused says: click to resume', () => {
    const menu = (() => {
      renderPicker(
        [conn('board-adb', 'atk-01', 'Board · ADB', { current: true })],
        { state: 'paused', profileId: 'board-adb' },
      );
      fireEvent.click(screen.getByRole('button', { name: /Board/ }));
      return screen.getByRole('listbox');
    })();
    expect(within(menu).getByRole('option', { name: /atk-01/ }).textContent).toContain(
      'Sampling paused · click to resume',
    );
  });
});

/**
 * **The fake board is labelled as synthetic data on this screen too**
 * (`AGENTS.md` §8) — and it comes after the real boards.
 */
describe('The fake board in the picker', () => {
  const BOARDS: ConnectionInfo[] = [
    conn('fake', 'fake-board', 'Fake board · synthetic data', { synthetic: true }),
    conn('real', 'ATK-DLRK3588', 'Board · ADB'),
  ];

  it('the row keeps its key but carries a synthetic tag and an honest title', () => {
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker connections={BOARDS} onSelect={() => undefined} busy={false} />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Board/ }));
    const row = screen.getByRole('option', { name: /fake-board/ });
    expect(row.textContent).toContain('synthetic');
    expect(row.getAttribute('title')).toContain('not a real board');
  });

  it('is listed after every real board', () => {
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker connections={BOARDS} onSelect={() => undefined} busy={false} />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Board/ }));
    const keys = [...screen.getByRole('listbox').querySelectorAll('[data-cockpit-board]')];
    expect(keys.map((key) => key.getAttribute('data-cockpit-board'))).toEqual([
      'ATK-DLRK3588',
      'fake-board',
    ]);
  });
});

/**
 * **A board row keeps its lines** (`DevicePicker.tsx`, `visual.css`).
 *
 * Found on the screenshot of 2026-12-06: the row had a second line (the
 * transports, or `transport · state`) and a tag, but it was laid out as one
 * line that could not wrap, inside a menu held to the width of the trigger —
 * so every part was squeezed to its narrowest and the board's key, the tag
 * and the hint were written vertically.
 *
 * A layout engine is not loaded here, so what is judged is what decides the
 * layout: the shape of the row (the key and its tags on one line, the hint
 * under it) and the declarations that keep each line from breaking inside
 * itself. The geometry itself is judged in a real Electron
 * (`tests/e2e/first-use.test.ts`).
 */
describe('A board row of the picker keeps its lines', () => {
  const css = readFileSync(join(process.cwd(), 'src/renderer/shell/visual.css'), 'utf8');

  /** Every declaration block of one selector, wherever it stands in the sheet */
  function declarationsOf(selector: string): string {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const blocks = [...css.matchAll(new RegExp(`^${escaped} \\{([^}]*)\\}`, 'gm'))].map(
      (match) => match[1] ?? '',
    );
    expect(blocks.length, `the sheet has a rule for ${selector}`).toBeGreaterThan(0);
    return blocks.join('\n');
  }

  it('the key and the tags share one line; the hint is a line under it, not a fourth item of that line', () => {
    render(
      <LocaleContext.Provider value="en">
        <DevicePicker
          connections={[
            conn('fake-board', 'fake-board', 'Fake board', {
              synthetic: true,
              current: true,
            }),
          ]}
          onSelect={() => undefined}
          busy={false}
          runtime={{ state: 'running', profileId: 'fake-board' }}
        />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: /Board/ }));
    const row = screen.getByRole('option', { name: /fake-board/ });
    const line = row.querySelector('.device-picker__line');
    expect(line, 'the row has a first line').not.toBeNull();
    expect(line?.querySelector('.device-picker__key')?.textContent).toBe('fake-board');
    expect(line?.querySelectorAll('.device-picker__now')).toHaveLength(2);
    // → The hint is outside that line: a second line of the row.
    const hint = row.querySelector('.device-picker__hint');
    expect(hint?.textContent).toContain('ADB · Sampling');
    expect(line?.contains(hint ?? null)).toBe(false);
  });

  it('nothing in the row breaks inside itself (the key, a tag and the hint stay on one line each)', () => {
    expect(declarationsOf('.device-picker__key')).toContain('white-space: nowrap');
    expect(declarationsOf('.device-picker__key')).toContain('min-width: 0');
    expect(declarationsOf('.device-picker__now')).toContain('white-space: nowrap');
    expect(declarationsOf('.device-picker__hint')).toContain('white-space: nowrap');
  });

  it('the first line may shrink (a long key is cut with an ellipsis, the tags are not squeezed)', () => {
    // → `display: grid`: without it the row falls back to the one flex line of
    //   `.device-picker__item`, and the second line stands beside the first.
    expect(declarationsOf('.device-picker__board')).toContain('display: grid');
    expect(declarationsOf('.device-picker__board')).toContain('grid-template-columns: minmax(0, 1fr)');
    expect(declarationsOf('.device-picker__line')).toContain('min-width: 0');
    expect(declarationsOf('.device-picker__now')).toContain('flex: none');
  });

  it('the menu is as wide as its widest line needs (not the width of the trigger), and no wider than the window', () => {
    const menu = declarationsOf('.device-picker__menu');
    expect(menu).toContain('width: max-content');
    expect(menu).toContain('min-width: max(210px, 100%)');
    expect(menu).toMatch(/max-width: min\(\d+px, calc\(100vw - \d+px\)\)/);
  });
});
