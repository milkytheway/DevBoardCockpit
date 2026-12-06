import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { BoardSetup } from '../../src/renderer/shell/BoardSetup';
import { LocaleContext } from '../../src/renderer/shell/i18n';
import type { CockpitApi } from '../../src/shared/ipc-contract';

/**
 * **The board setup** — the values that belong to **this machine** ✓.
 *
 * | # | Judgment | Why |
 * |---|---|---|
 * | 1 | The detection only **looks** | the person decides what is written ✓ |
 * | 2 | The detected values **fill the fields** | the detection is a proposal ✓ — the person may change it ✓ |
 * | 3 | The port list says **which port answers** | a COM port that exists proves nothing ✓ — a port that answers is the console ✓ |
 * | 4 | **Saving** hands the confirmed values over | the values are the person's ✓ |
 * | 5 | **No board pack → the save is disabled** | without a pack the values belong to nothing ✓ — and the page says why ✓ |
 * | 6 | A port this application holds is reported as **held** ✓ | "no reply" for a port the wizard answered a minute ago is a wrong fact (R15) ✗ |
 */

const DETECTION = {
  adbDevices: [{ serial: 'a1b2c3d4e5f60718', state: 'device', stateText: 'device' }],
  model: 'ATK-DLRK3588 Board',
  address: '192.168.100.10',
  ports: [
    { path: 'COM3', state: 'silent' },
    { path: 'COM5', state: 'busy' },
    { path: 'COM7', state: 'answered' },
  ],
  boardPack: 'rk3588-atk',
  sshKeys: [
    { path: 'C:\\Users\\me\\.ssh\\id_ed25519_board', name: 'id_ed25519_board' },
    { path: 'C:\\Users\\me\\.ssh\\id_ed25519_guest', name: 'id_ed25519_guest' },
  ],
};

function apiMock(overrides: Partial<CockpitApi> = {}): {
  detect: ReturnType<typeof vi.fn>;
  apply: ReturnType<typeof vi.fn>;
} {
  const detect = vi.fn(async () => DETECTION);
  const apply = vi.fn(async () => ({ written: ['board-adb', 'board-serial'], kept: [] }));
  (window as unknown as { cockpit: unknown }).cockpit = {
    boardDetect: detect,
    boardApply: apply,
    ...overrides,
  } as unknown as CockpitApi;
  return { detect, apply };
}

function renderSetup(onApplied = vi.fn()) {
  return render(
    <LocaleContext.Provider value="zh-Hans">
      <BoardSetup onApplied={onApplied} />
    </LocaleContext.Provider>,
  );
}

describe('the board setup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('before a detection it says there is none and what to do — the placeholder stays "—"', async () => {
    apiMock();
    renderSetup();
    // → **The state and the placeholder were the same word ✗** — the state
    //   now tells the person what to do ✓, the placeholder is a dash ✓.
    expect(screen.getByText(/还没有检测/)).toBeTruthy();
    expect(screen.getByText(/点「检测」查看这台电脑上的串口和 ADB 设备/)).toBeTruthy();
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '串口' })).toBeTruthy());
    const port = screen.getByRole('combobox', { name: '串口' }) as HTMLSelectElement;
    expect(port.options[0]?.textContent).toBe('—');
  });

  it('**the detection fills the fields** ✓ (the detection is a proposal ✓)', async () => {
    apiMock();
    renderSetup();
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByDisplayValue('a1b2c3d4e5f60718')).toBeTruthy());
    expect((screen.getByDisplayValue('192.168.100.10') as HTMLInputElement).value).toBe(
      '192.168.100.10',
    );
    // → **The port that answers is offered** ✓
    expect((screen.getByRole('combobox', { name: '串口' }) as HTMLSelectElement).value).toBe('COM7');
  });

  it('**the port list names all three states** ✓ — answered, silent and the one this application holds', async () => {
    apiMock();
    renderSetup();
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '串口' })).toBeTruthy());
    const options = [...(screen.getByRole('combobox', { name: '串口' }) as HTMLSelectElement).options];
    const byPath = (path: string): HTMLOptionElement =>
      options.find((option) => option.value === path) as HTMLOptionElement;
    expect(byPath('COM7').textContent).toContain('已响应');
    expect(byPath('COM3').textContent).toContain('无响应');
    // → **R15** ✓ — the port the application itself is sampling is held ✓,
    //   not "no answer" ✗ (the wizard had marked it answering a minute before ✗).
    const busy = byPath('COM5');
    expect(busy.textContent).toContain('被占用');
    expect(busy.getAttribute('title')).toContain('本应用');
  });

  it('**saving hands the confirmed values over** ✓', async () => {
    const { apply } = apiMock();
    const onApplied = vi.fn();
    renderSetup(onApplied);
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '串口' })).toBeTruthy());
    fireEvent.click(screen.getByText('保存'));
    await waitFor(() => expect(apply).toHaveBeenCalledTimes(1));
    expect(apply.mock.calls[0]?.[0]).toMatchObject({
      boardPack: 'rk3588-atk',
      adbSerial: 'a1b2c3d4e5f60718',
      address: '192.168.100.10',
      serialPort: 'COM7',
    });
    await waitFor(() => expect(onApplied).toHaveBeenCalled());
  });

  it('the saved line says what was written and how many connections — in plain words', async () => {
    apiMock();
    renderSetup();
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '串口' })).toBeTruthy());
    fireEvent.click(screen.getByText('保存'));
    await waitFor(() => {
      expect(screen.getByText(/已把串口、地址等写入这块开发板的 2 条连接/)).toBeTruthy();
    });
  });

  it('**without a board pack the save is disabled and the page says why** ✓', async () => {
    apiMock({
      boardDetect: vi.fn(async () => ({ ...DETECTION, boardPack: null })),
    } as unknown as Partial<CockpitApi>);
    renderSetup();
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByRole('combobox', { name: '串口' })).toBeTruthy());
    const save = screen.getByText('保存') as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    // → **No way to know why ✗** → one honest sentence ✓.
    expect(screen.getByText(/没有读到板子型号（需要 ADB 连上板子），暂时不能保存/)).toBeTruthy();
  });

  it('**a failing detection says so** ✓ (it does not fail silently ✓)', async () => {
    apiMock({
      boardDetect: vi.fn(async () => {
        throw new Error('adb is not installed');
      }),
    } as unknown as Partial<CockpitApi>);
    renderSetup();
    fireEvent.click(screen.getByText('检测'));
    await waitFor(() => expect(screen.getByText(/adb is not installed/)).toBeTruthy());
  });
});
