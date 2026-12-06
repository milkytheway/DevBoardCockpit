import type { AppErrorPayload } from '../../shared/errors';

/**
 * **The landing of the wizard: the board that was just added becomes the
 * board in use.**
 *
 * ── "Added" and "being sampled" are two facts ──
 *
 * | Fact | Decided by | When it fails |
 * |---|---|---|
 * | the board is added | the wizard (the profile and the pack are on the disk) | the wizard answers its failure kinds |
 * | the board is being sampled | `selectBoard` — the one path every "use this board" call goes through | **reported through the one exit** ✓ — the wizard still answers "added" ✓ |
 *
 * → Why the second failure must not reject the `wizardRun` invoke: the
 *   person would read "failed to start" about a board that **is** on the
 *   disk ✓ → run the wizard again ✓ → the board is added twice ✗.
 * → The failure is not hidden either: `reportFailure` is the one exit of
 *   every failure (the log line ✓ and the error pop-up ✓).
 */
export interface LandingDeps {
  /** Makes this board the one in use (it throws when no connection of the board works) */
  selectBoard: (deviceKey: string) => Promise<void>;
  /** The one exit of every failure */
  reportFailure: (payload: AppErrorPayload) => void;
  /** Narrows whatever was thrown into the payload of the one envelope (never throws) */
  toPayload: (err: unknown) => AppErrorPayload;
}

/** What the landing came to */
export interface LandingResult {
  /** Whether the sampling started on the added board */
  started: boolean;
}

export async function landAddedBoard(boardId: string, deps: LandingDeps): Promise<LandingResult> {
  try {
    await deps.selectBoard(boardId);
    return { started: true };
  } catch (err) {
    deps.reportFailure(deps.toPayload(err));
    return { started: false };
  }
}
