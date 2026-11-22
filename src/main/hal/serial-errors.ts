import type { ErrorCode } from '../../shared/errors';

/**
 * The classification of a serial open failure.
 *
 * ── Why this file exists ──
 *
 * → The binding layer of serialport **hands over no code at all** on Windows ✓
 *   (`@serialport/bindings-cpp/dist/win32.js` → `throw new Error(...)` ✓ —
 *   no `errno` ✓, no `code` property ✓) → what arrives is **one English
 *   sentence** ✓ → and that sentence is built by the **tool's own switch over
 *   `GetLastError()`** ✓ (`@serialport/bindings-cpp/src/serialport_win.cpp`
 *   ✓) → so it carries a **code** ✓ — as a number ("Unknown error code 32"
 *   ✓) or as the **name of the Win32 constant** ("File not found" ✓).
 * → POSIX is the same shape with a different spelling ✓: `strerror(errno)`
 *   (`serialport_unix.cpp:88` ✓) → "No such file or directory" ✓.
 *
 * ── What this file must not do ──
 *
 * → **Never guess from prose** ✓ — "cannot open the serial port" says
 *   nothing about the cause ✓ → it stays `unclassified` ✓.
 *   → The old criterion was `/busy|denied/i` ✓ → that matched a *sentence*
 *     ✓ → and it **missed the sharing violation** ✓ (Win32 32 ✓ = "another
 *     program holds the port" ✓ → the most common cause of all ✓) because
 *     "Unknown error code 32" holds neither "busy" nor "denied" ✓.
 *
 * → The software **transcribes** what the tool reported ✓ → it does not
 *   guess why ✓ (the design record §3.5 ✓) → **there is no "the driver is
 *   missing" code** ✓ → the binding layer has no signal for it ✓ → making
 *   one up would be guessing ✓.
 */

/**
 * The three shapes a serial open failure can have.
 *
 * → `port-not-found` — the port is not there ✓
 * → `busy` — the port is held by someone else ✓ (or the access was refused ✓)
 * → `unclassified` — the tool reported something this software does not know ✓
 */
export type SerialFailure = 'port-not-found' | 'busy' | 'unclassified';

/**
 * What the classifier found out.
 */
export interface SerialClassification {
  /** What the tool reported */
  failure: SerialFailure;
  /** The code the application hands out — the handle an agent branches on */
  code: ErrorCode;
  /** The code the tool reported (the errno name / the Win32 number) */
  rawCode?: string | number;
  /** The message of the tool — verbatim, not paraphrased */
  raw?: string;
}

/* ══════════════════════════════════════════════════════════════════
   The tables — the codes the tool knows
   ══════════════════════════════════════════════════════════════════ */

/** One rule: what the tool reported → what that fact means */
interface Rule {
  /** The failure the fact means */
  readonly failure: SerialFailure;
  /** The code the tool reported (the errno name / the Win32 number) */
  readonly rawCode?: string | number;
}

/**
 * The errno names that arrive **as a code** on the error object.
 *
 * → A POSIX binding that hands over `err.code` ✓ → the code is the fact ✓
 *   → nothing has to be guessed ✓.
 */
const ERRNO_RULES: ReadonlyMap<string, Rule> = new Map<string, Rule>([
  ['ENOENT', { failure: 'port-not-found', rawCode: 'ENOENT' }],
  ['EBUSY', { failure: 'busy', rawCode: 'EBUSY' }],
  ['EACCES', { failure: 'busy', rawCode: 'EACCES' }],
]);

/**
 * The Win32 numbers this software knows.
 *
 * | Number | Constant | What the tool reported |
 * |---|---|---|
 * | 2 | `ERROR_FILE_NOT_FOUND` | the port does not exist |
 * | 5 | `ERROR_ACCESS_DENIED` | the access was refused → the port is busy |
 * | 32 | `ERROR_SHARING_VIOLATION` | another program holds the port → busy |
 *
 * → 32 is the one the old criterion missed ✓ → and it is the most common
 *   cause of all ✓ (another program holds the serial port ✓).
 */
const WIN32_NUMBER_RULES: ReadonlyMap<number, Rule> = new Map<number, Rule>([
  [2, { failure: 'port-not-found', rawCode: 2 }],
  [5, { failure: 'busy', rawCode: 5 }],
  [32, { failure: 'busy', rawCode: 32 }],
]);

/**
 * The names the tool prints on Windows — its own switch over
 * `GetLastError()` (`serialport_win.cpp`).
 *
 * → The number behind the name is the same code ✓ (the tool's switch is a
 *   one-to-one map ✓) → it goes into `rawCode` ✓ → an agent can look the
 *   failure up by the number ✓.
 * → **"Invalid handle" is `ERROR_INVALID_HANDLE` = 6** ✓ (and **not** 21 ✓
 *   — 21 is `ERROR_NOT_READY` ✓ "the device is not ready" ✓ — the number was
 *   wrong in the plan ✓ and the constant is the authority ✓). The text of the
 *   tool is what is matched ✓ · the number is what is recorded ✓.
 * → It stays **unclassified** ✓ — the tool reported a fact this software does
 *   not translate into a code ✓ — **with its number kept** ✓ → the raw text
 *   says what it was ✓.
 */
const WIN32_NAME_RULES: readonly { readonly text: string; readonly rule: Rule }[] = [
  { text: 'File not found', rule: { failure: 'port-not-found', rawCode: 2 } },
  { text: 'Access denied', rule: { failure: 'busy', rawCode: 5 } },
  { text: 'Invalid handle', rule: { failure: 'unclassified', rawCode: 6 } },
];

/**
 * The POSIX texts — `strerror(errno)` (`serialport_unix.cpp:88`).
 *
 * → **The English locale** ✓ — a host whose locale says something else ✓ →
 *   then the failure stays `unclassified` ✓ and the raw message is kept ✓ →
 *   nothing is lost ✓.
 */
const POSIX_TEXT_RULES: readonly { readonly text: string; readonly rule: Rule }[] = [
  { text: 'No such file or directory', rule: { failure: 'port-not-found', rawCode: 'ENOENT' } },
  { text: 'Device or resource busy', rule: { failure: 'busy', rawCode: 'EBUSY' } },
  { text: 'Permission denied', rule: { failure: 'busy', rawCode: 'EACCES' } },
];

/**
 * The failure → the code the application hands out.
 *
 * → `PORT_BUSY` is an **existing** code ✓ → it is reused ✓ → a new code is
 *   not invented for a fact that already has one ✓.
 */
const FAILURE_CODES: ReadonlyMap<SerialFailure, ErrorCode> = new Map<SerialFailure, ErrorCode>([
  ['port-not-found', 'SERIAL_PORT_NOT_FOUND'],
  ['busy', 'PORT_BUSY'],
  ['unclassified', 'UNCLASSIFIED'],
]);

/* ══════════════════════════════════════════════════════════════════
   The classifier
   ══════════════════════════════════════════════════════════════════ */

/**
 * Classify a failure of the serial open.
 *
 * → The **code the tool reported** decides ✓ → never a sentence ✓.
 * → The message of the tool is carried on unchanged ✓ (`raw` ✓) → the
 *   software transcribes ✓ → it does not rewrite the tool's words ✓.
 */
export function classifySerialOpenError(err: unknown): SerialClassification {
  const raw = messageOf(err);
  const text = raw ?? '';

  // 1. The tool handed over a code ✓ (an errno name ✓) → that is the code ✓
  const errno = codeOf(err);
  if (errno !== undefined) {
    const rule = ERRNO_RULES.get(errno);
    if (rule !== undefined) return withRaw(rule, raw);
  }

  // 2. The Windows numeric form ✓ ("Unknown error code 32" ✓)
  const numeric = /Unknown error code (\d+)/.exec(text);
  if (numeric !== null) {
    const win32 = Number(numeric[1]);
    // → A number this software does not know is **not** a reason to guess ✓
    //   → it stays unclassified ✓ **with the number kept** ✓.
    return withRaw(WIN32_NUMBER_RULES.get(win32) ?? { failure: 'unclassified', rawCode: win32 }, raw);
  }

  // 3. The names the tool prints on Windows ✓
  for (const entry of WIN32_NAME_RULES) {
    if (text.includes(entry.text)) return withRaw(entry.rule, raw);
  }

  // 4. The POSIX texts ✓
  for (const entry of POSIX_TEXT_RULES) {
    if (text.includes(entry.text)) return withRaw(entry.rule, raw);
  }

  // 5. Nothing that carries a code ✓ → unclassified ✓ → the message is kept ✓
  return withRaw({ failure: 'unclassified' }, raw);
}

/** The result of a rule, with the message of the tool attached */
function withRaw(rule: Rule, raw: string | undefined): SerialClassification {
  const code = FAILURE_CODES.get(rule.failure) ?? 'UNCLASSIFIED';
  return {
    failure: rule.failure,
    code,
    ...(rule.rawCode !== undefined ? { rawCode: rule.rawCode } : {}),
    ...(raw !== undefined ? { raw } : {}),
  };
}

/** The message of the thrown value — verbatim, never paraphrased */
function messageOf(err: unknown): string | undefined {
  if (typeof err === 'string') return err;
  if (err instanceof Error) return err.message;
  if (err !== null && typeof err === 'object') {
    const message = (err as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return undefined;
}

/** The code on the thrown value — only a string counts (a number is not an errno) */
function codeOf(err: unknown): string | undefined {
  if (err !== null && typeof err === 'object') {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}
