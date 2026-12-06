import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { useFileEndpoint } from '../../src/renderer/shell/useFileEndpoint';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { AppErrorPayload } from '../../src/shared/errors';

/**
 * The endpoint of the file page has to hand its failure to the **one exit**
 * ✓ (the design record §7 ✓).
 *
 * → The pop-up is the one surface that says **what** happened ✓ (the 0.2.0
 *   decision) → the inline line of the page stays a **locator** ✓ (it says
 *   *where* ✓ in the language of the interface ✓) → it never repeats the
 *   raw English message of the host ✗ — one failure, one sentence, one
 *   pop-up ✓.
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

function renderZh(ui: JSX.Element): ReturnType<typeof render> {
  return render(<LocaleContext.Provider value="zh-Hans">{ui}</LocaleContext.Provider>);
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
    renderZh(<EndpointHarness reportError={reportError} />);

    await waitFor(() => expect(reportError).toHaveBeenCalled());
    const envelope = reportError.mock.calls[0]?.[0] as AppErrorPayload;
    expect(envelope.code).toBe('CONN_OPEN_FAILED');
    expect(envelope.message).toContain('cannot connect to this board');

    // → The inline line is the **wording of the code** ✓ (localised ✓) —
    //   the raw English sentence stays in the pop-up alone ✓.
    await waitFor(() =>
      expect(screen.getByTestId('error').textContent).toContain('连接未能打开'),
    );
    expect(screen.getByTestId('error').textContent).not.toContain('cannot connect');
  });

  it('a failure without a known code says the reason is in the dialog — never the raw message', async () => {
    (globalThis as { cockpit?: unknown }).cockpit = {
      filesEndpoint: async () => {
        throw new Error('ECONNRESET somewhere deep in the tool');
      },
    };
    const reportError = vi.fn();
    renderZh(<EndpointHarness reportError={reportError} />);

    await waitFor(() => expect(reportError).toHaveBeenCalled());
    await waitFor(() => {
      expect(screen.getByTestId('error').textContent).toContain('原因见弹窗');
    });
    expect(screen.getByTestId('error').textContent).not.toContain('ECONNRESET');
  });
});
