import { describe, it, expect, vi, afterEach } from 'vitest';
import { renderHook } from '@testing-library/react';
import { useSessionOpenedAt } from '../../src/renderer/shell/data';
import type { TerminalTab } from '../../src/renderer/shell/types';

/**
 * **The shell records when a terminal session was first seen**
 * (`useSessionOpenedAt` in `data.ts`).
 *
 * → The session rows of the sidebar name the opening time of a terminal
 *   (`HH:MM`) and not a hex id. The session objects carry no time, so the
 *   moment is recorded in the shell: the render that notices a session is the
 *   moment it opened.
 * → The sidebar model was judged with a given map of opening times
 *   (`shell-nav.test.ts`) — nothing judged **the recording itself**: without
 *   it every row fell back to the hex id, and every test stayed green
 *   (mutation M315, found on 2026-12-06).
 */
describe('useSessionOpenedAt', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const session = (sessionId: string): TerminalTab => ({
    sessionId,
    profileId: 'board-serial',
    label: 'Board · Serial',
  });

  it('records the moment a session is first seen', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-06T09:05:00'));
    const { result, rerender } = renderHook((sessions: readonly TerminalTab[]) => useSessionOpenedAt(sessions), {
      initialProps: [] as readonly TerminalTab[],
    });
    expect(result.current).toEqual({});

    rerender([session('sess-a')]);

    expect(result.current, 'the opening time is recorded when the session shows up').toEqual({
      'sess-a': Date.parse('2026-12-06T09:05:00'),
    });
  });

  it('keeps the first moment (a later render does not move the opening time)', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-06T09:05:00'));
    const { result, rerender } = renderHook((sessions: readonly TerminalTab[]) => useSessionOpenedAt(sessions), {
      initialProps: [] as readonly TerminalTab[],
    });
    rerender([session('sess-a'), session('sess-b')]);
    const first = result.current;
    vi.setSystemTime(Date.parse('2026-12-06T09:41:00'));
    rerender([session('sess-a'), session('sess-b'), session('sess-c')]);

    expect(result.current['sess-a']).toBe(first['sess-a']);
    expect(result.current['sess-b']).toBe(first['sess-b']);
    expect(result.current['sess-c']).toBe(Date.parse('2026-12-06T09:41:00'));
  });

  it('a session that was closed and opened again has a new id, and it gets its own moment', () => {
    vi.useFakeTimers();
    vi.setSystemTime(Date.parse('2026-12-06T09:05:00'));
    const { result, rerender } = renderHook((sessions: readonly TerminalTab[]) => useSessionOpenedAt(sessions), {
      initialProps: [] as readonly TerminalTab[],
    });
    rerender([session('sess-old')]);
    rerender([]);
    vi.setSystemTime(Date.parse('2026-12-06T09:41:00'));
    rerender([session('sess-new')]);

    expect(result.current['sess-new']).toBe(Date.parse('2026-12-06T09:41:00'));
  });
});
