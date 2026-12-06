import { describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WizardPage } from '../../src/renderer/shell/pages/WizardPage';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { WizardRequest } from '../../src/renderer/shell/pages/WizardPage';
import type { WizardRunResult } from '../../src/shared/ipc-contract';
import type { BoardDetection } from '../../src/shared/board-setup';

/** The success of the interface addendum: `kind` is the discriminator. */
const BASE: WizardRunResult = {
  ok: true,
  kind: 'ok',
  message: 'done — this board now has a pack of its own',
  hints: [],
  greenCount: 12,
  redCount: 1,
  installedDir: 'C:\\Users\\<user>\\AppData\\Roaming\\devboard\\boards\\ATK-DLRK3588',
  boardId: 'ATK-DLRK3588',
  packOrigin: 'new',
};

const DETECTION: BoardDetection = {
  adbDevices: [{ serial: 'a1b2c3d4e5f60718', state: 'device', stateText: 'device' }],
  model: 'ATK-DLRK3588 Board',
  address: '192.168.5.100',
  ports: [
    { path: 'COM3', state: 'silent' },
    { path: 'COM5', state: 'busy' },
    { path: 'COM7', state: 'answered' },
  ],
  boardPack: 'rk3588-atk',
  sshKeys: [],
};

function renderZh(ui: JSX.Element): ReturnType<typeof render> {
  return render(<LocaleContext.Provider value="zh-Hans">{ui}</LocaleContext.Provider>);
}

function pendingRun(): (input: WizardRequest) => Promise<WizardRunResult> {
  return vi.fn((_input: WizardRequest) => new Promise<WizardRunResult>(() => undefined));
}

async function renderWizard(
  run: (input: WizardRequest) => Promise<WizardRunResult>,
  onInstalled = vi.fn(),
  onClose = vi.fn(),
): Promise<ReturnType<typeof render>> {
  const view = renderZh(
    <WizardPage
      run={run}
      detect={async () => DETECTION}
      onInstalled={onInstalled}
      onClose={onClose}
    />,
  );
  await waitFor(() => {
    expect(
      (screen.getByRole('combobox', { name: '串口' }) as HTMLSelectElement).value,
    ).toBe('COM7');
  });
  return view;
}

describe('the board setup wizard — the form', () => {
  it('offers detected COM ports with their three states, and does not ask for a board name', async () => {
    await renderWizard(pendingRun());
    const port = screen.getByRole('combobox', { name: '串口' }) as HTMLSelectElement;
    const baud = screen.getByRole('combobox', { name: '波特率' }) as HTMLSelectElement;

    expect([...port.options].map((option) => option.value).filter(Boolean)).toEqual([
      'COM3',
      'COM5',
      'COM7',
    ]);
    // → **The three states of a port** ✓ (R15: the port this application
    //   itself holds is reported as held ✓ — not as "no answer" ✗).
    const allOptions = [...port.options] as HTMLOptionElement[];
    const byPath = (path: string): HTMLOptionElement =>
      allOptions.find((option) => option.value === path) as HTMLOptionElement;
    expect(byPath('COM7').textContent).toContain('已响应');
    expect(byPath('COM3').textContent).toContain('无响应');
    expect(byPath('COM5').textContent).toContain('被占用');
    // The busy port explains itself (a `title` survives on the option)
    expect(byPath('COM5').getAttribute('title')).toContain('本应用');
    expect([...baud.options].map((option) => option.value)).toContain('1500000');
    expect(screen.queryByLabelText('板子名字')).toBeNull();
  });

  it('while the detection runs it says so, and the label names the board, not "a result"', async () => {
    let release!: (d: BoardDetection) => void;
    const detect = vi.fn(
      () =>
        new Promise<BoardDetection>((resolve) => {
          release = resolve;
        }),
    );
    const view = renderZh(
      <WizardPage run={pendingRun()} detect={detect} onInstalled={vi.fn()} />,
    );
    expect(screen.getByText('已识别的板型')).toBeTruthy();
    expect(screen.getByText('正在识别…')).toBeTruthy();
    release(DETECTION);
    await waitFor(() => {
      expect(screen.getByText('ATK-DLRK3588 Board')).toBeTruthy();
    });
    view.unmount();
  });

  it('ADB disables the serial choices and submits no port, baud rate or board name', async () => {
    const run = pendingRun();
    await renderWizard(run);

    fireEvent.click(screen.getByRole('button', { name: 'ADB' }));
    expect(
      (screen.getByRole('combobox', { name: '串口' }) as HTMLSelectElement).disabled,
    ).toBe(true);
    expect(
      (screen.getByRole('combobox', { name: '波特率' }) as HTMLSelectElement).disabled,
    ).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(run).toHaveBeenCalledWith({
      transport: 'adb',
      port: '',
      baudrate: 0,
    });
  });

  it('submits the selected serial port, and the waiting step is called connect', async () => {
    const run = pendingRun();
    const { container } = await renderWizard(run);
    fireEvent.change(screen.getByRole('combobox', { name: '串口' }), {
      target: { value: 'COM3' },
    });
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(run).toHaveBeenCalledWith({
      transport: 'serial',
      port: 'COM3',
      baudrate: 1500000,
    });
    expect(container.querySelector('.wizard-wait__title')?.textContent).toBe('连接');
  });

  it('the wait advances to capability detection without inventing a percentage', async () => {
    const run = pendingRun();
    const { container } = await renderWizard(run);
    vi.useFakeTimers();
    try {
      fireEvent.click(screen.getByRole('button', { name: '开始添加' }));
      act(() => {
        vi.advanceTimersByTime(6_500);
      });

      expect(container.querySelector('.wizard-wait__title')?.textContent).toBe('检测开发板能力');
      expect(screen.getByRole('status').textContent).not.toContain('%');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('the board setup wizard — the moment of success', () => {
  it('shows the counts in plain words, hands the result to onInstalled and closes with the see-the-readings button', async () => {
    const run = vi.fn(() => Promise.resolve(BASE));
    const onInstalled = vi.fn();
    const onClose = vi.fn();
    const { container } = await renderWizard(run, onInstalled, onClose);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(await screen.findByText('开发板已添加')).toBeTruthy();
    expect(container.querySelector('.wizard-result__title')?.textContent).toBe('开发板已添加');
    // → **A count of what** ✓ — the summary says what the numbers count ✓.
    expect(container.textContent).toContain('项能力正常');
    expect(container.textContent).toContain(`${BASE.redCount} 项不可用`);
    // The first time, one line says what these abilities are.
    expect(container.textContent).toContain('这些是板子的基础读写能力');
    // → **Internal identifiers stay out of the panel** ✓.
    expect(container.textContent).not.toContain('开发板 ID');
    expect(container.textContent).not.toContain('初始配置');
    // A draft this run made: the row says where it is kept.
    expect(container.textContent).toContain('配置保存位置');
    // → **The result itself is handed over** ✓ (the shell needs the payload).
    expect(onInstalled).toHaveBeenCalledTimes(1);
    expect(onInstalled.mock.calls[0]?.[0]).toMatchObject({ kind: 'ok', boardId: 'ATK-DLRK3588' });
    // The primary button closes the wizard exactly as the old Done button
    // did — the shell lands on the workbench, where the default cards now are.
    fireEvent.click(screen.getByRole('button', { name: '查看读数' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('the ability line is explained only the first time', async () => {
    const run = vi.fn(() => Promise.resolve(BASE));
    const { container } = await renderWizard(run, vi.fn(), vi.fn());
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));
    await screen.findByText('开发板已添加');
    expect(container.textContent).toContain('这些是板子的基础读写能力');

    // Add another board, run again: the person has read the line already.
    // (The form starts empty — the person picks the port again.)
    fireEvent.click(screen.getByRole('button', { name: '添加另一块开发板' }));
    fireEvent.change(screen.getByRole('combobox', { name: '串口' }), {
      target: { value: 'COM7' },
    });
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));
    await screen.findByText('开发板已添加');
    expect(container.textContent).not.toContain('这些是板子的基础读写能力');
  });

  it('the back-to-edit button goes back to the form after a success', async () => {
    const run = vi.fn(() => Promise.resolve(BASE));
    await renderWizard(run);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));
    await screen.findByText('开发板已添加');

    fireEvent.click(screen.getByRole('button', { name: '返回修改' }));
    expect(screen.getByRole('button', { name: '开始添加' })).toBeTruthy();
  });

  it('a board the application already knows: the outcome says nothing new was made, and no directory row appears', async () => {
    // → Measured on 2026-12-05 ✓: nothing new was made ✓ → a directory row
    //   would point at a place where nothing landed ✗.
    const known = vi.fn(() =>
      Promise.resolve({ ...BASE, packOrigin: 'matched' as const, installedDir: 'C:\\shipped' }),
    );
    const { container } = await renderWizard(known);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(await screen.findByText('应用自带的配置')).toBeTruthy();
    expect(container.textContent).toContain('应用已自带这块板的配置');
    expect(container.textContent).not.toContain('配置保存位置');
  });

  it('a profile made by an earlier run: the outcome says it was reused and names where it is kept', async () => {
    const again = vi.fn(() => Promise.resolve({ ...BASE, packOrigin: 'reused' as const }));
    const { container } = await renderWizard(again);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(await screen.findByText('开发板已添加')).toBeTruthy();
    expect(container.textContent).toContain('沿用了上次生成的配置');
    expect(container.textContent).toContain('配置保存位置');
    expect(container.textContent).not.toContain('应用已自带');
    expect(screen.getByText('板子配置')).toBeTruthy();
  });
});

describe('the board setup wizard — the hints follow the failure and the transport', () => {
  it('a serial port that cannot be opened: the host hints come first, without duplicates, and the self-occupied line is local', async () => {
    const run = vi.fn(() =>
      Promise.resolve({
        ...BASE,
        ok: false,
        kind: 'port-unopenable' as const,
        installedDir: undefined,
        boardId: undefined,
        packOrigin: undefined,
        message: '**the serial port cannot be opened** —— Access denied',
        // The host knows this situation best — its hints lead the list. One of
        // them duplicates a local hint and must not appear twice.
        hints: ['**检查数据线与供电** ✓', '关闭占用该串口的程序', '本机的第三条提示'],
      }),
    );
    const { container } = await renderWizard(run);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(await screen.findByText(/Access denied/)).toBeTruthy();
    const hints = [
      ...container.querySelectorAll('.wizard-hints li'),
    ].map((li) => li.textContent ?? '');
    // Host hints first, maintainer marks stripped — all three of them, in order
    expect(hints[0]).toBe('检查数据线与供电');
    expect(hints[1]).toBe('关闭占用该串口的程序');
    expect(hints[2]).toBe('本机的第三条提示');
    // The sentence that both the host and the local table know appears once —
    // the host's copy leads, the local duplicate is filtered out
    expect(hints.filter((hint) => hint === '关闭占用该串口的程序')).toHaveLength(1);
    // The local table follows: R15 — the port this application holds gets
    // its own honest line
    expect(hints[3]).toContain('先暂停采样或关闭终端再试');
  });

  it('an ADB no-reply never shows the baud-rate or serial-port hints', async () => {
    // → `no-reply` is reachable over ADB (the wiring falls through) ✓ → a
    //   serial-only hint there sends the person to look for a port that
    //   does not exist ✗.
    const run = vi.fn(() =>
      Promise.resolve({
        ...BASE,
        ok: false,
        kind: 'no-reply' as const,
        installedDir: undefined,
        boardId: undefined,
        packOrigin: undefined,
        message: 'the board said nothing',
        hints: ['**adb 未授权本机** ✓'],
      }),
    );
    const { container } = await renderWizard(run);
    fireEvent.click(screen.getByRole('button', { name: 'ADB' }));
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(await screen.findByText(/adb 未授权本机/)).toBeTruthy();
    const hints = container.textContent ?? '';
    expect(hints).not.toContain('波特率');
    expect(hints).not.toContain('调试串口');
    expect(hints).not.toContain('串口调试工具');
    expect(hints).toContain('确认开发板已上电');
  });

  it('a failed write step is shown as a write failure with disk checks — never as "no response"', async () => {
    // → Measured on 2026-12-05 ✓: the board answered ✓ → the disk was the
    //   problem ✓ → the checks shown have to match the failure ✓.
    const run = vi.fn(() =>
      Promise.resolve({
        ...BASE,
        ok: false,
        kind: 'disk-failed' as const,
        installedDir: undefined,
        boardId: undefined,
        packOrigin: undefined,
        message: '**the files of this board could not be written** —— EACCES: access denied',
        greenCount: 0,
        redCount: 0,
        hints: [],
      }),
    );
    const { container } = await renderWizard(run);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    expect(await screen.findByText(/EACCES/)).toBeTruthy();
    expect(container.querySelector('.wizard-result__title')?.textContent).toBe('写入失败');
    expect(container.textContent, 'the serial hints do not apply').not.toContain('波特率');
    expect(container.textContent).toContain('用户数据目录可写');
    expect(container.textContent).toContain('磁盘有可用空间');
  });

  it('a run that never started says could-not-start, not did-not-start', async () => {
    const run = vi.fn(() => Promise.reject(new Error('the host is gone')));
    const { container } = await renderWizard(run);
    fireEvent.click(screen.getByRole('button', { name: '开始添加' }));

    await screen.findByText('添加开发板失败');
    expect(container.textContent).toContain('未能开始');
  });
});
