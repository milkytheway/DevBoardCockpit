import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { buildMarker, extractMarkerOutput, stripMarkers } from '../../src/main/hal/session';

describe('buildMarker', () => {
  it('the format is __DBC<pid>_<ms>__ and it is unique every time', () => {
    expect(buildMarker(123, 1700000000000)).toBe('__DBC123_1700000000000__');
    expect(buildMarker(123, 1700000000001)).not.toBe(buildMarker(123, 1700000000000));
  });
});

/**
 * **The echoed line is redrawn by the line editor of the board** — measured
 * on the real board on 2026-12-06 ✓ (40 of 40 runs of the product's own
 * sequence: the port probe → the first command of the wizard ✓).
 *
 * → The command line (`cat /proc/device-tree/model; echo __DBC…__` ✓) is
 *   wider than the 80 columns the `bash` of the board assumes ✓ → `readline`
 *   redraws it ✓ → the redraw (`ESC[A` ✓ · `ESC[C` × 39 or × 79 ✓ · `ESC[K` ✓)
 *   and the re-echoed tail of the marker (`_` ✓) arrive **between the echoed
 *   marker and the newline that ends the echoed line** ✓.
 * → Fact S2 says: the content between "**the newline after the first
 *   occurrence**" and the second occurrence ✓ → that newline need not be the
 *   next character ✓ → the old code only skipped a newline that was
 *   **adjacent** to the marker ✗ → the redraw was handed out as the start of
 *   the reply ✗ (the wizard took it for the model of the board ✗ — finding
 *   N4 ✓, and the stray `_` in a profile label of 2026-12-06 ✓).
 */
describe('extractMarkerOutput · the echoed line is redrawn by the board (measured 2026-12-06)', () => {
  /** The golden vector: what the real board put between the two markers (verbatim bytes) */
  const REDRAW = readFileSync(join(resolve(process.cwd()), 'fixtures', 'hal', 'serial-echo-redraw.bin'), 'latin1');

  it('**the real reply** — the model is the content, the redraw of the echo line is not', () => {
    const m = buildMarker(24688, 1733541200123);
    // → What the wire carried: the echoed command line, then (verbatim) the
    //   redraw, the newline, the model, then the newline before the marker.
    const t = `root@ATK-DLRK3588:/# cat /proc/device-tree/model; echo ${m}${REDRAW}\r\n${m}\r\n`;
    expect(extractMarkerOutput(t, m), 'the reply starts after the newline that ends the echoed line').toBe(
      'ATK-DLRK3588 Board\0',
    );
  });

  it('the smallest shape of it — the newline is not adjacent to the marker', () => {
    const m = '__DBC1_2__';
    expect(extractMarkerOutput(`${m}\r\x1b[K_\r\nhello\r\n${m}\r\n`, m)).toBe('hello');
  });

  it('a second occurrence that comes **before** any newline → the content between the two (as before)', () => {
    const m = '__DBC1_2__';
    expect(extractMarkerOutput(`${m}hello${m}\r\nlater\r\n`, m)).toBe('hello');
  });
});

describe('extractMarkerOutput', () => {
  it('it takes the content between the first and the second marker (the case where the board echoes)', () => {
    const m = '__DBC1_2__';
    const t = `${m}\r\nhello\r\nworld\r\n${m}\r\n`;
    expect(extractMarkerOutput(t, m)).toBe('hello\r\nworld');
  });

  it('when the board does not echo it takes everything after the first one', () => {
    const m = '__DBC1_2__';
    expect(extractMarkerOutput(`${m}\r\nonly\r\n`, m)).toBe('only');
  });

  it('when there is no marker it returns an empty string', () => {
    expect(extractMarkerOutput('nothing here', '__DBC1_2__')).toBe('');
  });
});

describe('stripMarkers', () => {
  it('it removes the marker from the text', () => {
    expect(stripMarkers('a __DBC1_2__ b', ['__DBC1_2__'])).toBe('a  b');
  });
});
