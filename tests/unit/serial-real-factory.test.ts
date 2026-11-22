import { describe, it, expect, vi } from 'vitest';

const profile = {
  id: 's', label: 's', transport: 'serial' as const,
  options: { port: 'COM3', baudrate: 1500000 },
};
const log = { write: vi.fn(), close: vi.fn(), filePath: 'x' };

/**
 * The behaviour of the real factory.
 *
 * The C1 of the whole review: the serial port was never opened
 * (`autoOpen:false` and never an `open()`), so the first key press of the
 * operator took the main process down. After the fix **no test guarded it**,
 * because every test uses an injected fake factory and the step "the real
 * factory opens the port" was never covered. Deleting `await port.open()`
 * left the whole suite green.
 *
 * This test locks that step in.
 */
describe('the real serial factory', () => {
  it('opening the port: it calls the open() of serialport', async () => {
    const open = vi.fn(async () => undefined);
    const close = vi.fn(async () => undefined);

    // The serialport module is mocked
    vi.doMock('serialport', () => ({
      SerialPort: class {
        isOpen = true;
        constructor(public opts: { path: string; baudRate: number }) {}
        async open() { await open(); }
        async close(cb?: () => void) { await close(); cb?.(); }
        write() {}
        on() {}
      },
    }));

    vi.resetModules();
    const mod = await import('../../src/main/hal/serial');
    const factory = mod.realPortFactory;

    const port = await factory({ path: 'COM3', baudRate: 1500000 });
    expect(port).toBeDefined();
    expect(open).toHaveBeenCalledTimes(1);
    await port.close();
    expect(close).toHaveBeenCalledTimes(1);

    vi.doUnmock('serialport');
    vi.resetModules();
  });

  it('when the open fails the error comes out (it is not swallowed)', async () => {
    vi.doMock('serialport', () => ({
      SerialPort: class {
        isOpen = false;
        constructor(public opts: { path: string; baudRate: number }) {}
        async open() { throw Object.assign(new Error('Resource busy'), { code: 'EBUSY' }); }
        async close(cb?: () => void) { cb?.(); }
        write() {}
        on() {}
      },
    }));

    vi.resetModules();
    const mod = await import('../../src/main/hal/serial');

    await expect(mod.realPortFactory({ path: 'COM3', baudRate: 115200 }))
      .rejects.toMatchObject({ code: 'EBUSY' });

    vi.doUnmock('serialport');
    vi.resetModules();
  });

  it('the failure of the real binding layer arrives as the code of the tool (the Win32 sharing violation)', async () => {
    // The binding layer on Windows throws a **plain Error with only a
    // message** — no errno, no code property
    // (`@serialport/bindings-cpp/dist/win32.js` → `throw new Error(...)`).
    // The message is built by the tool's **own switch over GetLastError()**:
    // "Opening COM3: Unknown error code 32" = `ERROR_SHARING_VIOLATION` =
    // another program holds the port.
    //
    // → **This is the case the old `/busy|denied/i` criterion missed** ✓ →
    //   the user was told "cannot open" ✓ → the port was held by another
    //   program ✓ → the fix is to close that program ✓.
    vi.doMock('serialport', () => ({
      SerialPort: class {
        isOpen = false;
        constructor(public opts: { path: string; baudRate: number }) {}
        async open() { throw new Error('Opening COM3: Unknown error code 32'); }
        async close(cb?: () => void) { cb?.(); }
        write() {}
        on() {}
      },
    }));

    vi.resetModules();
    const mod = await import('../../src/main/hal/serial');

    const conn = new mod.SerialConnection(profile, log as never, mod.realPortFactory);
    await expect(conn.open()).rejects.toMatchObject({
      code: 'PORT_BUSY',
      detail: { source: 'serial', port: 'COM3', rawCode: 32 },
    });

    vi.doUnmock('serialport');
    vi.resetModules();
  });

  it('a port that does not exist arrives as SERIAL_PORT_NOT_FOUND (the name the tool prints)', async () => {
    // "Opening COM3: File not found" = `ERROR_FILE_NOT_FOUND` (2).
    vi.doMock('serialport', () => ({
      SerialPort: class {
        isOpen = false;
        constructor(public opts: { path: string; baudRate: number }) {}
        async open() { throw new Error('Opening COM3: File not found'); }
        async close(cb?: () => void) { cb?.(); }
        write() {}
        on() {}
      },
    }));

    vi.resetModules();
    const mod = await import('../../src/main/hal/serial');

    const conn = new mod.SerialConnection(profile, log as never, mod.realPortFactory);
    await expect(conn.open()).rejects.toMatchObject({
      code: 'SERIAL_PORT_NOT_FOUND',
      detail: { source: 'serial', port: 'COM3', raw: 'Opening COM3: File not found' },
    });

    vi.doUnmock('serialport');
    vi.resetModules();
  });
});
