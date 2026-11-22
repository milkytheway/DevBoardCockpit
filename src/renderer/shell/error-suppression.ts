import { ERROR_CODES, type ErrorCode } from '../../shared/errors';

/**
 * The list of the error codes the user asked not to see again.
 *
 * ── Where the decision lives ──
 *
 * → The decision is made **before the pop-up** ✓ → so it belongs to the
 *   side that shows the pop-up ✓ → the **renderer** ✓ → and it never needs
 *   the main process ✓ (the main process does not know what the user has
 *   muted ✓).
 * → It sits in `localStorage` ✓ **next to the theme and the language** ✓
 *   (the three of them are the user's settings of the interface ✓) → and
 *   the list **survives a restart** ✓ (the user muted it once ✓ · it stays
 *   muted ✓).
 *
 * ── What it suppresses, and what it does not ──
 *
 * → It suppresses the **pop-up** ✓ — the failure still goes into the log
 *   page ✓ and into the activity log ✓ and it can still be copied for the
 *   agent ✓ (the design record §7.3 ✓: the mute stops the pop-up and never
 *   the record ✓) → so muting a code hides a nuisance ✓ and never hides a
 *   fact ✓.
 * → It works **by code** ✓ — not by board ✓ and not by message ✓ — because
 *   the user muted a **kind** of failure ✓ ("this class of failure is
 *   normal here" ✓) and not one instance of it ✓.
 */

/** The key under which the list is kept. */
export const SUPPRESSED_STORAGE_KEY = 'devboard.suppressedErrors';

/** The codes this build knows — a value that is not in here is not a code. */
const KNOWN: ReadonlySet<string> = new Set<string>(ERROR_CODES);

function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && KNOWN.has(value);
}

/**
 * The suppressed codes.
 *
 * → A **broken** storage yields an empty list ✓ and never a throw ✓ — the
 *   list is a convenience ✓ and a pop-up that does not appear because the
 *   storage is broken would be worse than a pop-up that appears too often
 *   ✓.
 * → A **foreign value** is dropped ✓ — the list is written by an older or
 *   a newer build ✓ and a code this build does not know cannot be shown ✓
 *   and must not be remembered ✓.
 */
export function readSuppressed(): ErrorCode[] {
  try {
    const raw = window.localStorage.getItem(SUPPRESSED_STORAGE_KEY);
    if (raw === null) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    const codes: ErrorCode[] = [];
    for (const value of parsed) {
      if (isErrorCode(value) && !codes.includes(value)) codes.push(value);
    }
    return codes;
  } catch {
    return [];
  }
}

/**
 * Write the list down.
 *
 * → Only the codes of the table are written ✓ (a foreign value is dropped
 *   here too ✓ — the filter has to be on both sides ✓ · otherwise a
 *   foreign value would come back on the next read ✓ and the read would
 *   have to drop it again ✓).
 * → A storage that refuses the write is **not** reported ✓ — the same
 *   reason the theme and the language do not report it ✓ (they are settings
 *   ✓ · a hardened environment must not turn a setting into a failure ✓).
 */
function writeSuppressed(codes: ErrorCode[]): void {
  try {
    window.localStorage.setItem(SUPPRESSED_STORAGE_KEY, JSON.stringify(codes));
  } catch {
    // A storage that cannot be written keeps the list for this window only.
  }
}

/** Is this code muted? */
export function isSuppressed(code: ErrorCode): boolean {
  return readSuppressed().includes(code);
}

/** Mute this code — from now on it does not pop up. */
export function suppressCode(code: ErrorCode): void {
  const current = readSuppressed();
  if (current.includes(code)) return;
  writeSuppressed([...current, code]);
}

/** Unmute this code — the pop-up comes back. */
export function unsuppressCode(code: ErrorCode): void {
  const current = readSuppressed();
  if (!current.includes(code)) return;
  writeSuppressed(current.filter((entry) => entry !== code));
}
