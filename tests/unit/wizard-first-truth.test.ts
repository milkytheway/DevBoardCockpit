import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { firstTruthOf, kindForError, boardIdOf, boardNameFromModel } from '../../src/main/wizard/run';
import { SerialConnection, type SerialPortFactory } from '../../src/main/hal/serial';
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

/**
 * **The reply is judged on its printable text** ✓ — added 2026-12-06.
 *
 * Why this had to be added (**measured on a real board**):
 *
 * → Measured on 2026-12-05 ✓: one run in five read **escape sequences as the
 *   model** from the serial line ✓ — `\x1b[A` followed by `\x1b[C` × 39 is
 *   what the failure dialog showed ✓ — because the criterion took the raw
 *   `stdout` ✓ → the redraw of the echoed command line was accepted as "the
 *   model" ✗ → the board id became that string ✗ → the profile could not
 *   even be written ✗ (`profiles\targets\board-<ESC>[A…json` ✗).
 * → The cause is in the transport ✓ (measured 2026-12-06 ✓, 40 of 40 ✓ —
 *   device fact S9 ✓): the line editor of the board redraws an echoed line
 *   that is wider than its terminal ✓ → the transport now ends the echoed
 *   line at its newline ✓ (`fixtures/hal/serial-echo-redraw.bin` ✓).
 * → The stripping here is the line behind it ✓: escape sequences and control
 *   characters carry nothing about the board ✓ → they never decide the text ✓.
 *
 * ── The vector ──
 *
 * `fixtures/wizard/model-cursor-escapes.log` is **reconstructed** from what
 * the dialog showed on 2026-12-05 (`\x1b[A` + `\x1b[C` × 39, 120 bytes) — the
 * raw reply of that run was not recorded. It is read as it is by the test.
 */

/** The vector: a reply that consists of escape sequences only */
const CURSOR_ESCAPES = readFileSync(
  join(resolve(process.cwd()), 'fixtures', 'wizard', 'model-cursor-escapes.log'),
  'utf8',
);

/** A connection whose board answers with exactly the given stdout */
function answeringConnection(stdout: string): Connection {
  return {
    id: 'fake',
    transport: 'serial',
    async exec(): Promise<ExecResult> {
      return { exitCode: 0, stdout, stderr: '', durationMs: 2, timedOut: false };
    },
  } as unknown as Connection;
}

describe('the first truth · **the reply is judged on its printable text** ✓ (2026-12-05)', () => {
  it('**a reply of only cursor sequences is not a model — the board said nothing** (**the vector of the measured fault** ✓)', async () => {
    // → The vector as it is ✓ — what the dialog showed on 2026-12-05 ✓
    //   (`\x1b[A` + `\x1b[C` × 39 ✓ — 120 characters ✓).
    expect([...CURSOR_ESCAPES].filter((ch) => ch === '\u001b').length).toBe(40);
    const truth = await firstTruthOf(answeringConnection(CURSOR_ESCAPES));
    expect(truth.ok, 'a sequence of cursor movements is not "the board answered"').toBe(false);
    expect(truth.kind).toBe('no-reply');
    // → **Nothing that resembles the sequence may survive** ✓ — not in the
    //   detail ✓ (the interface shows it ✗ otherwise ✓) and not in a name or
    //   an id derived from it ✓.
    expect(truth.detail).not.toContain('\u001b');
    expect(boardIdOf(CURSOR_ESCAPES), 'no escape sequence in an id — ever').toBe('board');
    expect(boardNameFromModel(CURSOR_ESCAPES, 'fallback')).toBe('fallback');
  });

  it('**a real model followed by cursor sequences keeps the model** ✓ (**the decision: the printable text wins** ✓)', async () => {
    // → **The decision, written down** ✓: the cursor sequences are noise of
    //   the terminal ✓ — the printable text around them is the model ✓ → the
    //   sequences are removed and **the model stays** ✓ (dropping the whole
    //   reply would refuse a board that answered correctly ✓).
    // → Measured on 2026-12-06 ✓: the noise arrives **before** the model ✓
    //   (it is the redraw of the echoed command line ✓ — device fact S9 ✓ —
    //   the transport cuts it off at the newline of that line ✓). This order
    //   is kept honest as well ✓: the printable text wins wherever it is ✓.
    const truth = await firstTruthOf(answeringConnection(`ATK-DLRK3588 Board${CURSOR_ESCAPES}`));
    expect(truth.ok, 'the model is there — the noise does not refuse it').toBe(true);
    expect(truth.detail).toBe('ATK-DLRK3588 Board');
    expect(truth.detail).not.toContain('\u001b');
    expect(boardNameFromModel(`ATK-DLRK3588 Board${CURSOR_ESCAPES}`, 'fallback')).toBe(
      'ATK-DLRK3588 Board',
    );
  });

  it('**a clean reply behaves exactly as before** ✓ (**the hardening does not touch it** ✓)', async () => {
    const truth = await firstTruthOf(answeringConnection('ATK-DLRK3588 Board\n'));
    expect(truth.ok).toBe(true);
    expect(truth.kind).toBe('ok');
    expect(truth.detail).toBe('ATK-DLRK3588 Board');
    expect(boardIdOf('我的板子')).toBe('我的板子');
    expect(boardIdOf('a/b')).toBe('a-b');
  });

  it('**no single control character survives into a name or an id** ✓ (**even for raw input** ✓)', async () => {
    // → `boardIdOf` and `boardNameFromModel` are exported ✓ → they may be
    //   called with raw output ✓ → the hardening lives inside them ✓ (**not
    //   only in the caller** ✓).
    const raw = `x\u0000y\u0007z\u001b[31m\u0008`;
    // eslint-disable-next-line no-control-regex
    expect(boardIdOf(raw)).not.toMatch(/[\u0000-\u001F\u007F]/);
    expect(boardNameFromModel(raw, 'fallback')).toBe('xyz');
  });

  /**
   * → The whole chain, on the **verbatim bytes of the real board** ✓
   *   (`fixtures/hal/serial-echo-redraw.bin` ✓ — 40 of 40 replies of
   *   2026-12-06 ✓): the serial transport ✓ → the first truth ✓. Before the
   *   transport cut the echoed line at its newline ✓, the wizard received
   *   ` \r ESC[A ESC[C×79 ESC[K _ \r\n ATK-DLRK3588 Board \0` ✗ → with the
   *   control characters stripped a stray `_` was left in front of the model
   *   ✗ (it reached the label of a connection profile ✗).
   */
  it('**the verbatim reply of the real board** — the redraw of the echoed line, then the model → the model, and nothing else', async () => {
    const raw = readFileSync(join(resolve(process.cwd()), 'fixtures', 'hal', 'serial-echo-redraw.bin'), 'latin1');
    const echoTail = raw.slice(0, raw.indexOf('\r\n'));
    let received: ((chunk: string) => void) | undefined;
    const factory: SerialPortFactory = async () => ({
      write(data: string) {
        const line = data.replace(/\r\n$/, '');
        const marker = /;\s*echo\s+(__DBC\d+_\d+__)\s*$/.exec(line);
        // The echoed line, redrawn by the line editor of the board ✓
        received?.(`${line}${echoTail}\r\n`);
        if (!marker) return;
        received?.(`ATK-DLRK3588 Board\0\r\n`);
        received?.(`${marker[1]}\r\n`);
      },
      onData(handler) {
        received = handler;
      },
      onError() {
        /* no-op */
      },
      async close() {
        /* no-op */
      },
    });
    const connection = new SerialConnection(
      { id: 'wizard-probe', label: 'wizard', transport: 'serial', options: { port: 'COM3', baudrate: 1500000 } },
      { write: () => undefined, close: () => undefined, filePath: 'x' } as never,
      factory,
    );
    await connection.open();
    const truth = await firstTruthOf(connection);
    expect(truth.ok, truth.detail).toBe(true);
    expect(truth.detail, 'no redraw and no stray character in front of the model').toBe('ATK-DLRK3588 Board');
  });
});
