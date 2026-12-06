import { useCallback, useEffect, useState } from 'react';
import { envelopeOf } from './error-envelope';
import { errorText } from './error-text';
import { useT, type Localised } from './i18n';
import type { ReportError } from './data';
import type { FileEndpointInfo } from '../../shared/ipc-contract';

/**
 * **Interface wording** —— every string the user can read is in this table ✓.
 */
const strings = {
  // → **One failure, one surface** ✓ — the pop-up says *what* happened ✓
  //   (the 0.2.0 decision ✓) → the inline line points there ✓ and never
  //   repeats the raw message of the tool ✗.
  reasonInDialog: {
    'zh-Hans': '原因见弹窗',
    en: 'The reason is in the dialog box.',
  },
} satisfies Record<string, Localised>;

/**
 * **The link that carries the files** ✓.
 *
 * ── Why the page asks the host for it ──
 *
 * → **The file page does not need an open terminal** ✓ → it asks the host
 *   which link it should use ✓ → the host picks it ✓ (ADB → SSH → serial ✓
 *   · the previous one that is not there ✓ → the next one ✓).
 * → **The page never guesses** ✓ — it does not decide "adb is probably
 *   right" ✓ (that is the host's business ✓ — it knows which board is
 *   current ✓ and whether the credential works ✓).
 *
 * ── Why it is asked **only when the page is open** ✓ ──
 *
 * → The endpoint opens a **connection** ✓ → on the serial line that is
 *   exclusive ✗ → opening it at boot would fight the runtime for the port
 *   ✗ → the file page asks for it ✓ and the page is the one that wants it
 *   ✓.
 */
export function useFileEndpoint(
  /** Is the page open? (then the host is asked ✓) */
  enabled: boolean,
  /** The board that is current ✓ (`null` = none ✓) — the endpoint follows it ✓ */
  boardKey: string | null,
  /**
   * **The one exit** ✓ — the failure of the endpoint goes there ✓ (the page
   * says *where* it happened ✓ · the exit says *what* it was ✓ · the code ✓
   * · the log ✓ · the activity log ✓).
   */
  reportError?: ReportError,
): {
  endpoint: FileEndpointInfo | null;
  busy: boolean;
  error: string | null;
  refresh: () => void;
} {
  const [endpoint, setEndpoint] = useState<FileEndpointInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const t = useT();

  const refresh = useCallback(() => setNonce((n) => n + 1), []);

  useEffect(() => {
    if (!enabled) {
      setEndpoint(null);
      setError(null);
      setBusy(false);
      return undefined;
    }
    const api = window.cockpit;
    if (!api) return undefined;
    let disposed = false;
    setBusy(true);
    setError(null);
    void api
      .filesEndpoint()
      .then((info) => {
        if (disposed) return;
        setEndpoint(info);
        setBusy(false);
      })
      .catch((cause: unknown) => {
        if (disposed) return;
        // → **The failure is the page's own business** ✓ (the host said why ✓)
        setEndpoint(null);
        // → **The inline line is the wording of the code** ✓ (localised ✓ ·
        //   the pop-up carries the raw message alone ✓) — a code the table
        //   does not name says where the reason lives ✓.
        const envelope = envelopeOf(cause);
        setError(
          t(envelope.code === 'INTERNAL' ? strings.reasonInDialog : errorText(envelope.code)),
        );
        setBusy(false);
        // → **And it goes to the one exit** ✓ (without it the failure would
        //   exist only in this line of the page ✗ → no code ✓ → no log ✓).
        reportError?.(envelope);
      });
    return () => {
      disposed = true;
    };
    // → **The board changed** ✓ → the endpoint has to be asked again ✓ (the
    //   links of another board are not the links of this one ✓).
  }, [enabled, boardKey, nonce, reportError]);

  return { endpoint, busy, error, refresh };
}
