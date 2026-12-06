import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { CommandPalette, type Command } from '../../src/renderer/shell/CommandPalette';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * **Restoring the default layout asks first when cards are placed.**
 *
 * The palette command carries a confirm sentence; the palette must not run
 * the command until the person presses restore — and with an empty workbench
 * the Shell passes no confirm at all, so the command runs directly (the
 * second path, covered in `shell-app.test.tsx` with the real Shell).
 */

function command(overrides: Partial<Command> = {}): Command {
  return {
    id: 'restore-default-layout',
    label: { 'zh-Hans': '恢复默认布局', en: 'Restore the default layout' },
    confirm: {
      'zh-Hans': '工作台会换回默认的卡片和位置，你拖动过的位置会丢失。',
      en: 'The workbench goes back to the default cards and positions; the positions you dragged are lost.',
    },
    run: () => undefined,
    ...overrides,
  };
}

function mountPalette(commands: Command[], onClose = vi.fn()): ReturnType<typeof vi.fn> {
  render(
    <LocaleContext.Provider value="zh-Hans">
      <CommandPalette open commands={commands} onClose={onClose} />
    </LocaleContext.Provider>,
  );
  return onClose;
}

describe('CommandPalette · a command with a confirm sentence asks first', () => {
  it('choosing the command shows the sentence and does NOT run it yet', () => {
    const run = vi.fn();
    mountPalette([command({ run })]);
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    expect(run).not.toHaveBeenCalled();
    expect(screen.getByText('工作台会换回默认的卡片和位置，你拖动过的位置会丢失。')).toBeTruthy();
    expect(screen.getByRole('button', { name: '恢复' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '取消' })).toBeTruthy();
  });

  it('restore runs the command and closes the palette', () => {
    const run = vi.fn();
    const onClose = mountPalette([command({ run })]);
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    fireEvent.click(screen.getByRole('button', { name: '恢复' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('cancel keeps the palette open and never runs the command', () => {
    const run = vi.fn();
    const onClose = mountPalette([command({ run })]);
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    fireEvent.click(screen.getByRole('button', { name: '取消' }));
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    // Back to the list — the command can still be chosen again.
    expect(screen.getByRole('button', { name: '恢复默认布局' })).toBeTruthy();
  });

  it('Escape closes the confirm and stays in the palette', () => {
    const run = vi.fn();
    const onClose = mountPalette([command({ run })]);
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(run).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: '恢复默认布局' })).toBeTruthy();
  });
});

describe('CommandPalette · a command without a confirm runs directly', () => {
  it('runs and closes on the first activation', () => {
    const run = vi.fn();
    const onClose = mountPalette([command({ confirm: undefined, run })]);
    fireEvent.click(screen.getByRole('button', { name: '恢复默认布局' }));
    expect(run).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
