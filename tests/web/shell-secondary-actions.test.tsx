import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fireEvent, render, screen } from '@testing-library/react';
import { Secondary, type SecondaryStatus } from '../../src/renderer/shell/Secondary';
import type { SecondaryGroup } from '../../src/renderer/shell/nav';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * **The actions of a sidebar row stand under the row, on a line of their own**
 * (`Secondary.tsx`, `visual.css`).
 *
 * Found on the real board on 2026-12-06 (the serial port the sampling uses):
 * the row is one flex line that does not wrap, and the actions were an item
 * with a `100 %` basis in that line — so the row itself was squeezed away and
 * the two buttons were drawn on top of its state chip, unreadable.
 *
 * A layout engine is not loaded here, so what is judged is what decides the
 * layout: the place of the actions in the row (a sibling after the row
 * button, laid out by the sheet — not by an inline style), and the
 * declarations that put them on the second line. The geometry itself is
 * judged in a real Electron (`tests/e2e/terminal.test.ts`).
 */
describe('the actions of a sidebar row', () => {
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

  const status: SecondaryStatus = {
    label: { 'zh-Hans': '采样中', en: 'Sampling' },
    detail: { 'zh-Hans': 'Board', en: 'Board' },
    tone: 'ok',
  };

  function renderWithActions(): { onSelect: ReturnType<typeof vi.fn>; onAction: ReturnType<typeof vi.fn> } {
    const onSelect = vi.fn();
    const onAction = vi.fn();
    const groups: SecondaryGroup[] = [
      {
        id: 'connections:board',
        title: { 'zh-Hans': '连接', en: 'Connections' },
        items: [
          {
            id: 'serial-1',
            label: { 'zh-Hans': '串口 · COM3', en: 'Serial · COM3' },
            onSelect,
            state: { tone: 'warn', label: { 'zh-Hans': '采样正占用', en: 'Sampling is using it' } },
            actions: [
              {
                id: 'pause-and-open',
                label: { 'zh-Hans': '暂停采样并打开终端', en: 'Pause sampling and open the terminal' },
                run: () => {
                  onAction('pause-and-open');
                  return Promise.resolve();
                },
              },
              {
                id: 'switch-sampling',
                label: { 'zh-Hans': '换一条连接采样', en: 'Sample on another connection' },
                run: () => {
                  onAction('switch-sampling');
                  return Promise.resolve();
                },
              },
            ],
          },
        ],
      },
    ];
    render(
      <LocaleContext.Provider value="zh-Hans">
        <Secondary
          title={{ 'zh-Hans': '终端', en: 'Terminal' }}
          status={status}
          groups={groups}
          onCollapse={() => undefined}
        />
      </LocaleContext.Provider>,
    );
    return { onSelect, onAction };
  }

  it('they come after the row button, as a sibling — not inside it, and not laid out by an inline style', () => {
    renderWithActions();
    const row = screen.getByText('串口 · COM3').closest('.secondary__row');
    expect(row, 'the row is a .secondary__row').not.toBeNull();
    const rowButton = row?.querySelector('.secondary__item');
    expect(rowButton, 'the row has its button').not.toBeNull();
    expect(rowButton?.textContent).toContain('采样正占用');
    // → The state chip belongs to the row button; the actions do not.
    expect(rowButton?.querySelector('.secondary__item-actions')).toBeNull();

    const actions = row?.querySelector('.secondary__item-actions');
    expect(actions, 'the row has its actions').not.toBeNull();
    expect(actions?.parentElement).toBe(row);
    expect(Array.from(row?.children ?? []).at(-1)).toBe(actions);
    expect(actions?.querySelectorAll('button')).toHaveLength(2);
    // → Laid out by the sheet: an inline `flex: 1 0 100 %` in a line that
    //   cannot wrap is what squeezed the row away.
    expect(actions?.getAttribute('style') ?? '').not.toContain('flex');
  });

  it('an action runs its own handler and does not select the row', () => {
    const { onSelect, onAction } = renderWithActions();
    fireEvent.click(screen.getByText('换一条连接采样'));
    expect(onAction).toHaveBeenCalledWith('switch-sampling');
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('a row that has actions wraps: the row button keeps its line, the actions take the next', () => {
    expect(declarationsOf('.secondary__row:has(.secondary__item-actions)')).toContain('flex-wrap: wrap');
  });

  it('the actions are stacked under each other (neither of them is squeezed)', () => {
    const actions = declarationsOf('.secondary__item-actions');
    expect(actions).toContain('display: grid');
  });

  it('a state chip that does not fit beside the label goes to the line under it (the label is not cut to make room)', () => {
    // → Seen on the real board on 2026-12-06: "Serial · COM3" was cut to
    //   "Serial · C…" because the chip of the paused state sat beside it.
    expect(declarationsOf('.secondary__label-row')).toContain('flex-wrap: wrap');
  });
});
