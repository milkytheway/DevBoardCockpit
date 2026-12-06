import { useEffect, useRef, useState } from 'react';
import type { CardInstanceInfo } from '../../../shared/ipc-contract';
import type { ThemeName } from '../../../shared/theme/seed';
import type { CardBroker } from '../../cards/broker';
import { UserCard } from '../../cards/user-card';
import { cardLook } from '../cards';
import { CardGlyph } from '../CardGlyph';
import { pick, useLocale, useT, type Localised } from '../i18n';


const strings = {
  degraded: { 'zh-Hans': '降级运行', en: 'degraded' },
  running: { 'zh-Hans': '运行中', en: 'running' },
  cardHandle: { 'zh-Hans': '移动卡片', en: 'Move card' },
  cardMenu: { 'zh-Hans': '卡片菜单', en: 'Card menu' },
  viewDetail: { 'zh-Hans': '查看详情', en: 'View the details' },
  removeCard: { 'zh-Hans': '从主区拿走', en: 'Take it out of the work area' },
} satisfies Record<string, Localised>;

/**
 * The host-drawn chrome around one card.
 *
 * ── the host draws it, the card never can ──
 *
 * A card is an opaque origin: it cannot reach the host's DOM at all
 * (contract §6). So the title bar, the drag handle, the state chip and the
 * menu are **ours** — the card only draws inside its iframe.
 *
 * ── dragging and clicking share one element ──
 *
 * The whole title bar is the drag handle (react-grid-layout's
 * `draggableHandle`), and it is also the "open the detail panel" target.
 * react-grid-layout's drag routine swallows the `click` event — and its drag
 * placeholder covers the pressed card the moment the button goes down — so
 * the click is detected from the pointer travel with the release listened
 * for on `window`: down and up within a few pixels means a click (wherever
 * the release landed), anything further means a drag.
 *
 * `data-cockpit-drag-handle` / `data-card-id` are the e2e hooks the layout
 * test looks for, and they must stay on this element.
 */
export function CardShell({
  info,
  broker,
  theme,
  selected,
  onSelect,
  onOpenDetail,
  onRemove,
}: {
  info: CardInstanceInfo;
  broker: CardBroker;
  theme: ThemeName;
  selected: boolean;
  onSelect: (info: CardInstanceInfo) => void;
  onOpenDetail: (info: CardInstanceInfo) => void;
  onRemove: (info: CardInstanceInfo) => void;
}): JSX.Element {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const downRef = useRef<{ x: number; y: number } | null>(null);
  const look = cardLook(info.cardId);
  const t = useT();
  const locale = useLocale();

  // Close the menu when the pointer goes down anywhere else. `pointerdown`
  // (not `mousedown`) also covers touch and pen on Windows.
  useEffect(() => {
    if (!menuOpen) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (menuRef.current?.contains(event.target as Node)) return;
      setMenuOpen(false);
    };
    // **Escape closes it too** — a menu that only closes on an outside
    // click strands the keyboard.
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      setMenuOpen(false);
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [menuOpen]);

  // ── The click that shares the element with the drag ──
  //
  // The whole title bar is react-grid-layout's `draggableHandle`, and the
  // moment the button goes down the layout renders its drag placeholder
  // (z-index: 2) **over** the pressed card — a `pointerup` bound on the
  // handle itself lands on the placeholder and never fires (measured on
  // 2026-12-06: the detail opened in 1 click out of 6).
  //
  // → So the release is listened for on `window`: wherever it lands, it
  //   fires. Travel ≤ 4 px means a click; anything longer was a drag, and
  //   the drag behaviour of react-grid-layout is untouched.
  // → The listeners remove themselves after one use, and `pointercancel`
  //   (the system taking the pointer away) cancels the pending click.
  // → The two handlers are **created once** and read the latest props
  //   through a ref — the unmount cleanup has to remove exactly the
  //   listener that was added, so the identity must never change.
  const implRef = useRef({ info, onSelect, onOpenDetail });
  implRef.current = { info, onSelect, onOpenDetail };
  const listenersRef = useRef<{ up: (event: PointerEvent) => void; cancel: () => void } | null>(
    null,
  );
  if (listenersRef.current === null) {
    const cancel = (): void => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      downRef.current = null;
    };
    const up = (event: PointerEvent): void => {
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', cancel);
      const down = downRef.current;
      downRef.current = null;
      if (down === null) return;
      const travel = Math.hypot(event.clientX - down.x, event.clientY - down.y);
      if (travel > 4) return;
      const current = implRef.current;
      current.onSelect(current.info);
      current.onOpenDetail(current.info);
    };
    listenersRef.current = { up, cancel };
  }

  useEffect(
    () => () => {
      // Unmount while a press is pending → the window listeners must not stay.
      const listeners = listenersRef.current;
      if (listeners === null) return;
      window.removeEventListener('pointerup', listeners.up);
      window.removeEventListener('pointercancel', listeners.cancel);
    },
    [],
  );

  const onHandlePointerDown = (event: React.PointerEvent): void => {
    // Only the primary button starts a click; the travel guard keeps
    // everything longer than a click a drag.
    if (event.button !== 0) return;
    const listeners = listenersRef.current;
    if (listeners === null) return;
    downRef.current = { x: event.clientX, y: event.clientY };
    window.addEventListener('pointerup', listeners.up);
    window.addEventListener('pointercancel', listeners.cancel);
  };

  return (
    <section
      className={`cockpit-card${selected ? ' is-selected' : ''}`}
      data-card-id={info.cardId}
      data-instance-id={info.instanceId}
    >
      <header className="cockpit-card__head">
        <div
          className="cockpit-card__handle"
          data-cockpit-drag-handle="true"
          data-card-id={info.cardId}
          aria-label={`${t(strings.cardHandle)} · ${pick(look.name, locale)}`}
          onPointerDown={onHandlePointerDown}
        >
          <span className="cockpit-card__grip" aria-hidden>
            ⋮⋮
          </span>
          <span className="cockpit-card__icon" aria-hidden>
            <CardGlyph icon={look.icon} size={16} />
          </span>
          <span className="cockpit-card__titles">
            <span className="cockpit-card__title">{pick(look.name, locale)}</span>
          </span>
        </div>
        <span
          className={`state-chip state-chip--dot${info.degraded ? ' state-chip--warn' : ' state-chip--ok'}`}
          title={info.degraded ? pick(strings.degraded, locale) : pick(strings.running, locale)}
          aria-label={info.degraded ? pick(strings.degraded, locale) : pick(strings.running, locale)}
        >
          <span className={`live-dot live-dot--${info.degraded ? 'warn' : 'ok'}`} aria-hidden />
        </span>
        <div className="card-menu" ref={menuRef}>
          <button
            type="button"
            className="icon-btn icon-btn--quiet"
            aria-label={t(strings.cardMenu)}
            aria-expanded={menuOpen}
            title={t(strings.cardMenu)}
            onClick={() => setMenuOpen((open) => !open)}
          >
            ⋯
          </button>
          {menuOpen ? (
            <div className="card-menu__pop" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setMenuOpen(false);
                  onOpenDetail(info);
                }}
              >
                {t(strings.viewDetail)}
              </button>
              <button
                type="button"
                role="menuitem"
                className="is-danger"
                onClick={() => {
                  setMenuOpen(false);
                  onRemove(info);
                }}
              >
                {t(strings.removeCard)}
              </button>
            </div>
          ) : null}
        </div>
      </header>
      {/*
        The iframe gets its theme tokens injected by the protocol handler when
        the document loads. A theme switch therefore remounts the frame (key =
        theme) so the next request carries the new tokens; the card itself is
        stateless and re-subscribes through the broker.
      */}
      <div className="cockpit-card__body" key={`${theme}:${locale}`}>
        <UserCard info={info} broker={broker} locale={locale} />
      </div>
    </section>
  );
}
