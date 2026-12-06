import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

/**
 * **The shell itself** — the wiring around the pages.
 *
 * These tests render the whole `Shell` against a fake host bridge. Three
 * behaviours live at exactly this level and nowhere below it:
 *
 * 1. **The wizard lands on the workbench** — a successful run refreshes the
 *    cards, the layout and the connections (the host has already switched
 *    the board and seeded the layout) and the person ends on the workbench.
 * 2. **Restore the default layout** — with cards placed the palette asks
 *    first; with an empty workbench it restores directly.
 * 3. **Ctrl+K must not fire while the person types in the terminal** —
 *    Ctrl+K is kill-line in the board's shell.
 */

vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    cols = 80;
    rows = 24;
    onData() { return { dispose() { /* no-op */ } }; }
    onResize() { return { dispose() { /* no-op */ } }; }
    loadAddon() { /* no-op */ }
    open() { /* no-op */ }
    write() { /* no-op */ }
    focus() { /* no-op */ }
    dispose() { /* no-op */ }
  },
}));
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit() { /* no-op */ }
    proposeDimensions() { return { cols: 80, rows: 24 }; }
  },
}));

// The wizard's own flow is covered by its own tests; here the dialog is a
// stub whose primary button (labelled with the zh-Hans string below) calls
// `onInstalled` with the successful run result — exactly what WizardPage
// does on success.
vi.mock('../../src/renderer/shell/BoardWizardDialog', () => ({
  BoardWizardDialog: ({ onInstalled }: { onInstalled?: (result?: unknown) => void }) => (
    <button
      type="button"
      data-testid="wizard-finish"
      onClick={() =>
        onInstalled?.({
          ok: true,
          kind: 'ok',
          message: '',
          hints: [],
          greenCount: 3,
          redCount: 0,
          boardId: 'ATK-DLRK3588',
        })
      }
    >
      查看读数
    </button>
  ),
}));

import { Shell } from '../../src/renderer/shell/Shell';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { LayoutState } from '../../src/shared/layout';

/**
 * The locale is pinned to zh-Hans: these tests assert the Chinese half of
 * the shell's wording on purpose (the gate treats a locale-pinned test as
 * an honest source of Chinese strings).
 */
function mountShell(): void {
  render(
    <LocaleContext.Provider value="zh-Hans">
      <Shell />
    </LocaleContext.Provider>,
  );
}

const EMPTY: LayoutState = {
  version: 3,
  units: [],
  density: 'comfortable',
  promoted: null,
  updatedAt: 0,
};

const ONE_UNIT: LayoutState = {
  version: 3,
  density: 'comfortable',
  promoted: null,
  updatedAt: 0,
  units: [{ cardId: 'cpu-usage', connectionId: null, x: 0, y: 0, w: 3, h: 2 }],
};

/** Install a fake host bridge with every method the shell touches at boot. */
function installCockpit(overrides: Record<string, unknown> = {}): void {
  const base: Record<string, unknown> = {
    connectionsList: async () => [],
    onConnectionsChanged: () => () => undefined,
    cardsList: async () => [],
    onCardsChanged: () => () => undefined,
    permissionsList: async () => [],
    layoutGet: async () => EMPTY,
    layoutSet: async () => undefined,
    layoutResetDefault: async () => EMPTY,
    tagsStatus: async () => ({ state: 'idle' }),
    tagsReadings: async () => [],
    onTagChanged: () => () => undefined,
    onError: () => () => undefined,
    onCardEvent: () => () => undefined,
    cardsHello: async () => ({ ok: true, value: null }),
    cardsRequest: async () => ({ ok: true, value: null }),
    onTerminalData: () => () => undefined,
    onTerminalExit: () => () => undefined,
    terminalOpen: async () => ({ sessionId: 'sess-test' }),
    terminalWrite: async () => undefined,
    terminalResize: async () => undefined,
    terminalClose: async () => undefined,
    setTheme: async () => undefined,
    workflowsRecent: async () => [],
    filesEndpoint: async () => null,
    runtimePause: async () => undefined,
    runtimeResume: async () => undefined,
    devicesSelect: async () => undefined,
    devicesDelete: async () => ({ deviceKey: '', removedProfiles: [], removedPack: false }),
    getPathForFile: (file: File) => `C:\\tmp\\${file.name}`,
  };
  (window as unknown as { cockpit: unknown }).cockpit = { ...base, ...overrides };
}

function activePage(): string | null {
  return (
    document
      .querySelector('.rail__item.is-active')
      ?.getAttribute('data-cockpit-page') ?? null
  );
}

function goPage(page: string): void {
  fireEvent.click(document.querySelector(`[data-cockpit-page="${page}"]`)!);
}

function openPalette(): void {
  fireEvent.keyDown(window, { key: 'k', ctrlKey: true, cancelable: true });
}

beforeEach(() => {
  // The happy-dom environment may run without storage; the shell tolerates
  // that, and so do these tests.
  try {
    window.localStorage?.clear();
  } catch {
    // memory-only environment
  }
});

describe('Shell · the wizard lands on the workbench', () => {
  it('a successful wizard result refreshes the layout and leaves the person on the workbench', async () => {
    const layoutGet = vi.fn(async () => EMPTY);
    installCockpit({ layoutGet });
    mountShell();
    await waitFor(() => expect(layoutGet).toHaveBeenCalledTimes(1));

    // Walk away from the workbench first — landing there has to be the
    // wizard's doing, not a coincidence.
    goPage('library');
    expect(activePage()).toBe('library');

    // Open the wizard from the board picker and finish it successfully.
    fireEvent.click(screen.getByRole('button', { name: /开发板/ }));
    fireEvent.click(screen.getByRole('button', { name: '添加开发板' }));
    fireEvent.click(screen.getByTestId('wizard-finish'));

    // The layout was read again (the host seeded it)…
    await waitFor(() => expect(layoutGet.mock.calls.length).toBeGreaterThanOrEqual(2));
    // … and the person is back on the workbench.
    expect(activePage()).toBe('workbench');
  });
});

describe('Shell · restore the default layout', () => {
  it('with cards placed the palette asks first, and the restore button resets', async () => {
    const layoutGet = vi.fn(async () => ONE_UNIT);
    const layoutResetDefault = vi.fn(async () => EMPTY);
    installCockpit({ layoutGet, layoutResetDefault });
    mountShell();
    await waitFor(() => expect(layoutGet).toHaveBeenCalled());

    openPalette();
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    // The sentence comes first; nothing has been reset yet.
    expect(layoutResetDefault).not.toHaveBeenCalled();
    expect(
      screen.getByText('工作台会换回默认的卡片和位置，你拖动过的位置会丢失。'),
    ).toBeTruthy();

    // Cancel keeps everything as it is.
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(layoutResetDefault).not.toHaveBeenCalled();

    // Restore resets.
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    fireEvent.click(screen.getByRole('button', { name: '恢复' }));
    await waitFor(() => expect(layoutResetDefault).toHaveBeenCalledTimes(1));
  });

  it('with an empty workbench it restores directly (no dialog)', async () => {
    const layoutGet = vi.fn(async () => EMPTY);
    const layoutResetDefault = vi.fn(async () => EMPTY);
    installCockpit({ layoutGet, layoutResetDefault });
    mountShell();
    await waitFor(() => expect(layoutGet).toHaveBeenCalled());

    openPalette();
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    await waitFor(() => expect(layoutResetDefault).toHaveBeenCalledTimes(1));
    expect(screen.queryByText(/拖动过的位置会丢失/)).toBeNull();
  });
});

describe('Shell · Ctrl+K does not fire while the person types in the terminal', () => {
  it('Ctrl+K opens the palette', () => {
    installCockpit();
    mountShell();
    openPalette();
    expect(document.querySelector('.palette-backdrop')).toBeTruthy();
  });

  it('a key event whose target is inside .xterm is left to the terminal', () => {
    installCockpit();
    mountShell();
    const xterm = document.createElement('div');
    xterm.className = 'xterm';
    const input = document.createElement('textarea');
    xterm.appendChild(input);
    document.body.appendChild(xterm);
    fireEvent.keyDown(input, { key: 'k', ctrlKey: true, cancelable: true });
    expect(document.querySelector('.palette-backdrop')).toBeNull();
    xterm.remove();
  });

  it('a key event the terminal already handled (defaultPrevented) is left to it', () => {
    installCockpit();
    mountShell();
    const guard = (event: KeyboardEvent): void => {
      if (event.ctrlKey && event.key.toLowerCase() === 'k') event.preventDefault();
    };
    window.addEventListener('keydown', guard, true);
    try {
      openPalette();
      expect(document.querySelector('.palette-backdrop')).toBeNull();
    } finally {
      window.removeEventListener('keydown', guard, true);
    }
  });

  it('Ctrl+` does not fire from inside .xterm either', () => {
    installCockpit();
    mountShell();
    const xterm = document.createElement('div');
    xterm.className = 'xterm';
    const input = document.createElement('textarea');
    xterm.appendChild(input);
    document.body.appendChild(xterm);
    fireEvent.keyDown(input, { key: '`', ctrlKey: true, cancelable: true });
    // The shell stayed on the workbench (Ctrl+` toggles terminal/workbench).
    expect(activePage()).toBe('workbench');
    xterm.remove();
  });
});

describe('Shell · one name per page', () => {
  it('the files page and the logs page carry the same one-word name the rail and the palette say', async () => {
    installCockpit();
    mountShell();
    goPage('files');
    await waitFor(() =>
      expect(document.querySelector('.secondary__page')?.textContent).toBe('文件'),
    );
    goPage('logs');
    await waitFor(() =>
      expect(document.querySelector('.secondary__page')?.textContent).toBe('日志'),
    );
  });
});

describe('Shell · the default-cards button follows what the board provides', () => {
  it('hidden when the board is connected and no default reading card is supported', async () => {
    installCockpit({
      connectionsList: async () => [
        {
          id: 'board-adb',
          label: 'Board · ADB',
          transport: 'adb',
          boardPack: 'rk3588-atk',
          deviceKey: 'ATK-DLRK3588',
          current: true,
          synthetic: false,
          target: '',
          capabilities: { exec: true, pty: false, files: false, exitCode: true },
        },
      ],
      cardsList: async () => [
        {
          instanceId: 'cpu-usage@board-adb',
          cardId: 'cpu-usage',
          name: 'CPU usage',
          url: 'cockpit://card/cpu-usage/index.html',
          connectionId: 'board-adb',
          degraded: false,
          unsupportedTags: ['cpu.usage', 'cpu.governor'],
        },
        {
          instanceId: 'memory@board-adb',
          cardId: 'memory',
          name: 'Memory',
          url: 'cockpit://card/memory/index.html',
          connectionId: 'board-adb',
          degraded: false,
          unsupportedTags: ['mem.usage'],
        },
        {
          instanceId: 'boot-log@board-adb',
          cardId: 'boot-log',
          name: 'Boot log',
          url: 'cockpit://card/boot-log/index.html',
          connectionId: 'board-adb',
          degraded: false,
          unsupportedTags: [],
        },
      ],
    });
    mountShell();
    // The board is in use and every default reading card lacks its tags on
    // it — the offer would only fill the workbench with "not provided".
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: '摆好默认卡片' })).toBeNull(),
    );
    // The library stays as the way out.
    expect(screen.getByRole('button', { name: '打开卡片库' })).toBeTruthy();
  });

  it('shown when no board is in use (the workbench must have a first thing to see)', async () => {
    installCockpit({});
    mountShell();
    await waitFor(() => expect(screen.getByRole('button', { name: '摆好默认卡片' })).toBeTruthy());
  });
});

describe('Shell · placing a card talks about the card, not the id', () => {
  it('the activity log quotes the card name in the placed sentence when a catalogue row is clicked', async () => {
    installCockpit({
      cardsList: async () => [
        {
          instanceId: 'cpu-usage@conn',
          cardId: 'cpu-usage',
          name: 'CPU 占用率',
          url: 'cockpit://card/cpu-usage/index.html',
          connectionId: 'conn',
          degraded: false,
          unsupportedTags: [],
        },
      ],
    });
    mountShell();
    // The catalogue row carries the manifest name…
    await waitFor(() => expect(screen.getByText('CPU 占用率')).toBeTruthy());
    fireEvent.click(screen.getByText('CPU 占用率'));
    // …and the activity log names it, not the id.
    goPage('logs');
    await waitFor(() =>
      expect(screen.getByText('把「CPU 占用率」放到了工作台')).toBeTruthy(),
    );
  });
});
