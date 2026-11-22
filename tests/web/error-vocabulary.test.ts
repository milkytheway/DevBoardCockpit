import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ERROR_CODES,
  makeError,
  type AppErrorPayload,
  type ErrorCode,
} from '../../src/shared/errors';
import { ERROR_TEXT, errorText } from '../../src/renderer/shell/error-text';
import { envelopeOf } from '../../src/renderer/shell/error-envelope';
import {
  SUPPRESSED_STORAGE_KEY,
  isSuppressed,
  readSuppressed,
  suppressCode,
  unsuppressCode,
} from '../../src/renderer/shell/error-suppression';
import { ErrorDedup } from '../../src/renderer/shell/error-dedup';

/**
 * **One vocabulary for the failures** ✓
 *
 * → The pop-up shows a code ✓ and a line ✓ — the line comes from **one**
 *   table ✓ ("a second source of wording" is an anti-goal of the design
 *   record ✓) → and the table has to cover the code list **exactly** ✓ (a
 *   code without a line is a blank pop-up ✓ · a line without a code is a
 *   line nobody can reach ✓).
 * → The table says **what happened** ✓ and never **what to do** ✓ (the error
 *   model has no next step ✓) → so a line that recommends an action would be
 *   a diagnosis the software is not allowed to make ✓.
 */

/** A CJK character — the Chinese half of a line has to be Chinese. */
const CJK = /[一-鿿]/;

/**
 * A local storage for the tests.
 *
 * → The test environment has **none** ✓ (Node's own web storage is off
 *   without its flag ✓ → `window.localStorage` is `undefined` ✓) → so the
 *   tests put one there ✓ — the module under test reads `window.localStorage`
 *   and nothing else ✓ → a fake in its place is the same thing ✓.
 * → The fake is **the same object for the whole file** ✓ → so "the list
 *   survives a reload" can be said for real ✓ (a reload reads the same
 *   storage ✓).
 */
function makeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    get length(): number {
      return data.size;
    },
    clear(): void {
      data.clear();
    },
    getItem(key: string): string | null {
      return data.get(key) ?? null;
    },
    key(index: number): string | null {
      return [...data.keys()][index] ?? null;
    },
    removeItem(key: string): void {
      data.delete(key);
    },
    setItem(key: string, value: string): void {
      data.set(key, String(value));
    },
  };
}

const STORAGE = makeStorage();

for (const target of [globalThis, globalThis.window]) {
  try {
    Object.defineProperty(target, 'localStorage', {
      value: STORAGE,
      configurable: true,
      writable: true,
    });
  } catch {
    // An environment that refuses the definition has no storage to test with.
  }
}

describe('the wording table', () => {
  it('covers the code list exactly (nothing missing, nothing extra)', () => {
    const missing = ERROR_CODES.filter((code) => !(code in ERROR_TEXT));
    const extra = Object.keys(ERROR_TEXT).filter(
      (code) => !(ERROR_CODES as readonly string[]).includes(code),
    );
    expect(missing).toEqual([]);
    expect(extra).toEqual([]);
  });

  it('has a line in both languages for every code', () => {
    for (const code of ERROR_CODES) {
      const entry = ERROR_TEXT[code];
      expect(entry.en.trim().length).toBeGreaterThan(0);
      expect(entry['zh-Hans'].trim().length).toBeGreaterThan(0);
      expect(CJK.test(entry['zh-Hans'])).toBe(true);
    }
  });

  it('gives the line of a code', () => {
    expect(errorText('PORT_BUSY')).toBe(ERROR_TEXT.PORT_BUSY);
  });

  it('a code that is not in the table gets a generic line, not nothing', () => {
    const foreign = errorText('NOT_A_CODE' as ErrorCode);
    expect(foreign).toBeDefined();
    expect(foreign.en.length).toBeGreaterThan(0);
    expect(foreign['zh-Hans'].length).toBeGreaterThan(0);
  });
});

describe('the envelope of a failure', () => {
  it('keeps the code, the message, the detail, the scope and the moment of an AppError', () => {
    const failure = makeError('PORT_BUSY', 'the serial port COM3 is busy', {
      detail: { source: 'serial', rawCode: 32, target: 'COM3' },
      scope: { boardId: 'atk-01' },
      at: 1_700_000_000_000,
    });

    const envelope = envelopeOf(failure);
    expect(envelope.code).toBe('PORT_BUSY');
    expect(envelope.message).toBe('the serial port COM3 is busy');
    expect(envelope.detail).toEqual({ source: 'serial', rawCode: 32, target: 'COM3' });
    expect(envelope.scope).toEqual({ boardId: 'atk-01' });
    expect(envelope.at).toBe(1_700_000_000_000);
    // → The code decides whether a retry can help ✓ (the table in
    //   `src/shared/errors.ts` ✓) → the flag travels with the envelope ✓.
    expect(envelope.retryable).toBe(true);
  });

  it('keeps the code of a payload that arrives as plain data (the notification channel)', () => {
    // → The main process pushes the envelope over the notification channel
    //   ✓ → it crosses the bridge as **plain data** ✓ → the code is there ✓
    //   and it has to survive ✓.
    const payload: AppErrorPayload = {
      code: 'SSH_AUTH_REJECTED',
      message: 'the host refused the credential',
      retryable: false,
      detail: { source: 'ssh', rawCode: 'client-authentication' },
      scope: { profileId: 'board-1' },
      at: 1_700_000_000_000,
    };

    const envelope = envelopeOf(payload);
    expect(envelope.code).toBe('SSH_AUTH_REJECTED');
    expect(envelope.message).toBe('the host refused the credential');
    expect(envelope.retryable).toBe(false);
    expect(envelope.detail).toEqual({ source: 'ssh', rawCode: 'client-authentication' });
    expect(envelope.scope).toEqual({ profileId: 'board-1' });
    expect(envelope.at).toBe(1_700_000_000_000);
  });

  it('turns a plain Error into INTERNAL', () => {
    const envelope = envelopeOf(new Error('boom'));
    expect(envelope.code).toBe('INTERNAL');
    expect(envelope.retryable).toBe(false);
    expect(envelope.message.length).toBeGreaterThan(0);
  });

  it('never throws — a broken rejection still has to reach the pop-up', () => {
    const causes: unknown[] = [
      'a string',
      undefined,
      null,
      42,
      {},
      { message: 'no code here' },
      // → A code that is not in the table is not a code ✓ → the envelope
      //   falls back to INTERNAL ✓ and the text of the rejection stays ✓.
      { code: 'NOT_A_CODE', message: 'a code from another build' },
      // → An object without a prototype has no `toString` ✓ → `String()`
      //   throws on it ✓ → the envelope must still be built ✓.
      Object.create(null) as unknown,
      {
        toString(): string {
          throw new Error('no');
        },
      },
    ];

    for (const cause of causes) {
      const envelope = envelopeOf(cause);
      expect(envelope.code).toBe('INTERNAL');
      expect(typeof envelope.message).toBe('string');
      expect(envelope.message.length).toBeGreaterThan(0);
      expect(envelope.at).toBeGreaterThan(0);
    }
  });
});

describe('the suppression list', () => {
  beforeEach(() => {
    STORAGE.clear();
  });

  it('survives a reload (it sits in the local storage, next to the theme)', () => {
    suppressCode('PORT_BUSY');
    expect(window.localStorage.getItem(SUPPRESSED_STORAGE_KEY)).not.toBeNull();
    // → A reload reads the same storage ✓ → the code is still muted ✓.
    expect(readSuppressed()).toEqual(['PORT_BUSY']);
    expect(isSuppressed('PORT_BUSY')).toBe(true);
  });

  it('drops a value that is not a code of the table', () => {
    window.localStorage.setItem(
      SUPPRESSED_STORAGE_KEY,
      JSON.stringify(['PORT_BUSY', 'NOT_A_CODE', 7]),
    );
    expect(readSuppressed()).toEqual(['PORT_BUSY']);
  });

  it('a broken storage yields an empty list, never a throw', () => {
    window.localStorage.setItem(SUPPRESSED_STORAGE_KEY, '{not json');
    expect(readSuppressed()).toEqual([]);
    window.localStorage.setItem(SUPPRESSED_STORAGE_KEY, '{"not":"an array"}');
    expect(readSuppressed()).toEqual([]);
  });

  it('a code can be muted and unmuted', () => {
    suppressCode('CONN_TIMEOUT');
    expect(isSuppressed('CONN_TIMEOUT')).toBe(true);
    unsuppressCode('CONN_TIMEOUT');
    expect(isSuppressed('CONN_TIMEOUT')).toBe(false);
    expect(readSuppressed()).toEqual([]);
  });
});

describe('the "only once" memory', () => {
  it('the same code on the same board is shown once', () => {
    const dedup = new ErrorDedup();
    const payload = { code: 'PORT_BUSY' as ErrorCode, scope: { boardId: 'b1' } };

    expect(dedup.alreadyShown(payload)).toBe(false);
    dedup.markShown(payload);
    expect(dedup.alreadyShown(payload)).toBe(true);
  });

  it('the same code on another board is another problem', () => {
    const dedup = new ErrorDedup();
    dedup.markShown({ code: 'PORT_BUSY', scope: { boardId: 'b1' } });
    expect(dedup.alreadyShown({ code: 'PORT_BUSY', scope: { boardId: 'b2' } })).toBe(false);
  });

  it('another code is another problem', () => {
    const dedup = new ErrorDedup();
    dedup.markShown({ code: 'PORT_BUSY', scope: { boardId: 'b1' } });
    expect(dedup.alreadyShown({ code: 'CONN_TIMEOUT', scope: { boardId: 'b1' } })).toBe(false);
  });

  it('the run id does not split the merge (that is the whole point of the merge key)', () => {
    const dedup = new ErrorDedup();
    dedup.markShown({ code: 'PORT_BUSY', scope: { boardId: 'b1', runId: 'run-1' } });
    expect(dedup.alreadyShown({ code: 'PORT_BUSY', scope: { boardId: 'b1', runId: 'run-2' } })).toBe(
      true,
    );
  });

  it('a success of that kind lets it show again', () => {
    const dedup = new ErrorDedup();
    const payload = { code: 'PORT_BUSY' as ErrorCode, scope: { boardId: 'b1' } };
    dedup.markShown(payload);
    dedup.clearFor('PORT_BUSY', 'b1');
    expect(dedup.alreadyShown(payload)).toBe(false);
  });

  it('a success without a board clears the code everywhere', () => {
    const dedup = new ErrorDedup();
    dedup.markShown({ code: 'PORT_BUSY', scope: { boardId: 'b1' } });
    dedup.markShown({ code: 'PORT_BUSY', scope: { boardId: 'b2' } });
    dedup.clearFor('PORT_BUSY');
    expect(dedup.alreadyShown({ code: 'PORT_BUSY', scope: { boardId: 'b1' } })).toBe(false);
    expect(dedup.alreadyShown({ code: 'PORT_BUSY', scope: { boardId: 'b2' } })).toBe(false);
  });

  it('the memory lasts the session unless a caller asks for a window', () => {
    let now = 1_000;
    const dedup = new ErrorDedup({ now: () => now, windowMs: 100 });
    const payload = { code: 'PORT_BUSY' as ErrorCode, scope: { boardId: 'b1' } };

    dedup.markShown(payload);
    now += 50;
    expect(dedup.alreadyShown(payload)).toBe(true);
    now += 100;
    expect(dedup.alreadyShown(payload)).toBe(false);
  });
});

/**
 * **The code of a failure that arrives as a thrown error.**
 *
 * → **Measured** on the Electron of this repository (34.5.8 ✓): the context
 *   bridge **rebuilds** a thrown error on the far side ✓ → only `message` and
 *   `stack` survive ✓ → the `code` ✓ the `detail` ✓ the `scope` ✓ and even
 *   the `name` are **gone** ✓.
 * → The error code is **the handle the agent gets** ✓ → without a way to
 *   carry it across, **every** failure of an invoke would reach the pop-up
 *   as `INTERNAL` ✗ → so the preload keeps the payload ✓ and the renderer
 *   finds it by the message ✓ (the one thing the bridge does carry ✓).
 */
describe('the envelope of a failure that came over the bridge', () => {
  afterEach(() => {
    delete (globalThis as { cockpit?: unknown }).cockpit;
  });

  it('the code is found through the payload the preload kept', () => {
    const kept: AppErrorPayload = {
      code: 'PORT_BUSY',
      message: 'the serial port COM3 is busy',
      retryable: true,
      detail: { source: 'serial', rawCode: 32 },
      scope: { profileId: 'board-serial' },
      at: 1_700_000_000_000,
    };
    (globalThis as { cockpit?: unknown }).cockpit = {
      failureFor: (message: string) => (message === kept.message ? kept : undefined),
    };

    // → **What the renderer really receives** ✓ (a plain Error ✓ with the
    //   message ✓ and nothing else ✓).
    const rebuilt = new Error('the serial port COM3 is busy');
    expect((rebuilt as { code?: unknown }).code).toBeUndefined();

    const envelope = envelopeOf(rebuilt);
    expect(envelope.code).toBe('PORT_BUSY');
    expect(envelope.detail).toEqual({ source: 'serial', rawCode: 32 });
    expect(envelope.scope).toEqual({ profileId: 'board-serial' });
    expect(envelope.at).toBe(1_700_000_000_000);
  });

  it('a failure of the renderer itself has no payload — it stays INTERNAL', () => {
    (globalThis as { cockpit?: unknown }).cockpit = { failureFor: () => undefined };
    const envelope = envelopeOf(new Error('the clipboard is not available'));
    expect(envelope.code).toBe('INTERNAL');
    expect(envelope.message).toContain('the clipboard is not available');
  });

  it('a bridge without the lookup (an older preload) does not break the envelope', () => {
    (globalThis as { cockpit?: unknown }).cockpit = {};
    const envelope = envelopeOf(new Error('the serial port COM3 is busy'));
    expect(envelope.code).toBe('INTERNAL');
  });
});
