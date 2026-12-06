import { describe, it, expect } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { ConnectionInfo } from '../../src/shared/ipc-contract';
import type { RuntimeStatus } from '../../src/shared/runtime-status';
import type { AppErrorPayload } from '../../src/shared/errors';
import { runtimeText, clockTime } from '../../src/renderer/shell/format';
import { errorLogLine } from '../../src/renderer/shell/data';
import { Secondary, type SecondaryStatus } from '../../src/renderer/shell/Secondary';
import { LocaleContext } from '../../src/renderer/shell/i18n';

/**
 * **Every state of the sampling has its own sentence.**
 *
 * The status chip (`.secondary__status`) is the one line that always answers
 * "is the board talking to us right now" — so a paused sampling must not be
 * written as the idle sentence (nothing is idle; the person paused it), and
 * a failure line in the activity log must carry the localised sentence, not
 * a raw English message only.
 */

const CONNS: ConnectionInfo[] = [
  {
    id: 'serial-1',
    label: 'Board · Serial',
    transport: 'serial',
    boardPack: 'rk3588-atk',
    deviceKey: 'ATK-DLRK3588',
    current: true,
    synthetic: false,
    target: 'COM3',
    capabilities: { exec: true, pty: true, files: false, exitCode: false },
  },
];

describe('runtimeText', () => {
  it('a paused sampling says Sampling paused — its own state, not idle', () => {
    const status: RuntimeStatus = { state: 'paused', profileId: 'serial-1' };
    const text = runtimeText(status, CONNS);
    expect(text.label['zh-Hans']).toBe('采样已暂停');
    expect(text.label.en).toBe('Sampling paused');
  });

  it('a paused sampling still names the board it was sampling', () => {
    const status: RuntimeStatus = { state: 'paused', profileId: 'serial-1' };
    expect(runtimeText(status, CONNS).detail['zh-Hans']).toBe('Board · Serial');
  });
});

describe('clockTime', () => {
  it('formats a moment as HH:MM with leading zeros', () => {
    expect(clockTime(Date.parse('2026-12-06T09:05:00'))).toBe('09:05');
    expect(clockTime(Date.parse('2026-12-06T14:32:30'))).toBe('14:32');
  });
});

describe('errorLogLine', () => {
  const envelope: AppErrorPayload = {
    code: 'PORT_BUSY',
    message: 'Port COM3 is already opened by another process.',
    retryable: false,
    at: Date.parse('2026-12-06T10:00:00'),
  };

  it('writes code · localised sentence · raw message (the sentence the person can read)', () => {
    const line = errorLogLine(envelope, 'zh-Hans');
    expect(line).toContain('PORT_BUSY');
    expect(line).toContain('端口被另一个程序占用。');
    expect(line).toContain('Port COM3 is already opened by another process.');
  });

  it('the English interface logs the English sentence', () => {
    const line = errorLogLine(envelope, 'en');
    expect(line).toContain('The port is in use by another program.');
  });
});

describe('the status chip', () => {
  const status: SecondaryStatus = {
    label: { 'zh-Hans': '采样已暂停', en: 'Sampling paused' },
    detail: { 'zh-Hans': 'Board · Serial', en: 'Board · Serial' },
    tone: 'warn',
  };

  it('is the .secondary__status element and carries the paused sentence', () => {
    render(
      <LocaleContext.Provider value="zh-Hans">
        <Secondary
          title={{ 'zh-Hans': '工作台', en: 'Workbench' }}
          status={status}
          groups={[]}
          onCollapse={() => undefined}
        />
      </LocaleContext.Provider>,
    );
    const chip = document.querySelector('.secondary__status');
    expect(chip).toBeTruthy();
    expect(chip?.classList.contains('secondary__status--warn')).toBe(true);
    expect(screen.getByText('采样已暂停')).toBeTruthy();
  });
});
