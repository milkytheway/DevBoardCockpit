import { appendFileSync, mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { mergeKeyOf, type AppErrorPayload, type ErrorCode, type ErrorDetail, type ErrorScope } from '../../shared/errors';

/**
 * The error log.
 *
 * ── What it is for ──
 *
 * → The pop-up tells the user **now** ✓ → the log tells what happened
 *   **after the application is closed** ✓.
 * → The software is only allowed to **record the facts the tool reported**
 *   ✓ — never a diagnosis ✓ ("so the driver is not installed" is a
 *   diagnosis ✓ and the software has no field for it ✓).
 *
 * ── The format ──
 *
 * → **The same shape as the action audit** (`actions/audit.ts` ✓): one line
 *   per failure ✓ · key=value ✓ · the complex values as JSON ✓ ·
 *   appended and flushed line by line ✓.
 * → It is **not** a new file format ✓ and it has **no rotation and no
 *   retention policy** ✓ (the same as `actions.log` ✓).
 *
 * ── What a line has to keep ──
 *
 * | Field | Why |
 * |---|---|
 * | `code` | the handle the agent branches on |
 * | `detail` | **the raw output** of the tool — the only thing an agent can work with ✓ (adb's `devices` text ✓ · the Win32 code ✓ · ssh2's `level` ✓) |
 * | `scope` | which board / profile / card / run it was about |
 * | `count` | how many times it happened inside the window ✓ |
 *
 * → **No passwords and no credentials** ✓ (the `detail` of the SSH layer
 *   carries the **path** of a key ✓ — never its content ✓).
 */
export interface ErrorLogRow {
  /** Timestamp (milliseconds UTC) */
  at: number;
  /** The stable code */
  code: ErrorCode;
  /** The one-line description */
  message: string;
  /** The technical facts */
  detail?: ErrorDetail;
  /** What the failure was about */
  scope?: ErrorScope;
  /** Whether a retry can help */
  retryable: boolean;
  /** How many times this (code + object) happened inside the window */
  count: number;
}

/** Timestamp prefix (ISO, the same form the action audit uses) */
function stamp(at: number): string {
  return new Date(at).toISOString();
}

/**
 * One log line (line-oriented text, fields separated by spaces).
 *
 * → The complex values go in as JSON ✓ (the same as the audit ✓) → a line
 *   is greppable and a machine can still read it ✓.
 */
export function formatErrorRow(row: ErrorLogRow): string {
  const parts = [
    stamp(row.at),
    `code=${row.code}`,
    `retryable=${String(row.retryable)}`,
    `count=${row.count}`,
  ];
  if (row.scope !== undefined) parts.push(`scope=${JSON.stringify(row.scope)}`);
  if (row.detail !== undefined) parts.push(`detail=${JSON.stringify(row.detail)}`);
  parts.push(`message=${JSON.stringify(row.message)}`);
  return parts.join(' ');
}

/**
 * How long the same failure counts as "the same failure" (milliseconds).
 *
 * → The tag runtime retries with a backoff ✓ → a board that is offline
 *   fails again and again ✓ → one line per attempt would flood the log ✓.
 * → Inside the window only the **count** grows ✓ → the next occurrence
 *   outside the window writes one line with the total ✓.
 */
export const DEFAULT_DEDUP_WINDOW_MS = 60_000;

interface DedupEntry {
  /** When the window of this key opened */
  firstAt: number;
  /** How many times it happened inside the window */
  count: number;
}

export class ErrorLog {
  private readonly entries = new Map<string, DedupEntry>();

  constructor(
    private readonly filePath: string,
    private readonly opts: { now?: () => number; windowMs?: number } = {},
  ) {}

  /**
   * Record one failure.
   *
   * @returns whether a line was written and how many times the failure has
   *   happened inside the window
   */
  record(payload: AppErrorPayload): { written: boolean; count: number } {
    const now = this.now();
    const windowMs = this.opts.windowMs ?? DEFAULT_DEDUP_WINDOW_MS;
    const key = mergeKeyOf(payload);
    const entry = this.entries.get(key);

    if (entry !== undefined && now - entry.firstAt < windowMs) {
      // → Inside the window ✓ → **no line** ✓ → only the count grows ✓.
      entry.count += 1;
      return { written: false, count: entry.count };
    }

    // → The window has passed (or this is the first time) ✓ → one line
    //   with the total ✓ → the count is never lost ✓.
    const count = entry === undefined ? 1 : entry.count + 1;
    this.append(payload, count);
    this.entries.set(key, { firstAt: now, count });
    return { written: true, count };
  }

  /** Write one line unconditionally (no dedup) */
  append(payload: AppErrorPayload, count = 1): void {
    const row: ErrorLogRow = {
      at: payload.at,
      code: payload.code,
      message: payload.message,
      ...(payload.detail !== undefined ? { detail: payload.detail } : {}),
      ...(payload.scope !== undefined ? { scope: payload.scope } : {}),
      retryable: payload.retryable,
      count,
    };
    // → **A failing write never throws** ✓ (the disk is full ✓ · the
    //   directory is not writable ✓ · the file is locked ✓) → the failure
    //   that is being recorded must not be destroyed by the recording ✗.
    try {
      mkdirSync(dirname(this.filePath), { recursive: true });
      appendFileSync(this.filePath, `${formatErrorRow(row)}\n`, 'utf8');
    } catch {
      // → The log is a courtesy ✓ → the pop-up is the one that matters ✓.
    }
  }

  private now(): number {
    return this.opts.now?.() ?? Date.now();
  }
}
