import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { LogsPage } from '../../src/renderer/shell/pages/LogsPage';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { ActivityEntry } from '../../src/renderer/shell/types';

function entry(id: number, at: number, level: ActivityEntry['level'], message: string): ActivityEntry {
  return { id, at, level, message };
}

function stampOf(row: HTMLElement): string {
  return row.querySelector('.log-row__time')?.textContent ?? '';
}

describe('the log page', () => {
  const today = Date.now();
  const yesterday = today - 24 * 60 * 60 * 1000;
  const activity: ActivityEntry[] = [
    entry(1, today, 'info', '今天的一条记录'),
    entry(2, yesterday, 'error', '昨天的一条失败'),
  ];

  function renderLogs(): ReturnType<typeof render> {
    return render(
      <LocaleContext.Provider value="zh-Hans">
        <LogsPage activity={activity} filter="all" />
      </LocaleContext.Provider>,
    );
  }

  it('an entry that is not from today carries its date, a today entry stays time-only', () => {
    const { container } = renderLogs();
    const rows = [...container.querySelectorAll('.log-row')];
    expect(rows).toHaveLength(2);

    const todayStamp = stampOf(rows[0] as HTMLElement);
    const yesterdayStamp = stampOf(rows[1] as HTMLElement);
    // → The log page is opened the morning after ✗ — 「14:03:22」 alone
    //   cannot say **which** day a failure happened ✓ → a non-today stamp
    //   carries the date ✓ (it is longer than the bare time ✓).
    expect(yesterdayStamp.length).toBeGreaterThan(todayStamp.length);
    expect(/[/-]/.test(yesterdayStamp) || /\d{4}/.test(yesterdayStamp)).toBe(true);
    expect(todayStamp).not.toMatch(/[/-]/);
  });

  it('every row has a copy button that copies time, level and message — and failures stay silent', async () => {
    const written: string[] = [];
    const clipboard = {
      writeText: vi.fn((text: string) => {
        if (written.length === 0) {
          written.push(text);
          return Promise.resolve();
        }
        return Promise.reject(new Error('the clipboard is gone'));
      }),
    };
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: clipboard,
    });

    const { container } = renderLogs();
    const rows = [...container.querySelectorAll('.log-row')];
    const button = (rows[0] as HTMLElement).querySelector(
      'button[aria-label="复制这一条"]',
    ) as HTMLButtonElement;
    expect(button).toBeTruthy();

    // The happy copy
    fireEvent.click(button);
    await Promise.resolve();
    expect(clipboard.writeText).toHaveBeenCalledTimes(1);
    expect(written[0]).toContain('今天的一条记录');
    expect(written[0]).toContain('信息');
    expect(written[0].startsWith(stampOf(rows[0] as HTMLElement))).toBe(true);

    // The failing copy is silent — no throw reaches the click, the page stays
    fireEvent.click((rows[1] as HTMLElement).querySelector('button[aria-label="复制这一条"]') as HTMLButtonElement);
    await Promise.resolve().catch(() => undefined);
    expect(screen.getByText('昨天的一条失败')).toBeTruthy();
    expect(container.querySelector('.log-row')).toBeTruthy();
  });

  it('a page with no rows still renders (the copy button is per row, not per page)', () => {
    render(
      <LocaleContext.Provider value="zh-Hans">
        <LogsPage activity={[]} filter="all" />
      </LocaleContext.Provider>,
    );
    expect(screen.getByText('还没有记录')).toBeTruthy();
    expect(screen.queryByLabelText('复制这一条')).toBeNull();
  });
});
