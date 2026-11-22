import { describe, it, expect } from 'vitest';
import { mkdirSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ErrorLog, formatErrorRow, DEFAULT_DEDUP_WINDOW_MS } from '../../src/main/logging/error-log';
import { makeError, toAppErrorPayload, type AppErrorPayload } from '../../src/shared/errors';

function payloadOf(over: Partial<AppErrorPayload> = {}): AppErrorPayload {
  return {
    code: 'PORT_BUSY',
    message: 'serial port COM3 is busy',
    retryable: true,
    at: 1_700_000_000_000,
    ...over,
  };
}

describe('formatErrorRow', () => {
  it('one line, key=value, the complex values as JSON', () => {
    const line = formatErrorRow({
      at: Date.UTC(2026, 10, 23, 0, 0, 0),
      code: 'SERIAL_PORT_NOT_FOUND',
      message: 'the serial port COM9 does not exist',
      detail: { source: 'serial', port: 'COM9', rawCode: 2 },
      scope: { boardId: 'rk3588-abc' },
      retryable: false,
      count: 1,
    });
    expect(line).toContain('code=SERIAL_PORT_NOT_FOUND');
    expect(line).toContain('retryable=false');
    expect(line).toContain('count=1');
    expect(line).toContain('scope={"boardId":"rk3588-abc"}');
    expect(line).toContain('detail={"source":"serial"');
    expect(line).toContain('message="the serial port COM9 does not exist"');
    // → One line ✓ (a newline inside the message would break the format ✓)
    expect(line).not.toContain('\n');
  });

  it('the raw output of the tool stays in the detail — it is the only thing an agent can work with', () => {
    const line = formatErrorRow({
      at: 0,
      code: 'ADB_DEVICE_OFFLINE',
      message: 'the device is offline',
      detail: { source: 'adb', raw: 'List of devices attached\nABC123\toffline' },
      retryable: true,
      count: 1,
    });
    expect(line).toContain('List of devices attached');
  });
});

describe('ErrorLog', () => {
  it('a failure becomes one line in the file', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'logs', 'errors.log');
    const log = new ErrorLog(file, { now: () => 1_000 });
    log.record(payloadOf());
    const text = readFileSync(file, 'utf8');
    expect(text.trimEnd().split('\n')).toHaveLength(1);
    expect(text).toContain('code=PORT_BUSY');
  });

  it('it creates the directory of the log', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'deep', 'logs', 'errors.log');
    new ErrorLog(file).record(payloadOf());
    expect(readFileSync(file, 'utf8')).toContain('code=PORT_BUSY');
  });

  it('the same failure inside the window does not add a line — only the count grows', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'errors.log');
    let now = 1_000;
    const log = new ErrorLog(file, { now: () => now });
    expect(log.record(payloadOf()).written).toBe(true);
    now += 1_000;
    const second = log.record(payloadOf());
    expect(second.written).toBe(false);
    expect(second.count).toBe(2);
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(1);
  });

  it('when the window has passed, one line with the total is written', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'errors.log');
    let now = 1_000;
    const log = new ErrorLog(file, { now: () => now });
    log.record(payloadOf());
    now += 1_000;
    log.record(payloadOf());
    now += DEFAULT_DEDUP_WINDOW_MS + 1;
    const third = log.record(payloadOf());
    expect(third.written).toBe(true);
    expect(third.count).toBe(3);
    const lines = readFileSync(file, 'utf8').trimEnd().split('\n');
    expect(lines).toHaveLength(2);
    expect(lines[1]).toContain('count=3');
  });

  it('two different boards are two different problems — they do not merge', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'errors.log');
    const log = new ErrorLog(file, { now: () => 1_000 });
    log.record(payloadOf({ scope: { boardId: 'board-a' } }));
    log.record(payloadOf({ scope: { boardId: 'board-b' } }));
    expect(readFileSync(file, 'utf8').trimEnd().split('\n')).toHaveLength(2);
  });

  it('it takes the envelope of an AppError unchanged', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'errors.log');
    const log = new ErrorLog(file);
    const error = makeError('ADB_DEVICE_UNAUTHORIZED', 'the device is not authorized', {
      detail: { source: 'adb', serial: 'ABC123', state: 'unauthorized' },
      scope: { boardId: 'rk3588-abc' },
    });
    log.record(toAppErrorPayload(error));
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('code=ADB_DEVICE_UNAUTHORIZED');
    expect(text).toContain('retryable=false');
    expect(text).toContain('ABC123');
  });

  it('no credential ever reaches the log — the detail of the SSH layer carries the path of a key, not its content', () => {
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'errors.log');
    const log = new ErrorLog(file);
    log.record(
      payloadOf({
        code: 'SSH_AUTH_REJECTED',
        message: 'the SSH host 10.0.0.1:22 refused the credential',
        detail: { source: 'ssh', host: '10.0.0.1', port: 22, path: 'C:\\keys\\id_ed25519' },
      }),
    );
    const text = readFileSync(file, 'utf8');
    expect(text).toContain('id_ed25519');
    expect(text).not.toContain('PRIVATE KEY');
  });
});

describe('a failing write', () => {
  it('never throws — the failure that is being recorded must not be destroyed by the recording', () => {
    // → The path of the log is a **directory** ✓ → every write fails ✓
    //   (EISDIR ✓) → the write must be swallowed ✓.
    const dir = mkdtempSync(join(tmpdir(), 'cockpit-errlog-'));
    const file = join(dir, 'errors.log');
    mkdirSync(file, { recursive: true });

    const log = new ErrorLog(file);
    expect(() => log.record(payloadOf())).not.toThrow();
    // → And the failure is still counted ✓ (the dedup does not break ✓).
    expect(log.record(payloadOf()).count).toBe(2);
  });
});
