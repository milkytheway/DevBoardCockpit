import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { useFileEndpoint } from '../../src/renderer/shell/useFileEndpoint';
import type { AppErrorPayload } from '../../src/shared/errors';

/**
 * The endpoint of the file page has to hand its failure to the **one exit**
 * ✓ (the design record §7 ✓).
 *
 * → The page shows the raw message inline ✓ (it says *where* the failure
 *   happened ✓) → but the inline line has **no code** ✓ and **no entry in
 *   the activity log** ✓ → the failure would exist only in one line of one
 *   panel ✗.
 * → So the hook reports the envelope ✓ (the code ✓ · the log ✓ · the
 *   pop-up ✓).
 */
function EndpointHarness({
  reportError,
}: {
  reportError: (envelope: AppErrorPayload) => void;
}): JSX.Element {
  const endpoint = useFileEndpoint(true, 'board-1', reportError);
  return (
    <div>
      <span data-testid="error">{endpoint.error ?? ''}</span>
      <span data-testid="endpoint">{endpoint.endpoint?.id ?? ''}</span>
    </div>
  );
}

describe('the endpoint of the file page', () => {
  beforeEach(() => {
    (globalThis as { cockpit?: unknown }).cockpit = {
      filesEndpoint: async () => {
        throw Object.assign(new Error('cannot connect to this board'), {
          code: 'CONN_OPEN_FAILED',
        });
      },
    };
  });

  it('a failure goes to the one exit — with the code of the failure', async () => {
    const reportError = vi.fn();
    render(<EndpointHarness reportError={reportError} />);

    await waitFor(() => expect(reportError).toHaveBeenCalled());
    const envelope = reportError.mock.calls[0]?.[0] as AppErrorPayload;
    expect(envelope.code).toBe('CONN_OPEN_FAILED');
    expect(envelope.message).toContain('cannot connect to this board');

    // → The inline line stays ✓ (it says where it happened ✓).
    await waitFor(() =>
      expect(screen.getByTestId('error').textContent).toContain('cannot connect'),
    );
  });
});
