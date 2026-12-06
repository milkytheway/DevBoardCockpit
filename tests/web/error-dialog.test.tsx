import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, act } from '@testing-library/react';
import { ErrorDialog, errorCopyText } from '../../src/renderer/shell/ErrorDialog';
import {
  clearConnectionFailures,
  useErrorExit,
  type ErrorExit,
} from '../../src/renderer/shell/data';
import { ErrorDedup } from '../../src/renderer/shell/error-dedup';
import { SettingsPage } from '../../src/renderer/shell/pages/SettingsPage';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { ActivityLevel } from '../../src/renderer/shell/types';
import {
  SUPPRESSED_STORAGE_KEY,
  readSuppressed,
  suppressCode,
  unsuppressCode,
} from '../../src/renderer/shell/error-suppression';
import { makeError, toAppErrorPayload, type AppErrorPayload } from '../../src/shared/errors';

/**
 * **The one exit** ✓ (the design record §7 ✓).
 *
 * ── What is under test ──
 *
 * | # | Judgment | Why |
 * |---|---|---|
 * | 1 | The dialog names the **code** and the localised line | the code is the handle the agent gets ✓ — the sentence is for the person ✓ |
 * | 2 | The copy button puts the code into the clipboard | the failure is pasted into an agent ✓ — the code has to travel with it ✓ |
 * | 3 | The technical detail stays folded until it is asked for | the raw output of the tool is long ✓ and it is not the first thing to read ✓ |
 * | 4 | The mute is **by code** | the user muted a **kind** of failure ✓ — not one instance of it ✓ |
 * | 5 | A muted code does not open the pop-up | the mute is the only thing that stops it ✓ |
 * | 6 | The same failure does not open it twice — but another board does | a link that fails every second must not put a pop-up in front of the user every second ✓ |
 * | 7 | A failure the **host pushes** opens the same dialog | two exits would be two vocabularies ✗ (the design record §7.4 ✓) |
 */

/**
 * A local storage for the tests.
 *
 * → The test environment has **none** ✓ (Node's own web storage is off
 *   without its flag ✓ → `window.localStorage` is `undefined` ✓) → so the
 *   tests put one there ✓ — the module under test reads
 *   `window.localStorage` and nothing else ✓ → a fake in its place is the
 *   same thing ✓.
 */
function makeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length(): number {
      return data.size;
    },
    clear(): void {
      data.clear();
    },
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
  };
}

const STORAGE = makeStorage();

for (const target of [globalThis, globalThis.window]) {
  try {
    Object.defineProperty(target, 'localStorage', {
      value: STORAGE,
      configurable: true,
      writable: true,
    });
  } catch {
    // An environment that refuses the definition has no storage to test with.
  }
}

/** The failure of a busy serial port — the code every assertion is about. */
const BUSY = toAppErrorPayload(
  makeError('PORT_BUSY', 'the serial port COM3 is busy', {
    detail: { source: 'serial', rawCode: 32, target: 'COM3' },
    scope: { boardId: 'rk3588-evb', profileId: 'board-serial' },
  }),
);

/** A failure of the same code on another board. */
const BUSY_OTHER_BOARD = toAppErrorPayload(
  makeError('PORT_BUSY', 'the serial port COM7 is busy', {
    scope: { boardId: 'other-board', profileId: 'board-serial-2' },
  }),
);

/** Install a clipboard that records what was written. */
function installClipboard(): { writeText: ReturnType<typeof vi.fn> } {
  const writeText = vi.fn(async () => undefined);
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
    writable: true,
  });
  return { writeText };
}

/**
 * A harness that is the shell's error exit and nothing else.
 *
 * → The shell itself is a lot of moving parts ✓ — the exit is the piece
 *   under test ✓ → so the harness holds the same hook the shell holds ✓.
 */
function ExitHarness({
  failure = BUSY,
  onExit,
  log = () => undefined,
}: {
  failure?: AppErrorPayload;
  onExit?: (exit: ErrorExit) => void;
  log?: (level: ActivityLevel, message: string) => void;
}): JSX.Element {
  const exit = useErrorExit(log);
  onExit?.(exit);
  return (
    <div>
      <button type="button" onClick={() => exit.report(failure)}>
        fail
      </button>
      {exit.envelope !== null ? (
        <ErrorDialog
          envelope={exit.envelope}
          onClose={exit.close}
          onSuppress={exit.suppress}
        />
      ) : null}
    </div>
  );
}

beforeEach(() => {
  STORAGE.clear();
});

describe('The error dialog · what it shows', () => {
  it('names the code and the localised line of that code', () => {
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog envelope={BUSY} onClose={() => undefined} onSuppress={() => undefined} />
      </LocaleContext.Provider>,
    );
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('PORT_BUSY')).toBeTruthy();
    expect(screen.getByText('The port is in use by another program.')).toBeTruthy();
  });

  it('the Chinese branch says the same thing in Chinese', () => {
    render(
      <LocaleContext.Provider value="zh-Hans">
        <ErrorDialog envelope={BUSY} onClose={() => undefined} onSuppress={() => undefined} />
      </LocaleContext.Provider>,
    );
    expect(screen.getByText('端口被另一个程序占用。')).toBeTruthy();
    expect(screen.getByText('不再提示这类错误')).toBeTruthy();
  });

  it('shows the message of the failure and the object it is about', () => {
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog envelope={BUSY} onClose={() => undefined} onSuppress={() => undefined} />
      </LocaleContext.Provider>,
    );
    expect(screen.getByText(/the serial port COM3 is busy/)).toBeTruthy();
    expect(screen.getByText('rk3588-evb')).toBeTruthy();
  });

  it('the technical detail stays folded until it is asked for', () => {
    const { container } = render(
      <LocaleContext.Provider value="en">
        <ErrorDialog envelope={BUSY} onClose={() => undefined} onSuppress={() => undefined} />
      </LocaleContext.Provider>,
    );
    expect(container.querySelector('.error-dialog__detail')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /Technical detail/ }));
    expect(container.querySelector('.error-dialog__detail')?.textContent).toContain('COM3');
  });

  it('the close button closes it', () => {
    let closed = 0;
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog
          envelope={BUSY}
          onClose={() => {
            closed += 1;
          }}
          onSuppress={() => undefined}
        />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Close' }));
    expect(closed).toBe(1);
  });

  it('Escape closes it', () => {
    let closed = 0;
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog
          envelope={BUSY}
          onClose={() => {
            closed += 1;
          }}
          onSuppress={() => undefined}
        />
      </LocaleContext.Provider>,
    );
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(closed).toBe(1);
  });

  it('a click next to the dialog does not silence the failure', () => {
    let closed = 0;
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog
          envelope={BUSY}
          onClose={() => {
            closed += 1;
          }}
          onSuppress={() => undefined}
        />
      </LocaleContext.Provider>,
    );
    // → The failure is dismissed **deliberately** ✓ → a click that landed
    //   next to the dialog must not count as a dismissal ✓.
    fireEvent.mouseDown(document.querySelector('.error-backdrop') as HTMLElement);
    expect(closed).toBe(0);
  });
});

describe('The error dialog · the copy button', () => {
  it('puts the code into the clipboard', async () => {
    const { writeText } = installClipboard();
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog envelope={BUSY} onClose={() => undefined} onSuppress={() => undefined} />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(writeText).toHaveBeenCalled());
    const text = String(writeText.mock.calls[0]?.[0] ?? '');
    expect(text).toContain('PORT_BUSY');
    expect(text).toContain('rk3588-evb');
    expect(text).toContain('COM3');
  });

  it('says so when the copy worked', async () => {
    installClipboard();
    render(
      <LocaleContext.Provider value="en">
        <ErrorDialog envelope={BUSY} onClose={() => undefined} onSuppress={() => undefined} />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Copy' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Copied' })).toBeTruthy());
  });

  it('the copy block names the code, the object and the detail', () => {
    const text = errorCopyText(BUSY);
    expect(text.split('\n')[0]).toBe('PORT_BUSY');
    expect(text).toContain('board: rk3588-evb');
    expect(text).toContain('profile: board-serial');
    expect(text).toContain('COM3');
  });
});

describe('The error exit · the merge rule', () => {
  it('a muted code does not open the dialog', () => {
    suppressCode('PORT_BUSY');
    render(<ExitHarness />);
    fireEvent.click(screen.getByText('fail'));
    expect(screen.queryByRole('dialog')).toBeNull();
    // → **The mute hides the pop-up, never the fact** ✓ (§7.3 ✓) → the code
    //   is still in the list ✓.
    expect(readSuppressed()).toContain('PORT_BUSY');
  });

  it('the dialog does not open twice for the same code and board', () => {
    render(<ExitHarness />);
    fireEvent.click(screen.getByText('fail'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    // → The harness runs in the default locale ✓ (the Chinese one ✓).
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByText('fail'));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a failure that arrives while the dialog is open **waits its turn** (it must not replace the one that is shown)', () => {
    // → The open one was already marked as shown ✓ → replacing it would
    //   lose it for good ✗ (it would never be seen ✓ and it would never come
    //   back ✗) → so the failures **queue** ✓.
    let exit: ErrorExit | undefined;
    render(<ExitHarness onExit={(e) => { exit = e; }} />);
    fireEvent.click(screen.getByText('fail'));
    expect(screen.getByRole('dialog')).toBeTruthy();

    act(() => {
      exit?.report(BUSY_OTHER_BOARD);
    });

    // → The open one is still there ✓ (it was not replaced ✓).
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('the serial port COM3 is busy')).toBeTruthy();

    // → Closing it brings the next one ✓.
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('the serial port COM7 is busy')).toBeTruthy();
  });

  it('the same code on another board is another problem', () => {
    render(<ExitHarness />);
    fireEvent.click(screen.getByText('fail'));
    expect(screen.getByRole('dialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));

    render(<ExitHarness failure={BUSY_OTHER_BOARD} />);
    fireEvent.click(screen.getAllByText('fail')[1] as HTMLElement);
    expect(screen.getAllByRole('dialog').length).toBe(1);
  });

  it('the mute control writes the code into the list', () => {
    render(<ExitHarness />);
    fireEvent.click(screen.getByText('fail'));
    fireEvent.click(screen.getByRole('button', { name: '不再提示这类错误' }));
    expect(readSuppressed()).toContain('PORT_BUSY');
    // → The dialog goes away with the mute ✓ — the user asked for silence ✓.
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('a failure the host pushes opens the same dialog', () => {
    let pushed: ((payload: AppErrorPayload) => void) | null = null;
    (window as unknown as { cockpit: unknown }).cockpit = {
      onError: (cb: (payload: AppErrorPayload) => void) => {
        pushed = cb;
        return () => {
          pushed = null;
        };
      },
    };
    render(<ExitHarness />);
    expect(screen.queryByRole('dialog')).toBeNull();
    act(() => {
      pushed?.(BUSY);
    });
    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(screen.getByText('PORT_BUSY')).toBeTruthy();
  });

  it('the list of the muted codes can be emptied again', () => {
    // → Without a way back the switch would hide the errors for good ✗
    //   (the design record §7.3 ✓).
    suppressCode('PORT_BUSY');
    expect(readSuppressed()).toContain('PORT_BUSY');
    unsuppressCode('PORT_BUSY');
    expect(readSuppressed()).not.toContain('PORT_BUSY');
  });

  it('the list lives under its own key (not under the theme or the language)', () => {
    expect(SUPPRESSED_STORAGE_KEY).toBe('devboard.suppressedErrors');
  });

  it('the activity log gets the error level and the code (the count was always zero)', () => {
    const log = vi.fn();
    render(<ExitHarness log={log} />);
    fireEvent.click(screen.getByText('fail'));
    // → The error level is **written** now ✓ (the design record §8 ✓) → the
    //   error count on the log page stops being always zero ✓.
    // → The line carries the code, the localised sentence (the wording the
    //   pop-up shows) and the raw message with the parameters.
    expect(log).toHaveBeenCalledWith(
      'error',
      'PORT_BUSY · 端口被另一个程序占用。 · the serial port COM3 is busy',
    );
  });

  it('a muted code is still recorded (the mute hides the pop-up, never the fact)', () => {
    const log = vi.fn();
    suppressCode('PORT_BUSY');
    render(<ExitHarness log={log} />);
    fireEvent.click(screen.getByText('fail'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(log).toHaveBeenCalledWith('error', expect.stringContaining('PORT_BUSY'));
  });

  it('a link that opened again lets the failure of that kind show again', () => {
    const dedup = new ErrorDedup();
    const payload = { code: 'PORT_BUSY' as const, scope: { boardId: 'b1' } };
    dedup.markShown(payload);
    expect(dedup.alreadyShown(payload)).toBe(true);

    clearConnectionFailures((code, id) => dedup.clearFor(code, id), 'b1', 'connection-1');
    expect(dedup.alreadyShown(payload)).toBe(false);
  });

  it('the success of another board does not release this one', () => {
    const dedup = new ErrorDedup();
    const payload = { code: 'PORT_BUSY' as const, scope: { boardId: 'b1' } };
    dedup.markShown(payload);

    clearConnectionFailures((code, id) => dedup.clearFor(code, id), 'b2', 'connection-2');
    expect(dedup.alreadyShown(payload)).toBe(true);
  });
});

describe('The settings page · the muted codes', () => {
  /** The settings page with the props it needs — the rest is not under test. */
  function renderSettings(): void {
    render(
      <LocaleContext.Provider value="zh-Hans">
        <SettingsPage
          theme="dark"
          onTheme={() => undefined}
          density="comfortable"
          onDensity={() => undefined}
          cardsCount={0}
          connectionsCount={0}
          onRefreshCards={() => undefined}
          permissions={[]}
          onPermission={() => undefined}
          locale="zh-Hans"
          onLocale={() => undefined}
        />
      </LocaleContext.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: '错误提示' }));
  }

  it('says so when nothing is muted', () => {
    renderSettings();
    expect(screen.getByText('没有不再提示的错误。')).toBeTruthy();
  });

  it('lists a muted code with the wording of that code and restores it', () => {
    suppressCode('PORT_BUSY');
    renderSettings();
    expect(screen.getByText('PORT_BUSY')).toBeTruthy();
    expect(screen.getByText('端口被另一个程序占用。')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '恢复提示' }));
    // → The row goes away ✓ and the list is empty again ✓ — otherwise the
    //   switch would hide the errors for good ✗ (the design record §7.3 ✓).
    expect(screen.queryByText('PORT_BUSY')).toBeNull();
    expect(readSuppressed()).not.toContain('PORT_BUSY');
  });
});
