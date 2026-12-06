import { describe, it, expect, vi } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { noticeText } from '../../src/renderer/shell/terminal-notice';
import { useTerminal } from '../../src/renderer/shell/useTerminal';
import type { CockpitApi, ConnectionInfo, TerminalNotice } from '../../src/shared/ipc-contract';

/**
 * **What the host has to say about the link is written into the terminal in
 * the language of the interface.**
 *
 * → The host reports a silent serial port by code (`SILENT_PORT`, with the
 *   port and the wait) — the wording lives here, in the renderer, as every
 *   other sentence of the interface does.
 * → Measured on a real board (2026-12-05): the terminal showed one English
 *   bracket line and nothing else; the person could not tell a wrong port
 *   from a port taken by this very application.
 *
 * The judgments pin the `zh-Hans` locale and the `en` one.
 */

const SILENT: TerminalNotice = { code: 'SILENT_PORT', params: { port: 'COM3', waitedMs: '600' } };

describe('noticeText', () => {
  it('names the port, the wait and both real possibilities, in Chinese', () => {
    const sentence = noticeText(SILENT, 'zh-Hans');
    expect(sentence).toContain('COM3');
    expect(sentence).toContain('600');
    expect(sentence).toContain('另一个串口');
    expect(sentence).toContain('采样');
    expect(sentence).toContain('终端');
  });

  it('says the same in English', () => {
    const sentence = noticeText(SILENT, 'en');
    expect(sentence).toContain('COM3');
    expect(sentence).toContain('600');
    expect(sentence).toMatch(/sampling/i);
    expect(sentence).toMatch(/another serial port/i);
  });
});

describe('useTerminal · a notice of the host', () => {
  function installCockpit(): {
    pushNotice: (sessionId: string, notice: TerminalNotice) => void;
  } {
    let noticeCb: ((sessionId: string, notice: TerminalNotice) => void) | undefined;
    const api: Partial<CockpitApi> = {
      terminalOpen: async () => ({ sessionId: 's1' }),
      onTerminalData: () => () => undefined,
      onTerminalExit: () => () => undefined,
      onTerminalNotice: (cb) => {
        noticeCb = cb;
        return () => undefined;
      },
    };
    vi.stubGlobal('cockpit', api);
    return {
      pushNotice: (sessionId, notice) => noticeCb?.(sessionId, notice),
    };
  }

  const connections = [
    { id: 'p1', label: 'p1', transport: 'serial', boardPack: 'rk3588-atk', deviceKey: 'b' },
  ] as unknown as ConnectionInfo[];

  it('the sentence of the interface is written into the terminal of that session', async () => {
    const host = installCockpit();
    const { result, unmount } = renderHook(() =>
      useTerminal(connections, () => undefined, () => undefined, 'zh-Hans'),
    );
    act(() => result.current.openSession('p1'));
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));

    const received: string[] = [];
    let stop = (): void => undefined;
    act(() => {
      stop = result.current.terminalSubscribe('s1')((chunk) => received.push(chunk));
    });

    act(() => host.pushNotice('s1', SILENT));

    const text = received.join('');
    expect(text).toContain('COM3');
    expect(text).toContain('另一个串口');
    // It stands on its own line (before the prompt that may follow)
    expect(text.startsWith('\r\n')).toBe(true);
    stop();
    unmount();
  });

  it('a host without the notice channel is fine (the hook does not depend on it)', async () => {
    vi.stubGlobal('cockpit', {
      terminalOpen: async () => ({ sessionId: 's1' }),
      onTerminalData: () => () => undefined,
      onTerminalExit: () => () => undefined,
    } as unknown as CockpitApi);
    const { result, unmount } = renderHook(() =>
      useTerminal(connections, () => undefined, () => undefined, 'zh-Hans'),
    );
    act(() => result.current.openSession('p1'));
    await waitFor(() => expect(result.current.sessions).toHaveLength(1));
    unmount();
  });
});
