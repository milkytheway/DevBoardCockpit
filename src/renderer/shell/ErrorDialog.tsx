import { useEffect, useRef, useState } from 'react';
import type { AppErrorPayload, ErrorCode, ErrorScope } from '../../shared/errors';
import { errorText } from './error-text';
import { CloseIcon, CopyIcon } from './Icons';
import { useT, type Localised } from './i18n';

/**
 * **The one place a failure is shown** ✓ (the design record §7.1 ✓).
 *
 * ── Why one dialog and not a bar ──
 *
 * → There were **two** exits before ✓ (the error bar ✓ and the single-string
 *   state of the shell ✓) and a third one was coming ✓ (the failures the
 *   host pushes over `IPC.errorReport` ✓) → three vocabularies ✗ → so they
 *   became **one** ✓.
 * → A failure that only lives in the console is a failure the user never
 *   sees ✓ — "I clicked and nothing happened" ✗ → so the exit is a **pop-up**
 *   ✓ and not a line in a corner ✓.
 *
 * ── What the pop-up has to carry ──
 *
 * | What | Why |
 * |---|---|
 * | the **code** in a monospace box | the code is the handle the agent gets ✓ — the sentence is for the person ✓ |
 * | the **one-line description** of that code | the person has to know *what kind* of failure this is ✓ (`errorText` ✓) |
 * | the **message** of the failure | the technical fact the host reported ✓ |
 * | the **scope** | the board ✓ the profile ✓ the card ✓ the run — *which* object it is about ✓ |
 * | the **technical detail**, folded | the raw output of the tool lives in there ✓ — it is long ✓ and it is not the first thing to read ✓ |
 *
 * ── The rules of this component ──
 *
 * → It **does not read the storage** ✓ — the shell decides ✓ (the list is
 *   the shell's business ✓ · this component only asks ✓) → so it can be
 *   tested without a browser storage ✓.
 * → The **copy block is English** ✓ — it is pasted into an **agent** ✓
 *   (the interface wording is localised ✓ · the agent's payload is not ✓).
 * → **The backdrop does not close it** ✓ — a failure is dismissed
 *   **deliberately** ✓ (the close button ✓ · Escape ✓) → a click that
 *   happened to land next to the dialog must not silence the failure ✓
 *   (the failure is remembered as shown ✓ → it would not come back ✗).
 */
export interface ErrorDialogProps {
  /** The failure — the envelope the host and the layers agree on ✓ */
  envelope: AppErrorPayload;
  /** The pop-up goes away ✓ */
  onClose: () => void;
  /** Mute this **class** of failure ✓ (the shell writes the list down ✓) */
  onSuppress: (code: ErrorCode) => void;
}

/** The wording of the dialog, in both languages. */
const strings = {
  title: { 'zh-Hans': '操作失败', en: 'The operation failed' },
  code: { 'zh-Hans': '错误码', en: 'Error code' },
  subject: { 'zh-Hans': '对象', en: 'Subject' },
  detail: { 'zh-Hans': '技术细节', en: 'Technical detail' },
  copy: { 'zh-Hans': '复制', en: 'Copy' },
  copied: { 'zh-Hans': '已复制', en: 'Copied' },
  copyFailed: { 'zh-Hans': '复制失败', en: 'Copy failed' },
  suppress: { 'zh-Hans': '不再提示这类错误', en: 'Do not show this kind of error again' },
  close: { 'zh-Hans': '关闭', en: 'Close' },
  closeDialog: { 'zh-Hans': '关闭弹窗', en: 'Close the dialog' },
  retryable: { 'zh-Hans': '可重试', en: 'Retryable' },
  final: { 'zh-Hans': '不可重试', en: 'Not retryable' },
} satisfies Record<string, Localised>;

/** The scope members, in the order they are shown ✓. */
const SCOPE_KEYS = ['boardId', 'profileId', 'cardId', 'runId', 'sessionId'] as const;

type ScopeKey = (typeof SCOPE_KEYS)[number];

/** The interface wording of every scope member ✓ (both languages ✓). */
const scopeLabel: Record<ScopeKey, Localised> = {
  boardId: { 'zh-Hans': '开发板', en: 'Board' },
  profileId: { 'zh-Hans': '连接配置', en: 'Profile' },
  cardId: { 'zh-Hans': '卡片', en: 'Card' },
  runId: { 'zh-Hans': '运行', en: 'Run' },
  sessionId: { 'zh-Hans': '终端会话', en: 'Session' },
};

/**
 * The name of a scope member in the **copy block** ✓.
 *
 * → English ✓ — the block goes into an agent ✓ → and the agent reads the
 *   same names the main process writes into `errors.log` ✓.
 */
const scopeKeyName: Record<ScopeKey, string> = {
  boardId: 'board',
  profileId: 'profile',
  cardId: 'card',
  runId: 'run',
  sessionId: 'session',
};

/**
 * The scope members that are actually filled in ✓.
 *
 * → A scope is **optional** ✓ and only the layer that knows fills it in ✓ →
 *   so the rows that are not there are not drawn ✓ (an empty row reads as a
 *   rendering fault ✓).
 */
function scopeEntries(scope: ErrorScope | undefined): { key: ScopeKey; value: string }[] {
  if (scope === undefined) return [];
  const entries: { key: ScopeKey; value: string }[] = [];
  for (const key of SCOPE_KEYS) {
    const value = scope[key];
    if (typeof value === 'string' && value.length > 0) entries.push({ key, value });
  }
  return entries;
}

/**
 * The text that goes into the clipboard ✓.
 *
 * → The **code** first ✓ (it is the handle ✓) → then the message ✓ → then
 *   the object the failure is about ✓ → then the detail ✓ (the raw output of
 *   the tool ✓ — that is what the agent needs to work with ✓).
 * → It is **one block** ✓ — a code without its context is a code the agent
 *   cannot act on ✗.
 */
export function errorCopyText(envelope: AppErrorPayload): string {
  const lines: string[] = [envelope.code, `message: ${envelope.message}`];
  for (const entry of scopeEntries(envelope.scope)) {
    lines.push(`${scopeKeyName[entry.key]}: ${entry.value}`);
  }
  if (envelope.detail !== undefined) {
    lines.push(`detail: ${JSON.stringify(envelope.detail)}`);
  }
  return lines.join('\n');
}

export function ErrorDialog({
  envelope,
  onClose,
  onSuppress,
}: ErrorDialogProps): JSX.Element {
  const t = useT();
  const [expanded, setExpanded] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const dialogRef = useRef<HTMLDivElement>(null);
  // → The callback is read through a ref ✓ → the effect below runs **once**
  //   ✓ → a new callback every render must not take the focus back and
  //   forth ✗ (the dialog would fight the person for the focus ✗).
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const entries = scopeEntries(envelope.scope);
  const description = errorText(envelope.code);

  /**
   * **The dialog owns the keyboard while it is open** ✓.
   *
   * → **Escape closes it** ✓ (the same key that closes the palette ✓ and the
   *   wizard ✓) — a modal that cannot be left with the keyboard is a modal
   *   the person has to hunt a mouse for ✗.
   * → **Tab stays inside** ✓ — the content behind the dialog must not be
   *   reachable while the dialog is up ✓ (it is a modal ✓).
   * → **The focus goes into the dialog** ✓ when it opens ✓ and **back to
   *   where it was** ✓ when it closes ✓ (the person does not have to hunt
   *   for the control they were on ✗).
   */
  useEffect(() => {
    const root = dialogRef.current;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const focusables = (): HTMLElement[] => {
      if (root === null) return [];
      return [
        ...root.querySelectorAll<HTMLElement>(
          'button:not(:disabled), [href], input:not(:disabled), select:not(:disabled), textarea:not(:disabled), [tabindex]:not([tabindex="-1"])',
        ),
      ];
    };
    root?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        closeRef.current();
        return;
      }
      if (event.key !== 'Tab') return;
      const items = focusables();
      if (items.length === 0) {
        event.preventDefault();
        root?.focus();
        return;
      }
      const first = items[0];
      const last = items[items.length - 1];
      if (first === undefined || last === undefined) return;
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      opener?.focus();
    };
  }, []);

  const copy = (): void => {
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      setCopyState('failed');
      return;
    }
    void clipboard.writeText(errorCopyText(envelope)).then(
      () => setCopyState('copied'),
      () => setCopyState('failed'),
    );
  };

  return (
    <div className="palette-backdrop error-backdrop" role="presentation">
      <div
        ref={dialogRef}
        className="palette error-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={t(strings.title)}
        tabIndex={-1}
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="error-dialog__head">
          <div className="error-dialog__headline">
            <span className="error-dialog__eyebrow">{t(strings.title)}</span>
            <h2 className="error-dialog__title">{t(description)}</h2>
          </div>
          <button
            type="button"
            className="icon-btn icon-btn--quiet"
            onClick={onClose}
            aria-label={t(strings.closeDialog)}
            title={t(strings.closeDialog)}
          >
            <CloseIcon size={14} />
          </button>
        </header>

        <div className="error-dialog__body">
          <div className="error-dialog__row">
            <span className="error-dialog__label">{t(strings.code)}</span>
            <code className="error-dialog__code mono">{envelope.code}</code>
            <span className={`error-dialog__flag${envelope.retryable ? '' : ' is-final'}`}>
              {t(envelope.retryable ? strings.retryable : strings.final)}
            </span>
          </div>

          <p className="error-dialog__message">{envelope.message}</p>

          {entries.length > 0 ? (
            <div className="error-dialog__row">
              <span className="error-dialog__label">{t(strings.subject)}</span>
              <ul className="error-dialog__scope">
                {entries.map((entry) => (
                  <li key={entry.key}>
                    <span className="error-dialog__scope-label">{t(scopeLabel[entry.key])}</span>
                    <code className="mono">{entry.value}</code>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {envelope.detail !== undefined ? (
            <div className="error-dialog__detail-block">
              <button
                type="button"
                className="error-dialog__toggle"
                aria-expanded={expanded}
                onClick={() => setExpanded((value) => !value)}
              >
                {t(strings.detail)}
                <span aria-hidden>{expanded ? '▾' : '▸'}</span>
              </button>
              {expanded ? (
                <pre className="error-dialog__detail mono">
                  {JSON.stringify(envelope.detail, null, 2)}
                </pre>
              ) : null}
            </div>
          ) : null}
        </div>

        <footer className="error-dialog__actions">
          <button type="button" className="btn btn--ghost btn--sm" onClick={copy}>
            <CopyIcon size={12} />
            {copyState === 'copied'
              ? t(strings.copied)
              : copyState === 'failed'
                ? t(strings.copyFailed)
                : t(strings.copy)}
          </button>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => onSuppress(envelope.code)}
          >
            {t(strings.suppress)}
          </button>
          <button type="button" className="btn btn--sm" onClick={onClose}>
            {t(strings.close)}
          </button>
        </footer>
      </div>
    </div>
  );
}
