import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import type { CardInstanceInfo } from '../../src/shared/ipc-contract';
import type { CardBroker } from '../../src/renderer/cards/broker';
import { WorkbenchPage } from '../../src/renderer/shell/pages/WorkbenchPage';
import { DEFAULT_READING_CARDS, hasSupportedDefaultCard } from '../../src/renderer/shell/cards';
import { DEFAULT_WORKBENCH } from '../../src/shared/layout';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * **An empty workbench offers the default one.**
 *
 * The empty state keeps its "no cards yet" sentence and gains a primary
 * button that asks the host to place the default cards — because a fresh
 * board with an empty grid is the first thing a new user sees, and "open
 * the library" alone makes them assemble the workbench by hand.
 */

function card(cardId: string, unsupportedTags: string[] = []): CardInstanceInfo {
  return {
    instanceId: `${cardId}@conn`,
    cardId,
    name: '',
    url: `cockpit://card/${cardId}/index.html`,
    connectionId: 'conn',
    degraded: false,
    unsupportedTags,
  };
}

const broker = { attach: () => undefined, detach: () => undefined } as unknown as CardBroker;

function mount(props: {
  cards?: CardInstanceInfo[];
  showResetDefault?: boolean;
  onResetDefault?: () => void;
}): void {
  render(
    <LocaleContext.Provider value="zh-Hans">
      <WorkbenchPage
        cards={props.cards ?? []}
        units={[]}
        broker={broker}
        theme="dark"
        density="comfortable"
        selectedInstanceId={null}
        onSelect={() => undefined}
        onOpenDetail={() => undefined}
        onRemove={() => undefined}
        onLayoutChange={() => undefined}
        onOpenLibrary={() => undefined}
        onDensity={() => undefined}
        onRefreshCards={() => undefined}
        onResetDefault={props.onResetDefault ?? (() => undefined)}
        showResetDefault={props.showResetDefault ?? true}
      />
    </LocaleContext.Provider>,
  );
}

describe('WorkbenchPage · the empty state offers the default cards', () => {
  it('the empty state keeps its sentence and the library button, and adds the default-cards button as the primary action', () => {
    mount({});
    expect(screen.getByText('还没有卡片')).toBeTruthy();
    expect(screen.getByRole('button', { name: '摆好默认卡片' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '打开卡片库' })).toBeTruthy();
  });

  it('the button asks the host to reset the layout', () => {
    const onResetDefault = vi.fn();
    mount({ onResetDefault });
    fireEvent.click(screen.getByRole('button', { name: '摆好默认卡片' }));
    expect(onResetDefault).toHaveBeenCalledTimes(1);
  });

  it('the button is hidden when the board is connected and no default reading card is supported', () => {
    mount({ showResetDefault: false });
    expect(screen.queryByRole('button', { name: '摆好默认卡片' })).toBeNull();
    // The library stays as the way out.
    expect(screen.getByRole('button', { name: '打开卡片库' })).toBeTruthy();
  });
});

describe('hasSupportedDefaultCard', () => {
  it('no card info at all offers nothing to place (the "no board" case is the caller\'s: it shows the button regardless)', () => {
    expect(hasSupportedDefaultCard([])).toBe(false);
  });

  it('a supported default reading card makes the reset worthwhile', () => {
    expect(hasSupportedDefaultCard([card('cpu-usage', [])])).toBe(true);
  });

  it('every default reading card lacking tags on this board hides the reset', () => {
    expect(
      hasSupportedDefaultCard([
        card('cpu-usage', ['cpu.usage']),
        card('memory', ['mem.usage']),
        card('thermal', ['temp.soc']),
      ]),
    ).toBe(false);
  });

  it('a supported card that is not a default reading card does not count', () => {
    expect(hasSupportedDefaultCard([card('boot-log', [])])).toBe(false);
  });

  it('the list is the list the host seeds (one source: what the host places is offered, what it never places is not)', () => {
    expect([...DEFAULT_READING_CARDS].sort()).toEqual(
      DEFAULT_WORKBENCH.map((entry) => entry.cardId).sort(),
    );
    // Measured while integrating (2026-12-06): the renderer carried a hand copy of the list that named another card
    expect(hasSupportedDefaultCard([card('board-identity', [])])).toBe(true);
    expect(hasSupportedDefaultCard([card('core-load', [])])).toBe(false);
  });
});
