import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { CardInstanceInfo } from '../../src/shared/ipc-contract';
import { cardLook } from '../../src/renderer/shell/cards';
import { LibraryPage } from '../../src/renderer/shell/pages/LibraryPage';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * **The library names a card what the card names itself, and says what the
 * board does not provide.**
 *
 * The internal word "degraded" is not shown — the person reads what the
 * validation found. And the count line counts cards, not kinds of trouble.
 */

function card(overrides: Partial<CardInstanceInfo> = {}): CardInstanceInfo {
  return {
    instanceId: 'cpu-usage@conn',
    cardId: 'cpu-usage',
    name: 'CPU 占用率',
    url: 'cockpit://card/cpu-usage/index.html',
    connectionId: 'conn',
    degraded: false,
    unsupportedTags: [],
    ...overrides,
  };
}

function mount(cards: CardInstanceInfo[]): void {
  render(
    <LocaleContext.Provider value="zh-Hans">
      <LibraryPage
        cards={cards}
        selectedCardId={null}
        onSelect={() => undefined}
        onOpenDetail={() => undefined}
        onRefresh={() => undefined}
        onPlaceOnWorkbench={() => undefined}
      />
    </LocaleContext.Provider>,
  );
}

describe('LibraryPage · the wording follows the manifest and the board', () => {
  it('the header counts the cards only (no degraded count)', () => {
    mount([card(), card({ cardId: 'memory', instanceId: 'memory@conn', name: '内存' })]);
    const sub = document.querySelector('.page-head__sub');
    expect(sub?.textContent).toBe('2 张卡片');
    expect(sub?.textContent).not.toContain('降级');
  });

  it('a row shows the manifest name; the id stays as the sub line', () => {
    mount([card()]);
    // The name shows in the row and in the detail head.
    expect(screen.getAllByText('CPU 占用率').length).toBeGreaterThanOrEqual(1);
    // The id stays as the row's sub line.
    expect(document.querySelector('.library-row__sub')?.textContent).toContain('cpu-usage');
  });

  it('a degraded card reads the validation-errors sentence, not the degraded pair', () => {
    mount([card({ degraded: true })]);
    expect(screen.getByText('校验发现错误')).toBeTruthy();
    expect(screen.queryByText(/降级 · 校验错误/)).toBeNull();
  });

  it('the detail lists the tags the board does not provide', () => {
    mount([card({ unsupportedTags: ['gpu.usage', 'npu.usage'] })]);
    expect(screen.getByText('这块板不提供')).toBeTruthy();
    expect(screen.getByText(/gpu\.usage/)).toBeTruthy();
  });

  it('a fully supported card lists nothing about provision', () => {
    mount([card()]);
    expect(screen.queryByText('这块板不提供')).toBeNull();
  });
});

describe('cards.ts · the notes describe the card, not one board', () => {
  it('the CPU note does not hard-code a core count', () => {
    expect(cardLook('cpu-usage').note['zh-Hans']).not.toMatch(/8 核/);
    expect(cardLook('cpu-usage').note.en).not.toMatch(/8 cores/);
  });
});
