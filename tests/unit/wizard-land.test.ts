import { describe, it, expect, vi } from 'vitest';
import { landAddedBoard } from '../../src/main/wizard/land';
import { toAppErrorPayload, makeError } from '../../src/shared/errors';

/**
 * **The board the wizard just added becomes the board in use** — and a
 * sampling that cannot start on it does not turn "added" into "not added".
 *
 * ── Why this had to be its own function ──
 *
 * → The landing of the wizard used to await the board selection inside the
 *   `wizardRun` handler ✓. When the sampling could not start on the board
 *   that had just been written to the disk ✗ (the port is released a moment
 *   later on Windows ✓) → the invoke rejected ✓ → the wizard said "failed to
 *   start" ✗ about a board that **is** on the disk ✓ → the person ran the
 *   wizard again ✓ → and the board was added twice ✗.
 * → The failure still reaches the person ✓ — through the **one exit** of
 *   every failure ✓ (`reportFailure` ✓ → the error pop-up ✓).
 */
describe('landAddedBoard', () => {
  const deps = (selectBoard: (deviceKey: string) => Promise<void>) => ({
    selectBoard,
    reportFailure: vi.fn(),
    toPayload: toAppErrorPayload,
  });

  it('the added board becomes the one in use', async () => {
    const selectBoard = vi.fn(async (_deviceKey: string): Promise<void> => undefined);
    const d = deps(selectBoard);

    await expect(landAddedBoard('ATK-DLRK3588', d)).resolves.toEqual({ started: true });

    expect(selectBoard).toHaveBeenCalledWith('ATK-DLRK3588');
    expect(d.reportFailure).not.toHaveBeenCalled();
  });

  it('a sampling that cannot start is reported through the one exit — and the board is still "added"', async () => {
    const failure = makeError('CONN_OPEN_FAILED', 'serial port COM3 is busy', {
      detail: { deviceKey: 'ATK-DLRK3588' },
    });
    const selectBoard = vi.fn(async (): Promise<void> => {
      throw failure;
    });
    const d = deps(selectBoard);

    await expect(landAddedBoard('ATK-DLRK3588', d)).resolves.toEqual({ started: false });

    expect(d.reportFailure).toHaveBeenCalledTimes(1);
    expect(d.reportFailure.mock.calls[0]?.[0]).toMatchObject({ code: 'CONN_OPEN_FAILED' });
  });

  it('a failure that is not an application error is narrowed, not thrown back', async () => {
    const selectBoard = vi.fn(async (): Promise<void> => {
      throw new Error('something unplanned');
    });
    const d = deps(selectBoard);

    await expect(landAddedBoard('ATK-DLRK3588', d)).resolves.toEqual({ started: false });
    expect(d.reportFailure).toHaveBeenCalledTimes(1);
  });
});
