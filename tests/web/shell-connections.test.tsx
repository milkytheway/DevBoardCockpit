import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor, renderHook } from '@testing-library/react';
import type { ConnectionInfo } from '../../src/shared/ipc-contract';
import { DevicePicker } from '../../src/renderer/shell/DevicePicker';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import {
  useConnections,
  useRuntimeProfileRefresh,
} from '../../src/renderer/shell/data';

/**
 * **The picker follows the board without a click** (finding N1).
 *
 * Measured on the real board (2026-12-05): the application repaired the
 * shipped placeholder profile and was sampling by 9 s, while the board
 * picker kept saying "not connected" for 87 s — the shell fetched the connection
 * list once at boot and nothing told it when the main process changed the
 * list or the current one.
 *
 * → The host **pushes** `connections:changed` ✓ → `useConnections` answers
 *   by fetching the list again ✓ (no polling ✓) → the picker names the
 *   board ✓.
 * → And when the **runtime's profile changes** ✓ (the shell learns it from
 *   the status poll ✓ — this covers the start-up race where the event fired
 *   before the renderer was listening ✓) → the list is read again too ✓.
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

type ChangeHandler = (reason: string) => void;

/** The part of the host the hook talks to, plus the pushes it can fire. */
function installHost(initial: ConnectionInfo[]) {
  const listeners: ChangeHandler[] = [];
  let list = initial;
  const connectionsList = vi.fn(async () => list);
  const onConnectionsChanged = vi.fn((cb: ChangeHandler) => {
    listeners.push(cb);
    return () => undefined;
  });
  (window as unknown as { cockpit: unknown }).cockpit = { connectionsList, onConnectionsChanged };
  return {
    connectionsList,
    onConnectionsChanged,
    /** The host pushes the event (a mutation point fired in main). */
    emit(reason: string): void {
      for (const cb of listeners) cb(reason);
    },
    /** The host's list, as a mutation left it. */
    setList(next: ConnectionInfo[]): void {
      list = next;
    },
  };
}

/** The shell's real wiring: the hook feeds the picker. */
function PickerThroughShell(): JSX.Element {
  const { connections } = useConnections(() => undefined);
  return (
    <LocaleContext.Provider value="en">
      <DevicePicker connections={connections} onSelect={() => undefined} busy={false} />
    </LocaleContext.Provider>
  );
}

describe('the connection list follows the host event', () => {
  it('the picker names the board after the event, without any click', async () => {
    // Boot: the board is there but nothing is current yet (the repair has
    // not run / the event has not been heard) — the measured not-connected state.
    const host = installHost([conn('board-adb', 'atk-01', 'Board · ADB')]);
    render(<PickerThroughShell />);
    const trigger = await screen.findByRole('button', { name: /Board/ });
    await waitFor(() => expect(trigger.textContent).toContain('Not connected'));
    expect(host.connectionsList).toHaveBeenCalledTimes(1);

    // In main the automatic repair wrote the profile and the runtime moved
    // onto it; the mutation point pushes the event.
    host.setList([conn('board-adb', 'atk-01', 'Board · ADB', { current: true })]);
    host.emit('auto-repair');

    // → The list is fetched again ✓ (the event, not a poll ✓) …
    await waitFor(() => expect(host.connectionsList).toHaveBeenCalledTimes(2));
    // → … and the picker shows the board instead of its not-connected sentence.
    await waitFor(() => expect(trigger.textContent).toContain('atk-01'));
    // The open menu marks the board current (the walkthrough measured: no
    // entry carried the current mark at all).
    fireEvent.click(trigger);
    expect(screen.getByRole('option', { name: /atk-01/ })).toHaveAttribute(
      'aria-selected',
      'true',
    );
  });

  it('every reason re-fetches (the mutation points all announce themselves)', async () => {
    const host = installHost([conn('board-adb', 'atk-01', 'Board · ADB', { current: true })]);
    render(<PickerThroughShell />);
    await waitFor(() => expect(host.connectionsList).toHaveBeenCalledTimes(1));
    for (const reason of ['settings', 'delete', 'wizard', 'runtime']) {
      host.emit(reason);
    }
    // → One event per mutation ✓ — each one answers with one fetch ✓.
    await waitFor(() => expect(host.connectionsList).toHaveBeenCalledTimes(5));
    expect(host.onConnectionsChanged).toHaveBeenCalledTimes(1);
  });

  it('unsubscribes on unmount (the shell does not keep fetching after it is gone)', async () => {
    const listeners: ChangeHandler[] = [];
    const unpublish = vi.fn();
    const host = installHost([]);
    // Remember the listeners (installHost keeps them private) and swap in an
    // unsubscribe we can observe.
    host.onConnectionsChanged.mockImplementation((cb: ChangeHandler) => {
      listeners.push(cb);
      return unpublish;
    });
    const { unmount } = render(<PickerThroughShell />);
    await waitFor(() => expect(host.connectionsList).toHaveBeenCalledTimes(1));
    unmount();
    // → The hook's cleanup **is** the unsubscribe ✓ — the effect hands the
    //   host's unsubscribe back ✓ (the real event bus stops calling after
    //   it ✓).
    expect(unpublish).toHaveBeenCalledTimes(1);
  });
});

describe('the runtime moved to another connection', () => {
  it('the cards, the cells and the connection list are read again (the start-up race cover)', () => {
    const refreshCards = vi.fn();
    const refreshLayout = vi.fn();
    const refreshConnections = vi.fn();
    const { rerender } = renderHook(
      ({ profileId }: { profileId: string | null }) =>
        useRuntimeProfileRefresh(profileId, refreshCards, refreshLayout, refreshConnections),
      { initialProps: { profileId: null as string | null } },
    );
    // Mount with no profile → nothing (the list was just fetched at boot).
    expect(refreshConnections).not.toHaveBeenCalled();

    // The runtime reports its profile for the first time → all three follow.
    rerender({ profileId: 'board-adb' });
    expect(refreshCards).toHaveBeenCalledTimes(1);
    expect(refreshLayout).toHaveBeenCalledTimes(1);
    expect(refreshConnections).toHaveBeenCalledTimes(1);

    // The same profile again → no change, no fetch.
    rerender({ profileId: 'board-adb' });
    expect(refreshConnections).toHaveBeenCalledTimes(1);

    // A switch → one more fetch.
    rerender({ profileId: 'board-serial' });
    expect(refreshConnections).toHaveBeenCalledTimes(2);
  });
});
