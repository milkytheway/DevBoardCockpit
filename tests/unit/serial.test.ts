import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { serialCapabilities, SerialConnection, type SerialPortFactory } from '../../src/main/hal/serial';
import { classifySerialOpenError } from '../../src/main/hal/serial-errors';
import { describeNotice } from '../../src/main/terminal/notices';
import type { TerminalNotice } from '../../src/shared/ipc-contract';

const profile = {
  id: 's', label: 's', transport: 'serial' as const,
  options: { port: 'COM3', baudrate: 1500000 },
};
const log = { write: vi.fn(), close: vi.fn(), filePath: 'x' };

/**
 * **The redraw the line editor of the real board adds to an echoed line that
 * is wider than its terminal** (measured on 2026-12-06 ✓ — the verbatim bytes
 * between the two markers, `fixtures/hal/serial-echo-redraw.bin` ✓).
 *
 * → The wizard's model command met it in 40 of 40 runs of the product's own
 *   sequence ✓ → the reply began with the redraw ✗ → the wizard took it for
 *   the model of the board ✗ (finding N4 ✓).
 */
const REDRAW = readFileSync(join(resolve(process.cwd()), 'fixtures', 'hal', 'serial-echo-redraw.bin'), 'latin1');
/** The part of it that belongs to the echoed line: the redraw, up to (not including) the newline that ends it — the fake adds that newline itself, and the rest of the sample is the model */
const ECHO_TAIL = REDRAW.slice(0, REDRAW.indexOf('\r\n'));

/**
 * A fake serial port: it **echoes every line it receives**, the way a real
 * board does, and then simulates the execution.
 *
 * This is the most important change of the test scaffolding in this round:
 * the earlier fake serial port was "an answer written to the contract" and it
 * hid the bugs in the shape of the marker protocol. It is now modelled by the
 * real behaviour:
 *   it receives `uptime; echo __DBC..__`
 *   → it echoes that line (the marker appears the first time)
 *   → it writes the result of the command
 *   → it executes the echo (the marker appears the second time)
 *
 * `echoTail` is what the line editor of the board puts between the echoed
 * line and its newline when it redraws the line (measured ✓ — a real board
 * does it for a line wider than its terminal ✓).
 */
const fakeBoard = (output = 'hi', echoTail = ''): { factory: SerialPortFactory; sent: string[] } => {
  const sent: string[] = [];
  let cb: ((chunk: string) => void) | undefined;
  const factory: SerialPortFactory = async () => ({
    write(data: string) {
      sent.push(data);
      const line = data.replace(/\r\n$/, '');
      const m = /;\s*echo\s+(__DBC\d+_\d+__)\s*$/.exec(line);
      // The echo (the marker appears the first time)
      cb?.(`${line}${echoTail}\r\n`);
      if (!m) return;
      // The output of the command
      cb?.(`${output}\r\n`);
      // The output of the echo (the marker appears the second time)
      cb?.(`${m[1]}\r\n`);
    },
    onData(handler) { cb = handler; },
    onError() { /* no-op */ },
    async close() { /* no-op */ },
  });
  return { factory, sent };
};

describe('serialCapabilities', () => {
  it('the serial port is a console: can it transfer files? No; can it give an exit code? No (facts S5/S7)', () => {
    expect(serialCapabilities()).toEqual({ exec: true, pty: true, files: false, exitCode: false });
  });
});

describe('SerialConnection.exec', () => {
  it('it claims the output between the markers and returns the exit code 0 (a serial port has no exit code, text means 0)', async () => {
    const { factory } = fakeBoard(' 12:00:00 up 3 days');
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    const res = await conn.exec('uptime');
    // The output is the result of the command, **not the command text itself**
    expect(res.stdout.trim()).toBe('12:00:00 up 3 days');
    expect(res.exitCode).toBe(0);
  });

  it('the command that is sent and the marker are on the same line (the board echoes once and the echo answers once = the marker appears twice)', async () => {
    const { factory, sent } = fakeBoard();
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    await conn.exec('uptime');
    expect(sent).toHaveLength(1);
    expect(sent[0].trimEnd()).toMatch(/^uptime; echo __DBC\d+_\d+__$/);
  });

  it('the output holds no marker (RF-1)', async () => {
    const { factory } = fakeBoard('hello');
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    const res = await conn.exec('uptime');
    expect(res.stdout).not.toContain('__DBC');
  });

  it('an echoed line the board redraws — the reply does not begin with the redraw (measured 2026-12-06, fact S9)', async () => {
    const { factory } = fakeBoard('ATK-DLRK3588 Board\0', ECHO_TAIL);
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    const res = await conn.exec('cat /proc/device-tree/model', { timeoutMs: 5000 });
    expect(res.timedOut).toBe(false);
    expect(res.stdout, 'the model of the board, not the redraw of the echo line').toBe('ATK-DLRK3588 Board\0');
  });

  it('an output beyond 64 KB is still claimed back — the old "absolute index plus clipping" would fail there for good', async () => {
    // This case corresponds to the measurement on a real board:
    // The marker used to be claimed by the **absolute index** of the transcript, and the transcript is clipped,
    // so after a large output **the exec channel of that connection died for good**
    // (every command hung for 30 seconds and returned an empty output).
    //
    // The way it works now is "every exec has its own buffer", there is no index at all.
    const big = 'x'.repeat(100 * 1024);
    const { factory } = fakeBoard(big);
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    const res = await conn.exec('cat bigfile', { timeoutMs: 5000 });
    expect(res.timedOut).toBe(false);
    expect(res.stdout.length).toBe(big.length);
  });

  it('while an interactive session is open, exec is refused — one line cannot carry two round trips at a time (fact S1)', async () => {
    // The lock used to stop only exec against exec: while a session was open,
    // every exec **appended the command after the input the operator had not finished**
    // (the shell on the board received `ls -l /tmpuptime; echo marker`).
    const { factory } = fakeBoard('hi');
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();

    const session = await conn.openSession();
    await expect(conn.exec('uptime')).rejects.toMatchObject({ code: 'CONN_BUSY' });

    // Once the session is closed the line is free again
    session.close();
    await expect(conn.exec('uptime')).resolves.toMatchObject({ exitCode: 0 });
  });

  it('when the port is busy it reports PORT_BUSY and names the port (RF-5)', async () => {
    const factory: SerialPortFactory = async () => {
      throw Object.assign(new Error('Resource busy'), { code: 'EBUSY' });
    };
    const conn = new SerialConnection(profile, log as never, factory);
    await expect(conn.open()).rejects.toThrow(/COM3/);
    await expect(conn.open()).rejects.toMatchObject({ code: 'PORT_BUSY' });
  });

  it('the failure knows **which board** it is about (the merge key of the pop-up)', async () => {
    // → **The merge key is the code plus the board** ✓ (the design record
    //   §7.2 ✓) → without the scope every failure of a code would merge with
    //   every other failure of that code ✓ → the second board's failure would
    //   never pop up ✗.
    const factory: SerialPortFactory = async () => {
      throw Object.assign(new Error('Resource busy'), { code: 'EBUSY' });
    };
    const conn = new SerialConnection(profile, log as never, factory);
    const error = await conn.open().catch((e: unknown) => e);
    expect(error).toMatchObject({
      code: 'PORT_BUSY',
      // → The profile of this test names no `device_key` ✓ → the board is
      //   the profile itself ✓ (`deviceKeyOf` ✓).
      scope: { profileId: 's', boardId: 's' },
    });
  });

  it('two concurrent exec calls on one connection are refused (the round trips are mutually exclusive, contract §1.2.1)', async () => {
    // The fake board does not answer → the first exec waits until the timeout and holds the line
    const factory: SerialPortFactory = async () => ({
      write() { /* nothing comes back */ },
      onData() { /* no-op */ },
      onError() { /* no-op */ },
      async close() { /* no-op */ },
    });
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();

    const first = conn.exec('uptime', { timeoutMs: 200 });
    // The second command may not come in — the answers of two markers would interleave in the same transcript
    // and claim the output of each other
    await expect(conn.exec('uname', { timeoutMs: 200 })).rejects.toMatchObject({
      // "refused" and "really timed out" are different codes: the interface has to tell them apart
      code: 'CONN_BUSY',
    });
    await first;
  });

  it('a Chinese character written out is UTF-8 bytes and is not truncated (RF-2)', async () => {
    const { factory, sent } = fakeBoard();
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    await conn.exec('echo 中文');
    // What is written out is the UTF-8 bytes of the command line plus the marker
    const bytes = Buffer.from(sent[0], 'utf8');
    expect(bytes.toString('utf8')).toContain('中文');
    // and not half a truncated character (U+FFFD)
    expect(bytes.toString('utf8')).not.toContain('\uFFFD');
  });

  it('**the terminal says so when the port does not answer** ✓ (an empty terminal with no explanation is the "I cannot type" report ✓)', async () => {
    // A port that stays silent: it is not the console of the board ✓
    const factory: SerialPortFactory = async () => ({
      write() { /* nothing comes back */ },
      onData() { /* no-op */ },
      onError() { /* no-op */ },
      async close() { /* no-op */ },
    });
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    await conn.openSession();
    const notices = conn.drainNotices?.() ?? [];
    // → **By code, with the port and the wait** ✓ — the sentence is not made
    //   here (the log gets the English one through `describeNotice`, the
    //   interface writes its own).
    expect(notices).toEqual([{ code: 'SILENT_PORT', params: { port: 'COM3', waitedMs: '600' } }]);
    // The reason is named in the technical sentence: the console may be on another port ✓
    expect(describeNotice(notices[0] as TerminalNotice)).toMatch(/another serial port/);
    // The notices are drained once ✓ (they are not repeated forever ✓)
    expect(conn.drainNotices?.() ?? []).toHaveLength(0);
  });

  it('**a port that answers says nothing** ✓ (the board is there ✓ → no noise ✓)', async () => {
    const { factory } = fakeBoard();
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    await conn.openSession();
    expect(conn.drainNotices?.() ?? []).toHaveLength(0);
  });

  it('on a timeout it returns 124 and timedOut is true (fact S5)', async () => {
    // The fake board does not answer → only the timeout can help
    const factory: SerialPortFactory = async () => ({
      write() { /* nothing comes back */ },
      onData() { /* no-op */ },
      onError() { /* no-op */ },
      async close() { /* no-op */ },
    });
    const conn = new SerialConnection(profile, log as never, factory);
    await conn.open();
    const res = await conn.exec('uptime', { timeoutMs: 150 });
    expect(res.exitCode).toBe(124);
    expect(res.timedOut).toBe(true);
  });
});

/**
 * The classification of a serial open failure.
 *
 * → The binding layer hands over a **code** ✓ — a number on Windows ✓, an
 *   errno on POSIX ✓ → the classifier **transcribes** it ✓ → it never
 *   **guesses from a sentence** ✓.
 */
describe('classifySerialOpenError', () => {
  it('an errno on the error object: ENOENT → the port does not exist', () => {
    const err = Object.assign(
      new Error('Error: No such file or directory, cannot open /dev/ttyS0'),
      { code: 'ENOENT' },
    );
    expect(classifySerialOpenError(err)).toMatchObject({
      failure: 'port-not-found',
      code: 'SERIAL_PORT_NOT_FOUND',
      rawCode: 'ENOENT',
    });
  });

  it('the Windows name "Invalid handle" carries the code **6** (ERROR_INVALID_HANDLE — **not** 21, which is ERROR_NOT_READY)', () => {
    // → The number behind the name is the **constant of Windows** ✓ → 6 is
    //   `ERROR_INVALID_HANDLE` ✓ → 21 is `ERROR_NOT_READY` ✓ ("the device is
    //   not ready" ✓) → recording 21 would be a code the tool never
    //   reported ✗.
    const err = new Error('Error opening serial port COM3: Invalid handle');
    expect(classifySerialOpenError(err)).toMatchObject({
      failure: 'unclassified',
      code: 'UNCLASSIFIED',
      rawCode: 6,
    });
  });

  it('an errno on the error object: EBUSY → the port is held by another program', () => {
    const err = Object.assign(
      new Error('Error: Device or resource busy, cannot open /dev/ttyS0'),
      { code: 'EBUSY' },
    );
    expect(classifySerialOpenError(err)).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
      rawCode: 'EBUSY',
    });
  });

  it('an errno on the error object: EACCES → the port is busy (the permission was refused)', () => {
    const err = Object.assign(
      new Error('Error: Permission denied, cannot open /dev/ttyS0'),
      { code: 'EACCES' },
    );
    expect(classifySerialOpenError(err)).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
      rawCode: 'EACCES',
    });
  });

  it('Win32 2 (the file was not found) → the port does not exist', () => {
    // The message of the binding layer on Windows is built by the tool's own
    // switch over GetLastError(): "Opening COM3: Unknown error code 2".
    expect(classifySerialOpenError(new Error('Opening COM3: Unknown error code 2'))).toMatchObject({
      failure: 'port-not-found',
      code: 'SERIAL_PORT_NOT_FOUND',
      rawCode: 2,
    });
  });

  it('Win32 5 (the access was refused) → the port is busy', () => {
    expect(classifySerialOpenError(new Error('Opening COM3: Unknown error code 5'))).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
      rawCode: 5,
    });
  });

  it('Win32 32 (the sharing violation) → the port is busy — **this is the case the old criterion missed**', () => {
    // ERROR_SHARING_VIOLATION = 32: another program holds the port.
    // The old criterion was /busy|denied/i → "Unknown error code 32" holds
    // neither → **the most common cause of all was reported as a vague
    // "cannot open"** → the user was sent looking in the wrong direction.
    expect(classifySerialOpenError(new Error('Opening COM3: Unknown error code 32'))).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
      rawCode: 32,
    });
  });

  it('a Win32 code this software does not know (21) → unclassified, and the number is kept', () => {
    const classification = classifySerialOpenError(new Error('Opening COM3: Unknown error code 21'));
    expect(classification.failure).toBe('unclassified');
    expect(classification.code).toBe('UNCLASSIFIED');
    // → The number is not thrown away ✓ — it is the fact the tool reported ✓
    //   (it is what an agent needs to look the failure up ✓).
    expect(classification.rawCode).toBe(21);
  });

  it('the Win32 names the tool prints → the port does not exist / the port is busy', () => {
    expect(classifySerialOpenError(new Error('Opening COM3: File not found'))).toMatchObject({
      failure: 'port-not-found',
      code: 'SERIAL_PORT_NOT_FOUND',
    });
    expect(classifySerialOpenError(new Error('Opening COM3: Access denied'))).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
    });
  });

  it('the POSIX texts (strerror) → the port does not exist / the port is busy / the port is busy', () => {
    expect(classifySerialOpenError(new Error('Error: No such file or directory, cannot open /dev/ttyS0'))).toMatchObject({
      failure: 'port-not-found',
      code: 'SERIAL_PORT_NOT_FOUND',
    });
    expect(classifySerialOpenError(new Error('Error: Device or resource busy, cannot open /dev/ttyS0'))).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
    });
    expect(classifySerialOpenError(new Error('Error: Permission denied, cannot open /dev/ttyS0'))).toMatchObject({
      failure: 'busy',
      code: 'PORT_BUSY',
    });
  });

  it('a sentence without a code in it → unclassified (**no guessing from prose**)', () => {
    // "cannot open" is a phrase, not a code. The old criterion matched
    // sentences → this one does not → the tool said something this software
    // does not know → the code says exactly that.
    const classification = classifySerialOpenError(new Error('cannot open the serial port'));
    expect(classification.failure).toBe('unclassified');
    expect(classification.code).toBe('UNCLASSIFIED');
  });

  it('the message of the tool is carried on unchanged (the verbatim text)', () => {
    const message = 'Opening COM3: Unknown error code 32';
    expect(classifySerialOpenError(new Error(message)).raw).toBe(message);
  });
});

/**
 * What the connection hands out when the port does not open.
 */
describe('SerialConnection.open', () => {
  it('a port that does not exist → SERIAL_PORT_NOT_FOUND (the port is named, the raw text is kept)', async () => {
    // The real binding layer on Windows throws a **plain Error with only a
    // message** — no errno, no code property. The message is built by the
    // tool's own switch over GetLastError().
    const factory: SerialPortFactory = async () => {
      throw new Error('Opening COM3: File not found');
    };
    const conn = new SerialConnection(profile, log as never, factory);
    await expect(conn.open()).rejects.toMatchObject({
      code: 'SERIAL_PORT_NOT_FOUND',
      detail: {
        source: 'serial',
        port: 'COM3',
        raw: 'Opening COM3: File not found',
      },
    });
    // The message names the port (RF-5: name the object, not a vague "failed")
    await expect(conn.open()).rejects.toThrow(/COM3/);
  });

  it('a port that another program holds → PORT_BUSY (the Win32 code is kept)', async () => {
    const factory: SerialPortFactory = async () => {
      throw new Error('Opening COM3: Unknown error code 32');
    };
    const conn = new SerialConnection(profile, log as never, factory);
    await expect(conn.open()).rejects.toMatchObject({
      code: 'PORT_BUSY',
      detail: { source: 'serial', port: 'COM3', rawCode: 32 },
    });
    await expect(conn.open()).rejects.toThrow(/COM3/);
  });

  it('a failure this software does not classify → UNCLASSIFIED (the raw message is kept)', async () => {
    const factory: SerialPortFactory = async () => {
      throw new Error('cannot open the serial port');
    };
    const conn = new SerialConnection(profile, log as never, factory);
    await expect(conn.open()).rejects.toMatchObject({
      code: 'UNCLASSIFIED',
      detail: {
        source: 'serial',
        port: 'COM3',
        raw: 'cannot open the serial port',
      },
    });
  });
});
