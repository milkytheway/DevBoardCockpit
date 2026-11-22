import {
  AppError,
  ERROR_CODES,
  isRetryable,
  type AppErrorPayload,
  type ErrorCode,
  type ErrorDetail,
  type ErrorScope,
} from '../../shared/errors';

/**
 * The envelope of a failure that reaches the renderer.
 *
 * ── Why the renderer builds one ──
 *
 * → Two paths bring a failure to the shell ✓ (the design record §7.4 ✓):
 *   an IPC call that failed ✓ and a failure the main process pushes over the
 *   notification channel ✓ → **both** have to end up in the same pop-up ✓ →
 *   so both have to become **the same shape** first ✓.
 * → The shape is `AppErrorPayload` ✓ — the same envelope the main process
 *   writes into `errors.log` ✓ → one failure is described once ✓ and the
 *   agent reads the same fields wherever it finds them ✓.
 *
 * ── Why the function may not throw ──
 *
 * → The envelope is built **inside the catch** ✓ → a throw here would
 *   replace the failure with a second failure ✓ → the pop-up would show the
 *   envelope's own crash instead of the fact ✓ → so every step of this file
 *   is written to return something ✓.
 *
 * ── What the bridge does to a thrown error ──
 *
 * → **Measured** with the Electron of this repository ✓ (a hidden window ✓ ·
 *   the preload throws an `AppError` that carries a code ✓) → the context
 *   bridge **rebuilds** the error on the far side ✓ → **only `message` and
 *   `stack` survive** ✓ → the code ✓ the detail ✓ the scope ✓ and even the
 *   name are gone ✓.
 * → So a failure that arrives as a **thrown** error has **no code to keep**
 *   ✓ → its envelope is `INTERNAL` ✓ and its text is the text of the
 *   rejection ✓ → and the way to carry the code across is to push it as
 *   **data** ✓ (the notification channel of the design record §7.4 ✓ · the
 *   payload shape ✓).
 * → That is why this file accepts the **payload shape** ✓ and not only the
 *   class ✓ — the class is exactly the part that does not survive ✓.
 */

/** The codes this build knows — a code that is not in here is not a code. */
const KNOWN: ReadonlySet<string> = new Set<string>(ERROR_CODES);

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && KNOWN.has(value);
}

/**
 * The envelope of a thrown value.
 *
 * → An `AppError` **keeps everything** ✓ — its code ✓ its message ✓ its
 *   detail ✓ its scope ✓ and the moment it happened ✓ — because the layer
 *   that threw it knew all of that ✓ and the pop-up has to show it ✓.
 * → A value that **already carries an envelope** keeps its code ✓ (the
 *   notification channel ✓ → plain data ✓ → see `payloadEnvelope` ✓).
 * → Anything else becomes `INTERNAL` ✓ with the message of the rejection ✓
 *   — `INTERNAL` means "the software did not classify this" ✓ (the same
 *   meaning it has everywhere else ✓).
 */
export function envelopeOf(cause: unknown): AppErrorPayload {
  if (cause instanceof AppError) {
    return {
      code: cause.code,
      message: cause.message,
      retryable: cause.retryable,
      ...(cause.detail !== undefined ? { detail: cause.detail } : {}),
      ...(cause.scope !== undefined ? { scope: cause.scope } : {}),
      at: cause.at,
    };
  }
  // → **The failure of an IPC call** ✓ → the bridge rebuilt the error ✓ →
  //   only the message survived ✓ → the preload kept the payload ✓ → the
  //   code is found by that message ✓ (**without this every failure of an
  //   invoke would be an `INTERNAL` in the pop-up** ✓).
  const kept = keptEnvelope(cause);
  if (kept !== null) return kept;
  const carried = payloadEnvelope(cause);
  if (carried !== null) return carried;
  return { code: 'INTERNAL', message: describe(cause), retryable: false, at: Date.now() };
}

/**
 * The payload the preload kept for the message of the rejection.
 *
 * → **Measured** ✓ (Electron 34.5.8 ✓ · the context bridge rebuilds a thrown
 *   error ✓ → only `message` and `stack` survive ✓) → the code has to come
 *   from somewhere else ✓ → the preload keeps the payload of every failed
 *   invoke ✓ (`src/preload/index.ts` ✓) → and the **message** is the key ✓
 *   (it is the one thing the bridge does carry ✓).
 * → A failure of the **renderer** itself ✓ (the clipboard ✓) finds nothing ✓
 *   → it stays `INTERNAL` ✓.
 */
function keptEnvelope(cause: unknown): AppErrorPayload | null {
  const message = messageOf(cause);
  if (message === undefined) return null;
  const api = (
    globalThis as {
      cockpit?: { failureFor?: (message: string) => AppErrorPayload | undefined };
    }
  ).cockpit;
  const failureFor = api?.failureFor;
  if (typeof failureFor !== 'function') return null;
  try {
    const payload = failureFor(message);
    return payload === undefined ? null : payloadEnvelope(payload);
  } catch {
    // → The lookup must never become the failure ✓
    return null;
  }
}

/** The message of a rejection — the one thing the bridge carries ✓ */
function messageOf(cause: unknown): string | undefined {
  if (typeof cause === 'string') return cause;
  if (cause instanceof Error) return cause.message;
  if (cause !== null && typeof cause === 'object') {
    const message = (cause as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return undefined;
}

/**
 * The envelope of a failure that is **already an envelope**.
 *
 * ── Why this exists at all ──
 *
 * → The preload throws an `AppError` ✓ (`src/preload/index.ts` ✓ · it is
 *   rebuilt from the payload there ✓) → but the preload and the renderer are
 *   **two module registries** ✓ → the class of that error is not the class
 *   of `AppError` here ✓ → `instanceof` says no ✓ → and a failed
 *   `instanceof` would throw the code away ✓ → the pop-up would show "an
 *   internal failure" for a busy port ✓ → so the envelope is recognised by
 *   its **shape** ✓ (a code of the table ✓ and a message ✓) and not by its
 *   prototype ✓.
 * → The **second path** of the design record §7.4 ✓ (the main process
 *   pushes the failure over the notification channel ✓) arrives as **plain
 *   data** ✓ — it is an envelope already ✓ → and it has to survive the same
 *   door ✓ ("every failure comes out of the same place" ✓ §10 ✓) → so this
 *   function accepts the payload shape ✓ and not only the class ✓.
 * → A **plain object** is not an envelope ✓ — `{}` and `{ message: 'x' }`
 *   carry no code ✓ → they land on `INTERNAL` ✓.
 */
function payloadEnvelope(cause: unknown): AppErrorPayload | null {
  if (typeof cause !== 'object' || cause === null || Array.isArray(cause)) return null;
  const record = cause as Record<string, unknown>;
  const rawCode = record['code'];
  const rawMessage = record['message'];
  if (!isErrorCode(rawCode) || typeof rawMessage !== 'string') return null;

  const rawRetryable = record['retryable'];
  const rawAt = record['at'];

  return {
    code: rawCode,
    message: rawMessage,
    // → **The code decides** ✓ (`RETRYABLE_CODES` ✓) — the flag is only
    //   taken from the wire when it is really there ✓.
    retryable: typeof rawRetryable === 'boolean' ? rawRetryable : isRetryable(rawCode),
    ...(isDetail(record['detail']) ? { detail: record['detail'] } : {}),
    ...(isScope(record['scope']) ? { scope: record['scope'] } : {}),
    at: typeof rawAt === 'number' ? rawAt : Date.now(),
  };
}

/** Is this a detail object? The shape is open — the layers add their own fields. */
function isDetail(value: unknown): value is ErrorDetail {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Is this a scope? Only the known members count — the rest is dropped. */
function isScope(value: unknown): value is ErrorScope {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  for (const key of ['boardId', 'profileId', 'cardId', 'runId', 'sessionId'] as const) {
    const member = record[key];
    if (member !== undefined && typeof member !== 'string') return false;
  }
  return true;
}

/**
 * The message of a rejection that carries none.
 *
 * → `String()` is the one conversion that **does not throw for a symbol**
 *   ✓ — but it does throw for an object without a prototype ✓ (`Object.create(null)`
 *   has no `toString` ✓) and for a proxy whose traps throw ✓ → and the
 *   envelope still has to reach the pop-up ✓ → so the conversion is guarded
 *   ✓.
 */
function describe(cause: unknown): string {
  try {
    return String(cause);
  } catch {
    return 'unknown failure';
  }
}
