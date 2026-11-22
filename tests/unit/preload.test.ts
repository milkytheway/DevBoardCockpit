import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * The whitelist API of the preload.
 *
 * **What is guarded here is R-03**: an error object degrades across the
 * boundary of the IPC.
 *
 * The `ipcRenderer.invoke` of Electron wraps an error thrown in the main
 * process into `Error invoking remote method 'x': <the original error>`. If
 * the original error is a plain object, `String(error)` is
 * `[object Object]` — the operator sees `[object Object]` and "the serial
 * port COM3 is busy" never reaches their eyes.
 *
 * Therefore the main process **does not throw**, it returns
 * `{ok:false, error:{code,message,…}}`, and the preload restores it into
 * **an exception that carries the error code** and throws that.
 */
const mocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  send: vi.fn(),
  exposed: {} as Record<string, unknown>,
}));

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (_key: string, api: unknown) => {
      mocks.exposed = api as Record<string, unknown>;
    },
  },
  ipcRenderer: {
    invoke: mocks.invoke,
    send: mocks.send,
    on: vi.fn(),
    off: vi.fn(),
  },
  // Since Electron 32 `File.path` was removed, the supported way to get it is this
  webUtils: {
    getPathForFile: (file: File) => `C:\\Users\\me\\${file.name}`,
  },
}));

import { api } from '../../src/preload/index';
import { AppError } from '../../src/shared/errors';

describe('the error handling of the preload', () => {
  beforeEach(() => {
    mocks.invoke.mockReset();
    mocks.send.mockReset();
  });

  it('when the main process reports a failure, the message reaches the renderer unchanged', async () => {
    mocks.invoke.mockResolvedValue({
      ok: false,
      error: { code: 'PORT_BUSY', message: 'the serial port COM3 is busy', retryable: false, at: 1 },
    });

    await expect(api.terminalOpen('board-serial')).rejects.toThrow('the serial port COM3 is busy');
  });

  it('what is thrown is an instance of Error — it does not degrade to [object Object] across the IPC', async () => {
    mocks.invoke.mockResolvedValue({
      ok: false,
      error: { code: 'PORT_BUSY', message: 'the serial port COM3 is busy', retryable: false, at: 1 },
    });

    const err = await api.terminalOpen('board-serial').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(String(err)).toContain('the serial port COM3 is busy');
    expect(String(err)).not.toContain('[object Object]');
  });

  /**
   * **The code cannot travel on the exception.**
   *
   * → **Measured** on the Electron of this repository (34.5.8 ✓): the
   *   context bridge **rebuilds** a thrown error on the far side ✓ → only
   *   `message` and `stack` survive ✓ → the `code` ✓ the `detail` ✓ the
   *   `scope` ✓ and even the `name` are **gone** ✓.
   * → The error code is the handle the agent gets ✓ → so the payload is
   *   **kept by the preload** ✓ and the renderer reads it back by the
   *   message of the rejection ✓ (the one thing the bridge does carry ✓).
   *
   * → **The old test asserted that the thrown error carries the code** ✓ →
   *   that was true **in the mocked environment** ✓ and **false in the
   *   real application** ✓ → it was a guard that guarded nothing ✓.
   */
  it('the payload of the failure is kept — the thrown error cannot carry it across the bridge', async () => {
    mocks.invoke.mockResolvedValue({
      ok: false,
      error: {
        code: 'PORT_BUSY',
        message: 'the serial port COM3 is busy',
        retryable: false,
        at: 1,
        detail: { source: 'serial', port: 'COM3', rawCode: 32 },
        scope: { profileId: 'board-serial' },
      },
    });

    const err = await api.terminalOpen('board-serial').catch((e: unknown) => e);
    // → What the bridge really delivers ✓ (the message ✓ — nothing else ✓)
    expect(String(err)).toContain('the serial port COM3 is busy');

    // → And the payload is there ✓ — with the code ✓ the detail ✓ and the
    //   scope ✓ — so the pop-up can show the code ✓.
    const kept = api.failureFor('the serial port COM3 is busy');
    expect(kept?.code).toBe('PORT_BUSY');
    expect(kept?.detail?.['rawCode']).toBe(32);
    expect(kept?.scope?.profileId).toBe('board-serial');
  });

  it('a failure of another message is not confused with it', async () => {
    mocks.invoke.mockResolvedValue({
      ok: false,
      error: { code: 'PORT_BUSY', message: 'the serial port COM3 is busy', retryable: false, at: 1 },
    });
    await api.terminalOpen('board-serial').catch(() => undefined);

    expect(api.failureFor('something else entirely')).toBeUndefined();
  });

  it('on success the value is handed over as it is', async () => {
    mocks.invoke.mockResolvedValue({ ok: true, value: { sessionId: 's1' } });
    await expect(api.terminalOpen('p')).resolves.toEqual({ sessionId: 's1' });
  });

  it('a failed file transfer carries the error code and the message as well', async () => {
    mocks.invoke.mockResolvedValue({
      ok: false,
      error: { code: 'FILE_TRANSFER_FAILED', message: 'the download failed: /root/a.txt', retryable: true },
    });

    const err = await api.filesPull('c', '/root/a.txt', '').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AppError);
    expect((err as AppError).code).toBe('FILE_TRANSFER_FAILED');
    expect((err as AppError).retryable).toBe(true);
  });

  it('getPathForFile gives the absolute path of the host', () => {
    // This project is compiled on the node side, where `File` resolves to the buffer.File of Node,
    // while the signature of the preload uses the DOM File — so one is built here according to the signature.
    type HostFile = Parameters<typeof api.getPathForFile>[0];
    const file = { name: 'build.log' } as unknown as HostFile;
    expect(api.getPathForFile(file)).toBe('C:\\Users\\me\\build.log');
  });

  it('the whitelist is hung on window.cockpit', () => {
    expect(Object.keys(mocks.exposed)).toContain('terminalOpen');
    expect(Object.keys(mocks.exposed)).toContain('getPathForFile');
  });
});
