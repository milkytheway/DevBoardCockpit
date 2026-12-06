import { describe, it, expect, vi } from 'vitest';
import { TerminalManager } from '../../src/main/terminal/manager';
import { describeNotice } from '../../src/main/terminal/notices';
import type { TerminalNotice } from '../../src/shared/ipc-contract';

/**
 * **What the host has to say about the link of a terminal goes out by its
 * code — never as a sentence of the interface.**
 *
 * ── Why ──
 *
 * → The serial line probes the console when it opens ✓; when nothing comes
 *   back the person has to be told ✓ (not left in front of an empty terminal ✓).
 * → The host (main) speaks **English technical sentences** ✓; the wording of
 *   the interface lives in the renderer ✓ (one source of wording ✓ — a
 *   Chinese sentence assembled in main is a second source ✗, and the
 *   language gate of the repository rejects it ✗).
 * → So the connection hands out a **notice with a code and parameters** ✓;
 *   the terminal manager logs the English sentence ✓ and hands the notice to
 *   the interface ✓, which writes its own sentence into the terminal ✓.
 */

/** A CJK character (the language gate rejects them outside a localised pair) */
const CJK = /[\u3400-\u9fff\uff08\uff09\u3000-\u303f]/;

const SILENT: TerminalNotice = { code: 'SILENT_PORT', params: { port: 'COM3', waitedMs: '600' } };

/** A fake connection whose link has one notice queued */
function connWithNotice(notice: TerminalNotice) {
  const conn = {
    id: 'c',
    transport: 'serial' as const,
    capabilities: () => ({ exec: true, pty: true, files: false, exitCode: false }),
    open: async () => undefined,
    close: async () => undefined,
    exec: async () => ({ exitCode: 0, stdout: '', stderr: '', durationMs: 0, timedOut: false }),
    drainNotices: () => [notice],
    openSession: () => ({
      write: vi.fn(),
      resize: vi.fn(),
      close: vi.fn(),
      exitCode: null,
      onData: vi.fn(),
      onExit: vi.fn(),
    }),
  };
  return conn;
}

function managerWith(conn: unknown) {
  const written: string[] = [];
  const mgr = new TerminalManager({
    listProfiles: () => [{ id: 'p1', label: 'p1', transport: 'serial', options: { port: 'COM3', pty: true } }],
    createConnection: () => conn as never,
    createLog: () =>
      ({
        write: (line: string) => written.push(line),
        writeEvent: vi.fn(),
        close: vi.fn(),
        filePath: 'x',
      }) as never,
  });
  const stream: { sessionId: string; chunk: string }[] = [];
  mgr.onData((sessionId, chunk) => stream.push({ sessionId, chunk }));
  return { mgr, written, stream };
}

describe('describeNotice', () => {
  it('is an English technical sentence with the parameters and both real possibilities', () => {
    const sentence = describeNotice(SILENT);
    expect(sentence).toContain('COM3');
    expect(sentence).toContain('600 ms');
    // The console may be on another port — or this application itself is using this one
    expect(sentence).toMatch(/another serial port/i);
    expect(sentence).toMatch(/sampling|terminal/i);
    expect(CJK.test(sentence)).toBe(false);
  });

  it('a notice it does not know is said as what it is (never an empty line)', () => {
    const sentence = describeNotice({ code: 'SOMETHING_NEW', params: {} } as unknown as TerminalNotice);
    expect(sentence).toContain('SOMETHING_NEW');
  });
});

describe('TerminalManager · the notices of the link', () => {
  it('with a notice listener: the notice goes out by its code and the English sentence is NOT written into the stream', async () => {
    const seen: { sessionId: string; notice: TerminalNotice }[] = [];
    const { mgr, written, stream } = managerWith(connWithNotice(SILENT));
    mgr.onNotice((sessionId, notice) => seen.push({ sessionId, notice }));

    const { sessionId } = await mgr.open('p1');

    expect(seen).toEqual([{ sessionId, notice: SILENT }]);
    // The log keeps the English technical sentence (the person who opens the log file can read it)
    expect(written.some((line) => line.includes('COM3') && line.includes('600 ms'))).toBe(true);
    // The stream carries nothing about the port: the interface writes its own sentence
    expect(
      stream.filter((entry) => entry.sessionId === sessionId).map((e) => e.chunk).join(''),
    ).not.toContain('COM3');
  });

  it('without a notice listener nothing is lost: the English technical sentence is written into the terminal', async () => {
    const { mgr, stream } = managerWith(connWithNotice(SILENT));

    const { sessionId } = await mgr.open('p1');

    const text = stream.filter((entry) => entry.sessionId === sessionId).map((e) => e.chunk).join('');
    expect(text).toContain('COM3');
    expect(text).toContain('nothing came back');
  });
});
