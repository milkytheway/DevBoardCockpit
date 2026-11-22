import { mergeKeyOf, type ErrorCode, type ErrorScope } from '../../shared/errors';

/**
 * The memory of the failures that were already shown.
 *
 * ── What it is for ──
 *
 * → The pop-up is the **one** place every failure comes out of ✓ (the
 *   design record §7.1 ✓) → and a failure that repeats every second would
 *   put the pop-up in front of the user every second ✓ → so the same
 *   failure is shown **once** ✓ and the rest of the repeats are recorded
 *   in the log ✓.
 *
 * ── Which two failures are "the same failure" ──
 *
 * → **The code plus the board or the profile** ✓ — `mergeKeyOf` ✓ (the one
 *   definition ✓ · it lives with the code table ✓) → and **not** the run id
 *   and **not** the session id ✓ (they differ every time ✓ → the same
 *   connection failing again and again would never merge ✓ → "only pop it
 *   up once" would be worthless ✓).
 * → The same code on **two boards** is **two problems** ✓ → they do not
 *   merge ✓.
 *
 * ── When the memory is released ──
 *
 * → A **success of that kind** clears it ✓ (`clearFor` ✓) — "the same kind
 *   of operation succeeded once" ✓ → so the next failure of that kind may
 *   be shown again ✓ (the design record §7.2 ✓).
 * → For a dropped link, the "success" is **the link opening again** ✓ —
 *   not a command that happened to run ✓ — that is the caller's business ✓
 *   and not this class's ✓.
 */

/**
 * The window in which a shown failure stays "already shown".
 *
 * → The design record says **once per session** ✓ → so the default is no
 *   expiry at all ✓ — the memory is released by a success ✓ or by the
 *   application restarting ✓ (a new instance ✓).
 * → The window exists so that a caller that wants a different lifetime can
 *   ask for one ✓ and so that the clock is load-bearing ✓ rather than a
 *   decoration ✓.
 */
const SESSION = Number.POSITIVE_INFINITY;

export class ErrorDedup {
  /** The merge key → the moment it was shown. */
  private readonly shown = new Map<string, number>();
  /** The clock — injectable so that the record is deterministic under test. */
  private readonly now: () => number;
  /** How long a shown failure stays shown. */
  private readonly windowMs: number;

  constructor(opts?: { now?: () => number; windowMs?: number }) {
    this.now = opts?.now ?? (() => Date.now());
    this.windowMs = opts?.windowMs ?? SESSION;
  }

  /**
   * Has this failure already been shown?
   *
   * → **The merge key decides** ✓ — the same code on the same board ✓ →
   *   the same code on another board ✓ → no → a different code ✓ → no.
   */
  alreadyShown(payload: { code: ErrorCode; scope?: ErrorScope }): boolean {
    const key = mergeKeyOf(payload);
    const at = this.shown.get(key);
    if (at === undefined) return false;
    const age = this.now() - at;
    // → A clock that went backwards must not turn a shown failure into a
    //   new one ✓ (the user would see the same pop-up twice ✓).
    if (Number.isNaN(age) || age < this.windowMs) return true;
    this.shown.delete(key);
    return false;
  }

  /** Remember that this failure was shown. */
  markShown(payload: { code: ErrorCode; scope?: ErrorScope }): void {
    this.shown.set(mergeKeyOf(payload), this.now());
  }

  /**
   * Forget the failures of this code — a success of that kind.
   *
   * → With a board id ✓ only that board's entry goes ✓ → without one ✓
   *   every board's entry of that code goes ✓ (the success was not about a
   *   board ✓).
   */
  clearFor(code: ErrorCode, boardId?: string): void {
    if (boardId !== undefined) {
      this.shown.delete(`${code}::${boardId}`);
      return;
    }
    const prefix = `${code}::`;
    for (const key of [...this.shown.keys()]) {
      if (key.startsWith(prefix)) this.shown.delete(key);
    }
  }
}
