import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, act } from '@testing-library/react';
import type { CardInstanceInfo } from '../../src/shared/ipc-contract';
import type { CardBroker } from '../../src/renderer/cards/broker';
import { CardShell } from '../../src/renderer/shell/cards/CardShell';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * **Clicking a card's title opens its detail panel.**
 *
 * The title bar is also the drag handle of react-grid-layout, and the moment
 * the button goes down the layout renders its drag placeholder **over** the
 * pressed card — so a `pointerup` bound on the handle itself never fires
 * (measured on 2026-12-06: 1 click out of 6 opened the detail). The fix
 * listens for the release on `window`, wherever it lands.
 *
 * The iframe of the card is not the subject here — it is stubbed out.
 */
vi.mock('../../src/renderer/cards/user-card', () => ({
  UserCard: ({ info }: { info: CardInstanceInfo }) => (
    <div data-testid="user-card-stub">{info.cardId}</div>
  ),
}));

function info(overrides: Partial<CardInstanceInfo> = {}): CardInstanceInfo {
  return {
    instanceId: 'cpu-usage@conn',
    cardId: 'cpu-usage',
    name: 'CPU usage',
    url: 'cockpit://card/cpu-usage/index.html',
    connectionId: 'conn',
    degraded: false,
    unsupportedTags: [],
    ...overrides,
  };
}

const broker = {
  attach: () => undefined,
  detach: () => undefined,
} as unknown as CardBroker;

/** The pointer event class happy-dom provides (PointerEvent when present). */
function pointer(type: string, x: number, y: number): Event {
  const Ctor = window.PointerEvent ?? window.MouseEvent;
  return new Ctor(type, { bubbles: true, cancelable: true, clientX: x, clientY: y });
}

function mount(overrides: Partial<CardInstanceInfo> = {}): {
  onSelect: ReturnType<typeof vi.fn>;
  onOpenDetail: ReturnType<typeof vi.fn>;
  handle: HTMLElement;
} {
  const onSelect = vi.fn();
  const onOpenDetail = vi.fn();
  render(
    <LocaleContext.Provider value="en">
      <CardShell
        info={info(overrides)}
        broker={broker}
        theme="dark"
        selected={false}
        onSelect={onSelect}
        onOpenDetail={onOpenDetail}
        onRemove={vi.fn()}
      />
    </LocaleContext.Provider>,
  );
  const handle = document.querySelector<HTMLElement>('[data-cockpit-drag-handle]')!;
  return { onSelect, onOpenDetail, handle };
}

describe('CardShell · the title click opens the detail panel', () => {
  it('a press released on document.body still selects and opens the detail (the drag placeholder eats the release)', () => {
    const { onSelect, onOpenDetail, handle } = mount();
    handle.dispatchEvent(pointer('pointerdown', 100, 100));
    document.body.dispatchEvent(pointer('pointerup', 101, 101));
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect.mock.calls[0][0].instanceId).toBe('cpu-usage@conn');
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
    expect(onOpenDetail.mock.calls[0][0].cardId).toBe('cpu-usage');
  });

  it('a release anywhere in the document counts (window-level, not the element)', () => {
    const { onSelect, onOpenDetail, handle } = mount();
    handle.dispatchEvent(pointer('pointerdown', 40, 40));
    const elsewhere = document.createElement('div');
    document.body.appendChild(elsewhere);
    elsewhere.dispatchEvent(pointer('pointerup', 42, 43));
    elsewhere.remove();
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onOpenDetail).toHaveBeenCalledTimes(1);
  });

  it('a 30 px travel is a drag, not a click', () => {
    const { onSelect, onOpenDetail, handle } = mount();
    handle.dispatchEvent(pointer('pointerdown', 100, 100));
    document.body.dispatchEvent(pointer('pointerup', 130, 100));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  it('a pointercancel cancels the pending click', () => {
    const { onSelect, onOpenDetail, handle } = mount();
    handle.dispatchEvent(pointer('pointerdown', 100, 100));
    handle.dispatchEvent(pointer('pointercancel', 100, 100));
    document.body.dispatchEvent(pointer('pointerup', 100, 100));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenDetail).not.toHaveBeenCalled();
  });

  it('the press does not leak past unmount (the window listener is removed)', () => {
    const onSelect = vi.fn();
    const onOpenDetail = vi.fn();
    const { unmount } = render(
      <LocaleContext.Provider value="en">
        <CardShell
          info={info()}
          broker={broker}
          theme="dark"
          selected={false}
          onSelect={onSelect}
          onOpenDetail={onOpenDetail}
          onRemove={vi.fn()}
        />
      </LocaleContext.Provider>,
    );
    const handle = document.querySelector<HTMLElement>('[data-cockpit-drag-handle]')!;
    handle.dispatchEvent(pointer('pointerdown', 100, 100));
    unmount();
    document.body.dispatchEvent(pointer('pointerup', 100, 100));
    expect(onSelect).not.toHaveBeenCalled();
    expect(onOpenDetail).not.toHaveBeenCalled();
  });
});

describe('CardShell · the card menu closes on Escape', () => {
  it('Escape closes the ⋯ menu (until now only an outside pointerdown did)', () => {
    const { handle } = mount();
    fireEvent.click(screen.getByRole('button', { name: 'Card menu' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    fireEvent.keyDown(handle, { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
  });

  it('an outside pointerdown still closes it (the old behaviour stays)', () => {
    mount();
    fireEvent.click(screen.getByRole('button', { name: 'Card menu' }));
    expect(screen.getByRole('menu')).toBeTruthy();
    // A raw (non-fireEvent) dispatch is not wrapped in act — the state
    // update it triggers has to be flushed by hand.
    act(() => {
      document.body.dispatchEvent(pointer('pointerdown', 1, 1));
    });
    expect(screen.queryByRole('menu')).toBeNull();
  });
});
