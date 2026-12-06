import type { TerminalNotice } from '../../shared/ipc-contract';

/**
 * **The English technical sentence of a notice** — for the logs.
 *
 * ── Why the host does not write the sentence of the interface ──
 *
 * → A notice is what the host has to say about the link of a terminal ("the
 *   port opened, but nothing came back").
 * → The host (main) speaks English technical sentences; **the wording of the
 *   interface lives in the renderer** (one source of wording — a sentence
 *   assembled here in the language of the interface would be a second one,
 *   and the language gate of the repository rejects it).
 * → So the connection hands out a `TerminalNotice` (a code and parameters),
 *   this function turns it into the line of the session log, and the
 *   interface writes its own sentence into the terminal.
 */
export function describeNotice(notice: TerminalNotice): string {
  // A plain string on purpose: a notice this host does not know is still said
  // as what it is (never an empty line, never a throw).
  const code: string = notice.code;
  switch (code) {
    case 'SILENT_PORT': {
      const { port, waitedMs } = (notice as { params: { port: string; waitedMs: string } }).params;
      return `the port ${port} opened, but nothing came back in ${waitedMs} ms — the console of the board may be on another serial port, or the sampling or another terminal of this application is using this port (the board setup can find the console)`;
    }
    default: {
      const params = (notice as { params?: unknown }).params ?? {};
      return `notice ${code} ${JSON.stringify(params)}`;
    }
  }
}
