import { describe, it, expect } from 'vitest';
import { firstTruthOf, kindForError } from '../../src/main/wizard/run';
import { AppError } from '../../src/shared/errors';
import type { Connection, ExecResult } from '../../src/main/hal/connection';

/**
 * The **classification of the failures of the "first truth"** — added on
 * 2026-11-20.
 *
 * Why this had to be added (**it was hammered out by a real event**):
 *
 * → Measured on 2026-11-20: the wizard ran against **COM99** (**a port that
 *   does not exist**)
 *   → the host reported that the serial port could not be opened
 * → The criterion of the time **only recognised the message text** (the
 *   regular expression held "open") and the wording of the failure did not
 *   match → **it was classified as "the board did not speak"** → **the fault
 *   was reported wrongly**, and **the two need completely different fixes**
 *   (change the baud rate vs. change the port).
 *
 * → Therefore **the criterion has to recognise the error code** and **not
 *   only the text** (**one character of the wording is enough to get it
 *   wrong**).
 *
 * ── What came afterwards (0.2.0) ──
 *
 * → The text was **not** only "not the main criterion" — it was **a
 *   fallback** ✓ (`/cannot open|not open|is busy|ENOENT|EBUSY|Access|denied/i` ✓)
 *   → and **a fallback is a guess** ✓ → the design record §11 forbids it ✓
 *   ("no guessing a reason from the prose" ✓).
 * → So now: **the code decides, the text decides nothing ✓** — not even as
 *   a fallback ✓.
 */
function failingConnection(err: unknown): Connection {
  return {
    id: 'fake',
    transport: 'serial',
    async exec(): Promise<ExecResult> {
      throw err;
    },
  } as unknown as Connection;
}

describe('the first truth · **the classification of the failures** (**the error codes are recognised**)', () => {
  it('**`CONN_OPEN_FAILED` → the serial port cannot be opened** (**not "the board did not speak"**)', async () => {
    const err = new AppError('CONN_OPEN_FAILED', 'cannot open serial port COM99');
    const truth = await firstTruthOf(failingConnection(err));
    expect(truth.kind, '**"cannot open" differs from "open" by one character** → only the error code tells them apart').toBe(
      'port-unopenable',
    );
  });

  it('**`PORT_BUSY` → the serial port cannot be opened** (**being busy is the same fault**)', async () => {
    const err = new AppError('PORT_BUSY', 'serial port COM3 is busy');
    const truth = await firstTruthOf(failingConnection(err));
    expect(truth.kind).toBe('port-unopenable');
  });

  it('**`SERIAL_PORT_NOT_FOUND` → the serial port cannot be opened** (**the port does not exist**)', async () => {
    const err = new AppError('SERIAL_PORT_NOT_FOUND', 'the serial port COM99 does not exist');
    const truth = await firstTruthOf(failingConnection(err));
    expect(truth.kind).toBe('port-unopenable');
  });

  it('**the text decides nothing** ✓ (**a message that says "cannot open" but that carries another code is not a port fault** ✓)', async () => {
    // → **The guard against the regression** ✓ → the old criterion had a
    //   textual **fallback** ✓ → this failure was reported as "the port
    //   cannot be opened" ✗ → the person was sent to the wrong place ✗
    //   (change the baud rate vs. change the port ✓ — the fixes are
    //   completely different ✓).
    const err = new AppError('CONN_TIMEOUT', 'cannot open the board: it timed out');
    const truth = await firstTruthOf(failingConnection(err));
    expect(truth.kind).toBe('no-reply');
  });

  it('**an error without a code is not a port fault** ✓ (**the code space is closed** ✓)', async () => {
    // → **There is no code** ✓ → there is no fact that names the port ✓ →
    //   the fault stays "the board said nothing" ✓.
    const truth = await firstTruthOf(failingConnection(new Error('cannot open serial port COM99')));
    expect(truth.kind).toBe('no-reply');
  });

  it('**only the error code recognises it** (**there is no keyword in the message** — **a fallback on the text cannot save it**)', async () => {
    // → **The message is in English** → **not a single regular expression of the textual fallback matches**
    // → **Only the error code** → **can tell "it cannot be opened" apart**
    const err = new AppError('CONN_OPEN_FAILED', 'cannot open port');
    const truth = await firstTruthOf(failingConnection(err));
    expect(
      truth.kind,
      '**only the error code tells them apart** — **one character of the wording is enough to get it wrong** (measured on 2026-11-20)',
    ).toBe('port-unopenable');
  });

  it('**a timeout → the board did not speak** (**not "it cannot be opened"**)', async () => {
    const truth = await firstTruthOf(
      failingConnection(new AppError('CONN_TIMEOUT', 'serial port COM3 timed out on one round trip')),
    );
    expect(truth.kind).toBe('no-reply');
  });

  it('**another error → the board did not speak** (**it does not misclassify**)', async () => {
    const truth = await firstTruthOf(failingConnection(new Error('the board has two cables plugged in')));
    expect(truth.kind).toBe('no-reply');
  });
});

/**
 * **The criterion itself** ✓ — a pure function ✓ → it is tested here and
 * not only through the connection ✓ (every code of the table ✓).
 */
describe('the criterion of the failure · **the code decides** ✓', () => {
  it('the three codes that name the port → `port-unopenable` ✓', () => {
    expect(kindForError(new AppError('SERIAL_PORT_NOT_FOUND', 'x'))).toBe('port-unopenable');
    expect(kindForError(new AppError('PORT_BUSY', 'x'))).toBe('port-unopenable');
    expect(kindForError(new AppError('CONN_OPEN_FAILED', 'x'))).toBe('port-unopenable');
  });

  it('`CONN_TIMEOUT` → `no-reply` ✓ (**it is connected, it just did not reply** ✓)', () => {
    expect(kindForError(new AppError('CONN_TIMEOUT', 'x'))).toBe('no-reply');
  });

  it('**every other code → `no-reply` ✓** (**there is no fact that names the port** ✓)', () => {
    expect(kindForError(new AppError('CONN_CLOSED', 'x'))).toBe('no-reply');
    expect(kindForError(new AppError('ADB_TOOL_MISSING', 'x'))).toBe('no-reply');
    expect(kindForError(new AppError('UNCLASSIFIED', 'x'))).toBe('no-reply');
    expect(kindForError(new Error('cannot open serial port COM99'))).toBe('no-reply');
    expect(kindForError(undefined)).toBe('no-reply');
  });

  it('**a code of another vocabulary stays out of ours** ✓ (**the code space is closed** ✓)', () => {
    // → An errno of the operating system is not one of our codes ✓ → it
    //   must not be read as one ✓.
    const foreign = Object.assign(new Error('ETIMEDOUT'), { code: 'ETIMEDOUT' });
    expect(kindForError(foreign)).toBe('no-reply');
  });
});
