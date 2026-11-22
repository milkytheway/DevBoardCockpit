import { describe, it, expect } from 'vitest';
import {
  AppError,
  ERROR_CODES,
  RETRYABLE_CODES,
  appErrorToException,
  isRetryable,
  makeError,
  mergeKeyOf,
  toAppErrorPayload,
  type ErrorCode,
} from '../../src/shared/errors';

/**
 * The error code table is the handle an agent gets.
 *
 * → Its **names are frozen** ✓ → this snapshot is the guard ✓ ("stable
 *   across versions" must not rely on discipline ✓).
 * → Renaming or removing a code breaks this test ✓ → the change has to go
 *   through the contract process ✓.
 */
describe('the error code table', () => {
  it('the codes are exactly these — a rename or a removal breaks this test', () => {
    expect([...ERROR_CODES]).toMatchInlineSnapshot(`
      [
        "CONN_OPEN_FAILED",
        "CONN_CLOSED",
        "CONN_TIMEOUT",
        "CONN_BUSY",
        "PORT_BUSY",
        "TERM_NOT_FOUND",
        "FILE_TRANSFER_FAILED",
        "PACK_INVALID",
        "IPC_INVALID_PAYLOAD",
        "INTERNAL",
        "not_found",
        "denied",
        "timeout",
        "device_absent",
        "SSH_AUTH_NO_CREDENTIAL",
        "SSH_AUTH_REJECTED",
        "SSH_HOST_UNREACHABLE",
        "SSH_HOST_KEY_MISMATCH",
        "ADB_TOOL_MISSING",
        "ADB_DEVICE_OFFLINE",
        "ADB_DEVICE_UNAUTHORIZED",
        "SERIAL_PORT_NOT_FOUND",
        "UNCLASSIFIED",
      ]
    `);
  });

  it('there is no duplicate code', () => {
    expect(new Set(ERROR_CODES).size).toBe(ERROR_CODES.length);
  });

  it('the codes that coincide with the contract reason table use the contract names', () => {
    // → The contract's reason table (docs/spec/01 §2.1.1) says: the AI must
    //   not get two dialects it has to translate between.
    // → So the four overlapping facts keep the contract's names.
    // → Three of them are the reading reasons of `docs/spec/01` §2.1.1 ✓ and
    //   `denied` is the action reason of `docs/spec/04` §4.1 ✓ — two tables,
    //   do not mix them ✓.
    const contractNames = ['not_found', 'denied', 'timeout', 'device_absent'];
    for (const name of contractNames) {
      expect(ERROR_CODES).toContain(name);
    }
  });

  it('the codes of the connection failures carry a transport prefix', () => {
    const connectionCodes = ERROR_CODES.filter(
      (code) => code.startsWith('SSH_') || code.startsWith('ADB_') || code.startsWith('SERIAL_'),
    );
    expect(connectionCodes.length).toBeGreaterThan(0);
    for (const code of connectionCodes) {
      expect(code).toMatch(/^(SSH|ADB|SERIAL)_[A-Z0-9_]+$/);
    }
  });
});

describe('isRetryable', () => {
  it('the temporary failures of the connection are retryable', () => {
    // → The design fixes the set ("the retryable codes are decided").
    expect(isRetryable('PORT_BUSY')).toBe(true);
    expect(isRetryable('CONN_TIMEOUT')).toBe(true);
    expect(isRetryable('SSH_HOST_UNREACHABLE')).toBe(true);
    expect(isRetryable('ADB_DEVICE_OFFLINE')).toBe(true);
    expect(isRetryable('device_absent')).toBe(true);
  });

  it('the configuration failures are not (a retry cannot fix a missing credential)', () => {
    expect(isRetryable('SSH_AUTH_NO_CREDENTIAL')).toBe(false);
    expect(isRetryable('SSH_AUTH_REJECTED')).toBe(false);
    expect(isRetryable('SSH_HOST_KEY_MISMATCH')).toBe(false);
    expect(isRetryable('SERIAL_PORT_NOT_FOUND')).toBe(false);
    expect(isRetryable('denied')).toBe(false);
    expect(isRetryable('not_found')).toBe(false);
  });

  it('every code of the table has a verdict', () => {
    for (const code of ERROR_CODES) {
      expect(typeof isRetryable(code)).toBe('boolean');
    }
    // → The set holds nothing that is not a code of the table.
    for (const code of RETRYABLE_CODES) {
      expect(ERROR_CODES).toContain(code);
    }
  });
});

describe('the envelope', () => {
  it('the code decides the retryability', () => {
    // → Before this version the flag was never filled in in production code.
    const error = makeError('PORT_BUSY', 'serial port COM3 is busy');
    expect(error.retryable).toBe(true);
    expect(makeError('SSH_AUTH_REJECTED', 'refused').retryable).toBe(false);
  });

  it('a caller may still override the retryability (a fact the table cannot know)', () => {
    const error = makeError('FILE_TRANSFER_FAILED', 'the disk is full', { retryable: false });
    expect(error.retryable).toBe(false);
  });

  it('the error carries the scope and the moment', () => {
    const error = makeError('CONN_CLOSED', 'the link dropped', {
      scope: { boardId: 'rk3588-abc', profileId: 'board-serial' },
    });
    expect(error.scope?.boardId).toBe('rk3588-abc');
    expect(typeof error.at).toBe('number');
    expect(error.at).toBeGreaterThan(0);
  });

  it('it is an Error instance — the IPC wrapping must not turn it into [object Object]', () => {
    const error = makeError('CONN_OPEN_FAILED', 'cannot open');
    expect(error).toBeInstanceOf(Error);
    expect(error).toBeInstanceOf(AppError);
    expect(String(error)).toContain('cannot open');
  });

  it('the payload keeps the code, the detail, the scope and the moment', () => {
    const error = makeError('ADB_DEVICE_OFFLINE', 'the device is offline', {
      detail: { source: 'adb', serial: 'ABC123', state: 'offline', raw: 'List of devices attached' },
      scope: { boardId: 'rk3588-abc' },
    });
    const payload = toAppErrorPayload(error);
    expect(payload.code).toBe('ADB_DEVICE_OFFLINE');
    expect(payload.retryable).toBe(true);
    expect(payload.detail?.['serial']).toBe('ABC123');
    expect(payload.scope?.boardId).toBe('rk3588-abc');
    expect(typeof payload.at).toBe('number');
  });

  it('a value that is not an AppError becomes INTERNAL but keeps its message', () => {
    const payload = toAppErrorPayload(new Error('something broke'));
    expect(payload.code).toBe('INTERNAL');
    expect(payload.message).toBe('something broke');
    expect(payload.retryable).toBe(false);
  });

  it('the payload comes back as an exception the receiver can branch on', () => {
    const original = makeError('SERIAL_PORT_NOT_FOUND', 'the port COM9 does not exist', {
      detail: { source: 'serial', port: 'COM9', rawCode: 2 },
      scope: { profileId: 'board-serial' },
    });
    const restored = appErrorToException(toAppErrorPayload(original));
    expect(restored).toBeInstanceOf(AppError);
    expect(restored.code).toBe('SERIAL_PORT_NOT_FOUND');
    expect(restored.detail?.['rawCode']).toBe(2);
    expect(restored.scope?.profileId).toBe('board-serial');
  });
});

describe('mergeKeyOf', () => {
  it('the key is the code plus the board', () => {
    const key = mergeKeyOf({ code: 'PORT_BUSY', scope: { boardId: 'rk3588-abc' } });
    expect(key).toBe('PORT_BUSY::rk3588-abc');
  });

  it('the run id and the session id are NOT part of the key', () => {
    // → They differ every time ✓ → with them in the key the same connection
    //   failing again and again would never merge ✓ → "only pop it up once"
    //   would be worthless ✓.
    const a = mergeKeyOf({
      code: 'PORT_BUSY',
      scope: { boardId: 'rk3588-abc', runId: 'run-1', sessionId: 'sess-1' },
    });
    const b = mergeKeyOf({
      code: 'PORT_BUSY',
      scope: { boardId: 'rk3588-abc', runId: 'run-2', sessionId: 'sess-2' },
    });
    expect(a).toBe(b);
  });

  it('the same code on two different boards is two different problems', () => {
    const a = mergeKeyOf({ code: 'PORT_BUSY', scope: { boardId: 'board-a' } });
    const b = mergeKeyOf({ code: 'PORT_BUSY', scope: { boardId: 'board-b' } });
    expect(a).not.toBe(b);
  });

  it('a failure without a scope still gets a key', () => {
    expect(mergeKeyOf({ code: 'INTERNAL' as ErrorCode })).toBe('INTERNAL::-');
  });
});
