import type { TerminalNotice } from '../../shared/ipc-contract';
import { interpolate, pick, type Locale, type Localised } from './i18n';

/**
 * **The sentence of a host notice, in the language of the interface.**
 *
 * ── Why the wording lives here ──
 *
 * → The host reports what it has to say about the link of a terminal **by
 *   code** (`TerminalNotice`: a code and parameters) — the host speaks
 *   English technical sentences (the session log), and every sentence the
 *   person reads is written by the renderer (one source of wording).
 * → The serial line probes the console when it opens; a port that stays
 *   silent is reported as `SILENT_PORT` (measured on a real board,
 *   2026-12-05: the terminal showed one English bracket line and nothing
 *   else → the person could not tell a wrong port from a port taken by this
 *   very application ✗).
 */
const strings = {
  silentPort: {
    'zh-Hans':
      '串口 {port} 已打开，但 {ms} 毫秒内没有任何回显。控制台可能在这台电脑的另一个串口上，也可能是本应用的采样或另一个终端正在使用这个端口。',
    en: 'The port {port} opened, but nothing came back within {ms} ms. The console of the board may be on another serial port of this computer, or the sampling or another terminal of this application is using this port.',
  },
} satisfies Record<string, Localised>;

/** The text of one notice (the English technical sentence when the code is not known — never an empty line) */
export function noticeText(notice: TerminalNotice, locale: Locale): string {
  switch (notice.code) {
    case 'SILENT_PORT':
      return interpolate(pick(strings.silentPort, locale), { port: notice.params.port, ms: notice.params.waitedMs });
    default: {
      const unknown = notice as { code: string; params?: unknown };
      return `notice ${unknown.code} ${JSON.stringify(unknown.params ?? {})}`;
    }
  }
}
