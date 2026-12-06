import { useState } from 'react';
import type { BoardDetection, BoardValues } from '../../shared/board-setup';
import { envelopeOf } from './error-envelope';
import type { ReportError } from './data';
import { useT, type Localised } from './i18n';

/**
 * **The board setup** — the values that belong to **this machine** ✓.
 *
 * ── why it is a page and not a command line ──
 *
 * → The published connection profiles carry **placeholders** ✓ (a
 *   documentation address ✓ · an all-zero serial ✓) → the application
 *   **detects** the real values ✓ → but when there is **more than one
 *   candidate** ✓ the person has to say which one is right ✓ → that is a
 *   question for the interface ✓.
 * → The values are written into the **user directory** ✓ → the built-in
 *   profiles stay read-only ✓ → the user's copy wins ✓.
 *
 * ── what it shows ──
 *
 * | What | Why |
 * |---|---|
 * | the adb devices and their state | "the board is not authorised" and "the board is not plugged in" are two different things ✓ |
 * | the model the board reports | the proof that this is *our* board ✓ |
 * | the address the board reports | the board says it itself ✓ |
 * | the serial ports — **and which one answers** | **a port that answers is the console** ✓ (a COM port that exists proves nothing ✓) |
 */

/** **Interface wording** —— every string the user can read is in this table ✓. */
const strings = {
  detect: { 'zh-Hans': '检测', en: 'Detect' },
  detecting: { 'zh-Hans': '检测中…', en: 'Detecting…' },
  apply: { 'zh-Hans': '保存', en: 'Save' },
  applying: { 'zh-Hans': '写入中…', en: 'Writing…' },
  // → **The state and the placeholder were the same word ✗** — one word,
  //   two meanings ✗ → the state tells the person what to do ✓, the
  //   placeholder becomes a dash ✓.
  notDetected: {
    'zh-Hans': '还没有检测 —— 点「检测」查看这台电脑上的串口和 ADB 设备',
    en: 'Not detected yet — press “Detect” to list the serial ports and ADB devices of this computer.',
  },
  adbSerial: { 'zh-Hans': 'ADB 序列号', en: 'ADB serial' },
  address: { 'zh-Hans': 'IP 地址', en: 'IP address' },
  serialPort: { 'zh-Hans': '串口', en: 'Serial port' },
  key: { 'zh-Hans': 'SSH 私钥', en: 'SSH private key' },
  none: { 'zh-Hans': '—', en: '—' },
  noKey: { 'zh-Hans': '没有找到私钥', en: 'no private key found' },
  devices: { 'zh-Hans': 'ADB 设备', en: 'ADB devices' },
  model: { 'zh-Hans': '设备型号', en: 'Device model' },
  ports: { 'zh-Hans': '串口', en: 'Serial ports' },
  // → **One pair of words everywhere** ✓ (the wizard says answers ✓) — and
  //   a port this application itself holds is **held** ✓, not "no answer" ✗
  //   (R15: the wizard had marked it answers a minute before ✗).
  answers: { 'zh-Hans': '已响应', en: 'Responds' },
  silent: { 'zh-Hans': '无响应', en: 'No answer' },
  busy: { 'zh-Hans': '被占用', en: 'Busy' },
  busyTitle: {
    'zh-Hans': '这个串口现在打不开：可能正被本应用的采样或终端占用，也可能是别的程序',
    en: 'This serial port cannot be opened right now: it may be held by the sampling or the terminal of this application, or by another program.',
  },
  // → **"4 connections" said how many, not what** ✗ → the sentence names
  //   what was written into them ✓.
  saved: {
    'zh-Hans': '已把串口、地址等写入这块开发板的 {count} 条连接',
    en: 'The serial port, the address and the rest were written into the {count} connections of this board.',
  },
  savedNone: { 'zh-Hans': '没有写入任何连接', en: 'Nothing was written' },
  noBoardPack: {
    'zh-Hans': '没有读到板子型号（需要 ADB 连上板子），暂时不能保存',
    en: 'The board model was not read (it needs ADB connected to the board) — saving is not possible for now.',
  },
  failed: { 'zh-Hans': '失败：{detail}', en: 'Failed: {detail}' },
} satisfies Record<string, Localised>;

/**
 * The kinds of the wizard that are failures ✓ (`ok` is not one ✓).
 */
export function BoardSetup({
  onApplied,
  reportError,
}: {
  /** The connections changed → the shell refreshes them */
  onApplied?: () => void;
  /** The error channel of the shell — the one exit ✓ */
  reportError?: ReportError;
}): JSX.Element {
  const t = useT();
  const [detection, setDetection] = useState<BoardDetection | null>(null);
  const [adbSerial, setAdbSerial] = useState('');
  const [address, setAddress] = useState('');
  const [serialPort, setSerialPort] = useState('');
  const [keyFilename, setKeyFilename] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

  const detect = async (): Promise<void> => {
    const api = window.cockpit;
    if (!api) return;
    setBusy(true);
    setMessage(null);
    try {
      const found = await api.boardDetect();
      setDetection(found);
      // → **The detected values fill the fields** ✓ — the person may change
      //   them ✓ (the detection is a proposal ✓ · the person decides ✓).
      if (found.adbDevices.length === 1) {
        setAdbSerial(found.adbDevices[0]?.serial ?? '');
      }
      if (found.address !== null) setAddress(found.address);
      const answering = found.ports.find((port) => port.state === 'answered');
      if (answering !== undefined) setSerialPort(answering.path);
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setMessage(t(strings.failed, { detail }));
      reportError?.(envelopeOf(cause));
    } finally {
      setBusy(false);
    }
  };

  const apply = async (): Promise<void> => {
    const api = window.cockpit;
    if (!api || detection === null) return;
    setBusy(true);
    setMessage(null);
    const values: BoardValues = {
      boardPack: detection.boardPack ?? '',
      adbSerial,
      address,
      serialPort,
      keyFilename,
    };
    try {
      const result = await api.boardApply(values);
      setMessage(
        result.written.length > 0
          ? t(strings.saved, { count: String(result.written.length) })
          : t(strings.savedNone),
      );
      onApplied?.();
    } catch (cause: unknown) {
      const detail = cause instanceof Error ? cause.message : String(cause);
      setMessage(t(strings.failed, { detail }));
      reportError?.(envelopeOf(cause));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="board-setup">
      <div className="board-setup__toolbar">
        <span className="board-setup__state">
          {detection?.model ?? t(strings.notDetected)}
        </span>
        <div className="board-setup__actions">
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => void detect()}
          disabled={busy}
        >
          {busy ? t(strings.detecting) : t(strings.detect)}
        </button>
        <button
          type="button"
          className="btn btn--primary"
          onClick={() => void apply()}
          disabled={busy || detection === null || detection.boardPack === null}
        >
          {busy ? t(strings.applying) : t(strings.apply)}
        </button>
        </div>
      </div>

      {detection !== null ? (
        <>
          <div className="board-setup__grid">
            <label className="board-setup__field">
              <span>{t(strings.adbSerial)}</span>
              <input
                value={adbSerial}
                onChange={(event) => setAdbSerial(event.target.value)}
                placeholder={t(strings.none)}
                spellCheck={false}
              />
            </label>
            <label className="board-setup__field">
              <span>{t(strings.address)}</span>
              <input
                value={address}
                onChange={(event) => setAddress(event.target.value)}
                placeholder={t(strings.none)}
                spellCheck={false}
              />
            </label>
            <label className="board-setup__field">
              <span>{t(strings.serialPort)}</span>
              <select
                id="board-setup-port"
                value={serialPort}
                onChange={(event) => setSerialPort(event.target.value)}
              >
                <option value="">{t(strings.none)}</option>
                {detection.ports.map((port) => (
                  <option
                    key={port.path}
                    value={port.path}
                    title={port.state === 'busy' ? t(strings.busyTitle) : undefined}
                  >
                    {port.path}
                    {port.state === 'answered'
                      ? ` · ${t(strings.answers)}`
                      : port.state === 'busy'
                        ? ` · ${t(strings.busy)}`
                        : ` · ${t(strings.silent)}`}
                  </option>
                ))}
              </select>
            </label>
            <label className="board-setup__field">
              <span>{t(strings.key)}</span>
              <select
                id="board-setup-key"
                value={keyFilename}
                onChange={(event) => setKeyFilename(event.target.value)}
              >
                <option value="">{t(strings.none)}</option>
                {detection.sshKeys?.map((key) => (
                  <option key={key.path} value={key.path}>
                    {key.name}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <h3 className="settings-subhead">{t(strings.devices)}</h3>
          <ul className="board-setup__list">
            {detection.adbDevices.length === 0 ? (
              <li>{t(strings.none)}</li>
            ) : (
              detection.adbDevices.map((device) => (
                <li key={device.serial}>
                  <code className="mono">{device.serial}</code> · {device.stateText}
                </li>
              ))
            )}
          </ul>

          <h3 className="settings-subhead">{t(strings.model)}</h3>
          <p className="settings-inline-value">
            {detection.model ?? t(strings.none)}
            {detection.boardPack === null ? ` · ${t(strings.noBoardPack)}` : ''}
          </p>
        </>
      ) : null}

      {message !== null ? <p className="settings-feedback">{message}</p> : null}
    </div>
  );
}
