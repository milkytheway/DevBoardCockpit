/**
 * The error shape used across the project.
 *
 * Every error code is listed here. A new code must be registered in this
 * list rather than introduced at the point of use.
 *
 * ── The code is the handle an agent gets ──
 *
 * → The message is for a human ✓ → the code is what a program branches on ✓
 *   → therefore the **names are frozen** ✓ (`npm test` guards them with a
 *   snapshot ✓ — renaming a code is a contract change ✓).
 * → The codes that coincide with the contract's reason table
 *   (`docs/spec/01-tag-contract.md` §2.1.1 for the reading reasons ✓ and
 *   `docs/spec/04-mcp-tools.md` §4.1 for `denied` ✓) **use the contract's
 *   names**
 *   ✓ — the AI must not get two dialects it has to translate between ✓
 *   (the same rule as `tag-reading.ts` ✓).
 * → The codes of the connection failures are **made up here** ✓ and carry a
 *   transport prefix ✓ (`SSH_` / `ADB_` / `SERIAL_`) ✓ — they are not
 *   contract codes ✓ and they do not enter `docs/spec/` ✓.
 *
 * The design record of this table is
 * `docs/superpowers/specs/2026-11-23-0.2.0-connection-closure-and-error-envelope-design.md`.
 */

/* ══════════════════════════════════════════════════════════════════
   The codes
   ══════════════════════════════════════════════════════════════════ */

/**
 * The stable error codes.
 *
 * ── Three families ──
 *
 * | Family | Shape | Meaning |
 * |---|---|---|
 * | the old ones | `CONN_*`, `PORT_BUSY`, `TERM_NOT_FOUND`, … | frozen since 0.1.0 |
 * | the contract's names | `not_found`, `denied`, `timeout`, `device_absent` | the same fact, the same name as the contract uses (`docs/spec/01` §2.1.1 for the three reading reasons ✓ · `docs/spec/04` §4.1 for `denied` ✓) |
 * | the transport ones | `SSH_*`, `ADB_*`, `SERIAL_*` | a fact the tool reported about the connection |
 *
 * `UNCLASSIFIED` is the landing place of everything this software does not
 * classify — it is **not** a diagnosis: the raw output stays in `detail`.
 */
export type ErrorCode =
  /* ── the codes that already existed (their names are frozen) ── */
  | 'CONN_OPEN_FAILED'
  | 'CONN_CLOSED'
  | 'CONN_TIMEOUT'
  | 'CONN_BUSY'
  | 'PORT_BUSY'
  | 'TERM_NOT_FOUND'
  | 'FILE_TRANSFER_FAILED'
  | 'PACK_INVALID'
  | 'IPC_INVALID_PAYLOAD'
  | 'INTERNAL'
  /* ── the names the contract uses (spec/01 §2.1.1 ✓ · `denied` is the
       action reason of spec/04 §4.1 ✓ — two tables, do not mix them ✓) ── */
  | 'not_found'
  | 'denied'
  | 'timeout'
  | 'device_absent'
  /* ── SSH ── */
  | 'SSH_AUTH_NO_CREDENTIAL'
  | 'SSH_AUTH_REJECTED'
  | 'SSH_HOST_UNREACHABLE'
  | 'SSH_HOST_KEY_MISMATCH'
  /* ── ADB ── */
  | 'ADB_TOOL_MISSING'
  | 'ADB_DEVICE_OFFLINE'
  | 'ADB_DEVICE_UNAUTHORIZED'
  /* ── serial ── */
  | 'SERIAL_PORT_NOT_FOUND'
  /* ── "the tool reported something this software does not classify" ── */
  | 'UNCLASSIFIED';

/**
 * Every code, in one list.
 *
 * → The snapshot test compares this list byte by byte ✓ → **renaming or
 *   removing a code breaks the build** ✓ ("stable across versions" must not
 *   rely on discipline ✓).
 */
export const ERROR_CODES: readonly ErrorCode[] = [
  'CONN_OPEN_FAILED',
  'CONN_CLOSED',
  'CONN_TIMEOUT',
  'CONN_BUSY',
  'PORT_BUSY',
  'TERM_NOT_FOUND',
  'FILE_TRANSFER_FAILED',
  'PACK_INVALID',
  'IPC_INVALID_PAYLOAD',
  'INTERNAL',
  'not_found',
  'denied',
  'timeout',
  'device_absent',
  'SSH_AUTH_NO_CREDENTIAL',
  'SSH_AUTH_REJECTED',
  'SSH_HOST_UNREACHABLE',
  'SSH_HOST_KEY_MISMATCH',
  'ADB_TOOL_MISSING',
  'ADB_DEVICE_OFFLINE',
  'ADB_DEVICE_UNAUTHORIZED',
  'SERIAL_PORT_NOT_FOUND',
  'UNCLASSIFIED',
];

/**
 * The codes a retry can help with.
 *
 * → **The set is fixed** ✓ (the design says "the retryable codes are
 *   decided" ✓) → the code does not guess ✓ — it looks the code up here ✓.
 *
 * | Code | Why a retry can help |
 * |---|---|
 * | `CONN_CLOSED` | the link dropped — reconnecting may work |
 * | `CONN_TIMEOUT` | the deadline passed — the far end may answer next time |
 * | `CONN_BUSY` | a command was still running — the next one may get through |
 * | `PORT_BUSY` | another program holds the port — it may let go |
 * | `FILE_TRANSFER_FAILED` | the link dropped mid-transfer |
 * | `timeout` | a non-transport deadline passed |
 * | `device_absent` | the board may be plugged back in |
 * | `SSH_HOST_UNREACHABLE` | the host may come back |
 * | `ADB_DEVICE_OFFLINE` | the board may finish booting |
 *
 * The configuration failures are **not** in the set: a missing credential, a
 * refused credential, a host key that does not match, a denied permission, a
 * wrong port name and a wrong parameter do not become right by trying again
 * (the user has to do something).
 */
export const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  'CONN_CLOSED',
  'CONN_TIMEOUT',
  'CONN_BUSY',
  'PORT_BUSY',
  'FILE_TRANSFER_FAILED',
  'timeout',
  'device_absent',
  'SSH_HOST_UNREACHABLE',
  'ADB_DEVICE_OFFLINE',
]);

/** Is this code one a retry can help with? */
export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE_CODES.has(code);
}

/* ══════════════════════════════════════════════════════════════════
   The detail — the technical facts, shaped by their source
   ══════════════════════════════════════════════════════════════════ */

/**
 * Which layer produced a piece of detail.
 *
 * → It tells the reader **how to read the fields below** ✓ (the same key
 *   means different things in two sources ✓ — `port` is a serial port in one
 *   and a TCP port in the other ✓).
 */
export type DetailSource = 'ssh' | 'serial' | 'adb' | 'connection' | 'generic';

/**
 * The technical detail of a failure.
 *
 * ── Why it is not `unknown` any more ──
 *
 * → `unknown` lets the implementation drift back into `unknown` ✓ (and then
 *   nobody knows what may be in there ✓). A named shape with a `source`
 *   says **where the facts come from** ✓.
 *
 * → `source` is **optional** ✓ so that the existing call sites (there are
 *   many ✓) do not all have to be rewritten at once ✓ — but every new piece
 *   of transport code sets it ✓.
 *
 * ── What goes in here ──
 *
 * | Field | What it is |
 * |---|---|
 * | `raw` | the **verbatim** output of the tool (adb's `devices` text, the message of the binding layer) |
 * | `rawCode` | the **code** the tool reported (errno, Win32 code, ssh2 `level`, DISCONNECT reason) |
 * | `target` | the object the failure is about (`host:port`, the port name, the serial, the path) |
 *
 * → **No credentials** ✓ (the password and the key content never land here
 *   ✓ — the path of a key is fine ✓).
 */
export interface ErrorDetail {
  /** Which layer produced this detail — the fields below are read by it */
  source?: DetailSource;
  /** The verbatim output of the tool. Not paraphrased, not summarised */
  raw?: string;
  /** The code the tool reported (errno / Win32 code / ssh2 level / disconnect reason) */
  rawCode?: string | number;
  /** The object the failure is about */
  target?: string;
  /** Whatever else this layer wants to keep */
  [key: string]: unknown;
}

/**
 * What the failure is about.
 *
 * → It is filled in by the layer that knows ✓ (the runtime knows the board ✓
 *   · the terminal knows the session ✓ · a card knows its id ✓ · a workflow
 *   knows its run ✓).
 * → It is **not** a key for the merge of the pop-ups ✓ — the merge key is
 *   the code plus the board ✓ (see the design record §7.2 ✓).
 */
export interface ErrorScope {
  /** The board (`device_key`) */
  boardId?: string;
  /** The connection profile */
  profileId?: string;
  /** The card instance */
  cardId?: string;
  /** The workflow run */
  runId?: string;
  /** The terminal session */
  sessionId?: string;
}

/* ══════════════════════════════════════════════════════════════════
   The envelope
   ══════════════════════════════════════════════════════════════════ */

/**
 * Errors must be `Error` instances, not plain objects.
 *
 * The reason is a defect that was actually hit: when the main process throws
 * during `ipcRenderer.invoke`, Electron wraps it as
 * `new Error("Error invoking remote method 'x': " + error)`. If the main
 * process threw a plain object, `String(error)` would be `[object Object]`,
 * and the user would see
 * "Error invoking remote method 'terminal:open': [object Object]"
 * while the sentence "serial port COM3 is busy" never reached the screen.
 *
 * The code, the message and the retryability therefore live on the instance.
 * Across the IPC boundary `toAppErrorPayload` flattens the error into plain
 * data, and `appErrorToException` restores it on the other side.
 */
export class AppError extends Error {
  readonly code: ErrorCode;
  /** Whether the same input would succeed on a retry (fixed per code) */
  readonly retryable: boolean;
  /** Supplementary information (port number, field name). Safe data only, no stack */
  readonly detail?: ErrorDetail;
  /** What the failure is about */
  readonly scope?: ErrorScope;
  /** When it happened (milliseconds UTC) */
  readonly at: number;

  constructor(
    code: ErrorCode,
    message: string,
    extra?: { retryable?: boolean; detail?: ErrorDetail; scope?: ErrorScope; at?: number },
  ) {
    super(message);
    this.name = 'AppError';
    this.code = code;
    // → **The code decides** ✓ (the design says the retryable codes are
    //   fixed ✓) → a caller may still override it ✓ (a fact the code table
    //   cannot know ✓ — "this particular file transfer hit a full disk" ✓).
    this.retryable = extra?.retryable ?? isRetryable(code);
    if (extra?.detail !== undefined) this.detail = extra.detail;
    if (extra?.scope !== undefined) this.scope = extra.scope;
    this.at = extra?.at ?? Date.now();
  }
}

export function makeError(
  code: ErrorCode,
  message: string,
  extra?: { retryable?: boolean; detail?: ErrorDetail; scope?: ErrorScope; at?: number },
): AppError {
  return new AppError(code, message, extra);
}

/** The error payload carried across the IPC boundary (plain, structured-cloneable data) */
export interface AppErrorPayload {
  code: ErrorCode;
  message: string;
  retryable: boolean;
  detail?: ErrorDetail;
  scope?: ErrorScope;
  at: number;
}

/**
 * Any thrown value becomes a payload that can cross the IPC boundary.
 *
 * Values that are not `AppError` (a native `Error`, a string, an arbitrary
 * object) are mapped to `INTERNAL`, but the message is preserved: it is the
 * only part the user can read.
 */
export function toAppErrorPayload(err: unknown): AppErrorPayload {
  if (err instanceof AppError) {
    return {
      code: err.code,
      message: err.message,
      retryable: err.retryable,
      ...(err.detail !== undefined ? { detail: err.detail } : {}),
      ...(err.scope !== undefined ? { scope: err.scope } : {}),
      at: err.at,
    };
  }
  if (err instanceof Error) {
    return { code: 'INTERNAL', message: err.message, retryable: false, at: Date.now() };
  }
  return { code: 'INTERNAL', message: String(err), retryable: false, at: Date.now() };
}

/**
 * Payload becomes an `Error` instance, so the receiving side gets an
 * exception it can branch on by `err.code`.
 *
 * "The serial port is busy" and "the board is offline" need different
 * messages, and the code is what distinguishes them.
 */
export function appErrorToException(payload: AppErrorPayload): AppError {
  return new AppError(payload.code, payload.message, {
    retryable: payload.retryable,
    ...(payload.detail !== undefined ? { detail: payload.detail } : {}),
    ...(payload.scope !== undefined ? { scope: payload.scope } : {}),
    at: payload.at,
  });
}

/* ══════════════════════════════════════════════════════════════════
   The merge key — which two failures are "the same failure"
   ══════════════════════════════════════════════════════════════════ */

/**
 * How a layer hands a failure to the one place that shows it.
 *
 * → The failures that do not come back as an IPC failure ✓ (a workflow step
 *   that failed ✓ · a card whose host call threw ✓ · a terminal whose link
 *   dropped ✓ · an MCP tool that failed ✓) reach the renderer through this
 *   callback ✓ → the main process wires it once ✓ (in `main/index.ts` ✓) →
 *   every layer that has one takes it as a dependency ✓ → **no layer has to
 *   know the renderer exists** ✓.
 */
export type ErrorReporter = (payload: AppErrorPayload) => void;

/**
 * The key that decides whether two failures are the same one.
 *
 * → **The code plus the object** ✓ — **not** the run id and **not** the
 *   session id ✓ (those differ every time ✓ → the same connection failing
 *   again and again would never merge ✓ → "only pop it up once" would be
 *   worthless ✓).
 * → The board / the profile is what tells two failures of the same code
 *   apart ✓ (the same code on two different boards is two different
 *   problems ✓).
 */
export function mergeKeyOf(payload: {
  code: ErrorCode;
  scope?: ErrorScope;
}): string {
  const board = payload.scope?.boardId ?? payload.scope?.profileId ?? '-';
  return `${payload.code}::${board}`;
}
