import { describe, expect, it } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { BoardWizardDialog } from '../../src/renderer/shell/BoardWizardDialog';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { WizardRunResult } from '../../src/shared/ipc-contract';

const OK: WizardRunResult = {
  ok: true,
  kind: 'ok',
  message: 'done',
  hints: [],
  greenCount: 1,
  redCount: 0,
};

function deferred(): { promise: Promise<WizardRunResult>; resolve: (r: WizardRunResult) => void } {
  let resolve!: (r: WizardRunResult) => void;
  const promise = new Promise<WizardRunResult>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function Harness({ pending }: { pending?: { promise: Promise<WizardRunResult> } }): JSX.Element {
  const [open, setOpen] = useState(false);
  return (
    <LocaleContext.Provider value="en">
      <button type="button" onClick={() => setOpen(true)}>
        Add board
      </button>
      {open ? (
        <BoardWizardDialog
          run={() => pending?.promise ?? Promise.resolve(OK)}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </LocaleContext.Provider>
  );
}

async function openAndStartRunning(
  pending: { promise: Promise<WizardRunResult> },
): Promise<void> {
  render(<Harness pending={pending} />);
  const opener = screen.getByRole('button', { name: 'Add board' });
  opener.focus();
  fireEvent.click(opener);

  const dialog = screen.getByRole('dialog', { name: 'Add board' });
  expect(dialog.getAttribute('aria-modal')).toBe('true');

  // A serial line needs a port; there is none without a detection — take the
  // ADB route so the run can start.
  fireEvent.click(screen.getByRole('button', { name: 'ADB' }));
  fireEvent.click(screen.getByRole('button', { name: 'Add the board' }));
  await waitFor(() => {
    expect(screen.getByRole('button', { name: 'Adding the board…' })).toBeTruthy();
  });
}

describe('the board wizard dialog', () => {
  it('opens as a modal, focuses inside it and closes with Escape', () => {
    render(<Harness />);
    const opener = screen.getByRole('button', { name: 'Add board' });
    opener.focus();
    fireEvent.click(opener);

    const dialog = screen.getByRole('dialog', { name: 'Add board' });
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(dialog.contains(document.activeElement)).toBe(true);

    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.activeElement).toBe(opener);
  });

  it('has no decorative English eyebrow', () => {
    render(<Harness />);
    fireEvent.click(screen.getByRole('button', { name: 'Add board' }));
    expect(document.querySelector('.wizard-dialog__eyebrow')).toBeNull();
  });

  it('while the wizard runs, Escape, the overlay and the close button do nothing', async () => {
    // → The unmount left a running host with nowhere to put its result ✗ —
    //   the only exit is locked until the run is over.
    const pending = deferred();
    await openAndStartRunning(pending);

    // Escape is swallowed
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).not.toBeNull();

    // A click on the overlay is swallowed
    const overlay = document.querySelector('.wizard-overlay') as HTMLElement;
    fireEvent.mouseDown(overlay, { target: overlay });
    expect(screen.queryByRole('dialog')).not.toBeNull();

    // The close button is disabled and says why
    const close = screen.getByRole('button', { name: 'Close' }) as HTMLButtonElement;
    expect(close.disabled).toBe(true);
    expect(close.getAttribute('title')).toContain('Adding');

    // The run is over → the exits work again
    pending.resolve(OK);
    await waitFor(() => {
      expect(screen.getByText('Board added')).toBeTruthy();
    });
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
