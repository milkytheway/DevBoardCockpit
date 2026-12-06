/**
 * **The loop of the settings save** — the person confirmed the values of one
 * board ✓ and every connection of that board pack gets them ✓.
 *
 * ── Why the loop is a module of its own ──
 *
 * `main/index.ts` imports Electron, so the rules below cannot be unit tested
 * there — and they are exactly where a silent failure hides: the save used
 * to loop over **every** profile carrying the board pack ✓ and the list
 * contains the **fake board** ✗ → the synthetic board's profile was written
 * to disk with the real board's address ✗ (`profiles/targets/fake-board.json`
 * ✓ — found on 2026-12-05 ✓, AGENTS.md §8 ✓).
 *
 * → The `persist` (and with it the write path) is injected ✓ → this module
 *   stays pure ✓ → the criteria live in `tests/unit/board/` ✓.
 */
import type { BoardValues } from '../../shared/board-setup';
import { isFakeProfileId } from '../hal/fake/profile';
import type { ConnectionProfile } from '../profiles/schema';
import { applyValues } from './prepare';

/** What the save did (the numbers the interface reports back ✓) */
export interface ApplyBoardValuesResult {
  /** The profiles that were written */
  written: string[];
  /** The profiles that stayed as they were */
  kept: string[];
}

export interface ApplyBoardValuesDeps {
  /** The write path (the real one persists into the user directory ✓) */
  persist: (profile: ConnectionProfile) => { written: boolean; reason?: string };
  /**
   * **The set of connections changed** ✓ — fired once when at least one
   * profile was written ✓ → the renderer reads the list again ✓ (finding N1 ✓:
   * nothing told it before ✗).
   */
  onChange?: () => void;
}

/**
 * Fill the confirmed values into every connection of that board pack ✓.
 *
 * → **Only that board pack** ✓ (the values belong to one board ✓ — the guest
 *   machine keeps its own address ✓).
 * → **The fake board is skipped before anything is written** ✓ (AGENTS.md
 *   §8 ✓) → it is in **neither** list ✓ — not written ✓ and not "kept" ✓ —
 *   so the save's result does not count it ✓.
 * → **One change, one event** ✓ — two writes are one mutation of the list ✓
 *   → the event does not fire once per file ✓.
 */
export function applyBoardValuesToProfiles(
  profiles: readonly ConnectionProfile[],
  values: BoardValues,
  deps: ApplyBoardValuesDeps,
): ApplyBoardValuesResult {
  const written: string[] = [];
  const kept: string[] = [];
  for (const profile of profiles) {
    if (profile.board_pack !== values.boardPack) continue;
    // → **The fake board is not the person's board** ✓ — it is synthetic
    //   data ✓ → it never gets the real board's address ✓ and its profile is
    //   never written ✓ (`persistProfile` refuses it too ✓ — the two checks
    //   are deliberate: the skip keeps it out of the result ✓, the refusal
    //   guards every other caller ✓).
    if (isFakeProfileId(profile.id)) continue;
    const updated = applyValues(profile, values);
    const result = deps.persist(updated);
    (result.written ? written : kept).push(profile.id);
  }
  if (written.length > 0) deps.onChange?.();
  return { written, kept };
}
