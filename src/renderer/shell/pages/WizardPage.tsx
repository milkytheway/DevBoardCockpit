import { useEffect, useRef, useState } from 'react';
import type { AppErrorPayload } from '../../../shared/errors';
import { envelopeOf } from '../error-envelope';
import type { WizardRunResult } from '../../../shared/ipc-contract';
import type { BoardDetection } from '../../../shared/board-setup';
import { useT, type Localised } from '../i18n';
import { CopyIcon, LinkIcon, RefreshIcon } from '../Icons';

/**
 * **Attaching a board it has not seen before** (the person takes one step ✓).
 *
 * The person picks a transport, fills in the serial port and the name, and
 * then one call does the rest:
 * build the connection → try 13 meta operations → generate the pack → install it.
 *
 * **The interface does not invent progress** ✗ — the host reports no interim
 * state; the page says what is happening, states plainly that the stages are
 * ordered by elapsed time, and draws no percentage.
 */

type Transport = 'serial' | 'adb';
type Phase = 'form' | 'running' | 'done';

export interface WizardRequest {
  port: string;
  baudrate: number;
  boardName?: string;
  transport?: Transport;
}

export interface WizardPageProps {
  /** Injected by the shell so the page stays testable without `window.cockpit`. */
  run: (input: WizardRequest) => Promise<WizardRunResult>;
  /** Reads the serial ports of this machine; the card sets no path by hand. */
  detect?: () => Promise<BoardDetection>;
  /**
   * Called once after a pack lands, **with the result** — the shell refreshes
   * connections/cards and makes the added board the board in use before the
   * panel is shown, so the primary button (see the readings) lands on a
   * workbench that has something on it.
   */
  onInstalled?: (result: WizardRunResult) => void;
  /** Closes the independent setup surface. */
  onClose?: () => void;
  /**
   * **The one exit** ✓ — the failure of the detection goes there ✓ (the
   * panel says *where* it happened ✓ · the exit says *what* it was ✓).
   */
  onError?: (envelope: AppErrorPayload) => void;
}

const BAUD_RATES = [1500000, 115200, 921600, 460800, 230400, 57600, 9600] as const;

/**
 * **Interface wording** —— every string the user can read is in this table ✓.
 *
 * Each entry sits next to the code that uses it, and `t()` picks the one for
 * the active locale ✓.
 */
const strings = {
  title: { 'zh-Hans': '添加开发板', en: 'Add board' },

  // ── Stage track ──
  stageParameters: { 'zh-Hans': '填写参数', en: 'Parameters' },
  stageConnecting: { 'zh-Hans': '连接', en: 'Connect' },
  stageMetaOps: { 'zh-Hans': '检测开发板能力', en: 'Detect capabilities' },
  stageGenerate: { 'zh-Hans': '生成板卡配置', en: 'Generate board profile' },
  stageResult: { 'zh-Hans': '结果', en: 'Result' },
  stageStopped: { 'zh-Hans': '第', en: 'Step' },
  stageFailedTail: { 'zh-Hans': ' 步失败 · ', en: ' failed · ' },

  // ── Waiting for a stage ──
  metaOpsTitle: { 'zh-Hans': '检测开发板能力', en: 'Detect board capabilities' },
  firstPackTitle: { 'zh-Hans': '生成板卡配置', en: 'Generate the board profile' },
  firstTruthDetail: {
    'zh-Hans': '正在建立串口连接',
    en: 'Establishing the connection',
  },
  metaOpsDetail: {
    'zh-Hans': '正在检测开发板能力',
    en: 'Detecting board capabilities',
  },
  firstPackDetail: {
    'zh-Hans': '正在生成板卡配置',
    en: 'Generating the board profile',
  },

  // ── Result headline ──
  resultOk: { 'zh-Hans': '开发板已添加', en: 'Board added' },
  resultPortUnopenable: { 'zh-Hans': '无法打开串口', en: 'Cannot open the serial port' },
  resultNoReply: { 'zh-Hans': '开发板无响应', en: 'The board did not respond' },
  // → **The connection failed** ✓ — and it is not a serial port ✓ (the ADB
  //   line has none ✓) → the title has to say so ✓.
  resultConnectionFailed: { 'zh-Hans': '连接失败', en: 'The connection failed' },
  // → **A write step failed** ✓ — the board answered ✓ → the title may not
  //   say "no response" ✗ (the person would go looking at the cable ✗).
  resultDiskFailed: { 'zh-Hans': '写入失败', en: 'Could not write the board files' },

  // ── Failure hints ──
  hintPortExclusive: {
    'zh-Hans': '关闭占用该串口的程序',
    en: 'Close the program holding the serial port',
  },
  hintSelfOccupied: {
    'zh-Hans': '本应用可能正在该串口上采样或开着终端 —— 先暂停采样或关闭终端再试',
    en: 'This application may be sampling on this serial port or have a terminal open — pause the sampling or close the terminal and try again.',
  },
  hintPortCloseIt: {
    'zh-Hans': '重新连接开发板',
    en: 'Connect again',
  },
  hintBaudFirst: {
    'zh-Hans': '波特率设为 1500000',
    en: 'Baud rate 1500000',
  },
  hintConfirmDebugPort: {
    'zh-Hans': '确认开发板调试串口',
    en: 'Choose the debug serial port',
  },
  hintCloseAssistant: {
    'zh-Hans': '关闭串口调试工具',
    en: 'Close the serial assistant',
  },
  hintNeedsPower: {
    'zh-Hans': '确认开发板已上电',
    en: 'Power on the board',
  },
  hintCheckLink: {
    'zh-Hans': '检查数据线与供电',
    en: 'Check the cable and power',
  },
  hintNotMetaOps: {
    'zh-Hans': '检查物理连接',
    en: 'Check the physical connection',
  },
  hintChangeCable: {
    'zh-Hans': '更换数据线或 USB 端口',
    en: 'Change the cable or USB port',
  },
  hintAdbInstalled: {
    'zh-Hans': '确认已安装 adb 并在 PATH 中',
    en: 'Check that adb is installed and on the PATH',
  },
  // → **The checks of a write failure** ✓ — the serial hints do not apply
  //   here ✓ (the board answered ✓ · the disk is the problem ✓).
  hintDataDirWritable: {
    'zh-Hans': '确认用户数据目录可写',
    en: 'Check that the user data directory is writable',
  },
  hintDiskSpace: {
    'zh-Hans': '确认磁盘有可用空间',
    en: 'Check that the disk has free space',
  },
  hintDiskRetry: {
    'zh-Hans': '重试一次（目录被临时占用时会恢复）',
    en: 'Retry once (a transient directory lock lets go)',
  },

  // ── Form ──
  boardDetails: { 'zh-Hans': '设备信息', en: 'Device' },
  detectedBoard: { 'zh-Hans': '已识别的板型', en: 'Recognised board' },
  detectingModel: { 'zh-Hans': '正在识别…', en: 'Identifying…' },
  connectionDetails: { 'zh-Hans': '连接参数', en: 'Connection' },
  howToConnect: { 'zh-Hans': '连接方式', en: 'Method' },
  channelGroup: { 'zh-Hans': '连接方式', en: 'Connection method' },
  serial: { 'zh-Hans': '串口', en: 'Serial port' },
  serialDetecting: { 'zh-Hans': '正在查找串口…', en: 'Finding serial ports…' },
  serialNone: { 'zh-Hans': '未检测到串口', en: 'No serial port found' },
  detectFailed: { 'zh-Hans': '检测失败：{reason}', en: 'The detection failed: {reason}' },
  serialAnswers: { 'zh-Hans': '已响应', en: 'Responds' },
  serialSilent: { 'zh-Hans': '无响应', en: 'No answer' },
  // → **A port this application holds is not "no answer"** ✓ (R15: the
  //   settings page reported "no reply" for the port the application itself
  //   was sampling ✗) → it says what is true: the port cannot be opened ✓.
  serialBusy: { 'zh-Hans': '被占用', en: 'Busy' },
  busyPortTitle: {
    'zh-Hans': '这个串口现在打不开：可能正被本应用的采样或终端占用，也可能是别的程序',
    en: 'This serial port cannot be opened right now: it may be held by the sampling or the terminal of this application, or by another program.',
  },
  refreshPorts: { 'zh-Hans': '刷新串口', en: 'Refresh serial ports' },
  baudRate: { 'zh-Hans': '波特率', en: 'Baud rate' },
  // → **One step, said plainly** ✓ — this one call detects, identifies and
  //   lays out ✓; the old label (establish the connection) promised less
  //   than the step did ✓.
  start: { 'zh-Hans': '开始添加', en: 'Add the board' },
  starting: { 'zh-Hans': '正在添加…', en: 'Adding the board…' },

  // ── Failure and retry ──
  didNotStart: { 'zh-Hans': '未能开始', en: 'Could not start' },
  wizardNotFinished: { 'zh-Hans': '添加开发板失败', en: 'Could not add the board' },
  retry: { 'zh-Hans': '重试', en: 'Retry' },
  adjust: { 'zh-Hans': '修改参数', en: 'Edit parameters' },
  whatToCheck: { 'zh-Hans': '检查项', en: 'Checks' },

  // ── Success ──
  done: { 'zh-Hans': '已完成', en: 'Done' },
  countAvailable: { 'zh-Hans': '项能力正常', en: 'working' },
  countUnavailable: { 'zh-Hans': '项不可用', en: 'unavailable' },
  // → **A count of what** ✓ — the first success explains itself once ✓.
  capabilitiesNote: {
    'zh-Hans': '这些是板子的基础读写能力',
    en: 'These are the basic read and write abilities of the board.',
  },
  packChip: { 'zh-Hans': '板子配置', en: 'Board profile' },
  packChipMatched: { 'zh-Hans': '应用自带的配置', en: 'Built-in profile' },
  packLandedAt: { 'zh-Hans': '配置保存位置', en: 'Where the profile is kept' },
  // ── Where the pack came from ✓ (the page says what happened ✓) ──
  // → Measured on 2026-12-05 ✓: for the board the application already knows
  //   the wizard made a second board ✗ — now it binds to the shipped pack ✓,
  //   and the panel has to say so ✓ (a bare directory line cannot ✓).
  packOriginMatched: {
    'zh-Hans': '应用已自带这块板的配置，直接使用，没有新建。',
    en: 'The application already carries the profile of this board — it is used as it is, nothing new was made.',
  },
  packOriginReused: {
    'zh-Hans': '沿用了上次生成的配置，没有覆盖你的修改。',
    en: 'The profile made by an earlier run was reused — your edits were kept.',
  },
  copy: { 'zh-Hans': '复制', en: 'Copy' },
  copied: { 'zh-Hans': '已复制', en: 'Copied' },
  copyFailed: { 'zh-Hans': '复制失败', en: 'Copy failed' },
  noPackLocation: {
    'zh-Hans': '没有找到保存位置',
    en: 'The save location was not found',
  },
  anotherBoard: { 'zh-Hans': '添加另一块开发板', en: 'Add another board' },
  // → **The moment of success** ✓ — the workbench has the default cards on
  //   it by now ✓ → the primary button goes **there** ✓ (the walkthrough:
  //   "added. where is it?" ✗).
  seeReadings: { 'zh-Hans': '查看读数', en: 'See the readings' },
  backToForm: { 'zh-Hans': '返回修改', en: 'Back to the parameters' },
} satisfies Record<string, Localised>;

const STAGES: readonly Localised[] = [
  strings.stageParameters,
  strings.stageConnecting,
  strings.stageResult,
];

const WAIT_STEPS: readonly { index: number; label: Localised }[] = [
  { index: 1, label: strings.stageConnecting },
  { index: 2, label: strings.metaOpsTitle },
  { index: 3, label: strings.firstPackTitle },
];

const RESULT_TITLE: Record<WizardRunResult['kind'], Localised> = {
  ok: strings.resultOk,
  'port-unopenable': strings.resultPortUnopenable,
  'no-reply': strings.resultNoReply,
  'connection-failed': strings.resultConnectionFailed,
  // → **The write failed** ✓ — the board answered ✓ → its own title ✓.
  'disk-failed': strings.resultDiskFailed,
};

/**
 * The local hints of a failure — **they follow the transport** ✓.
 *
 * → An ADB line has no serial port ✓ → the baud-rate hint ✓ the
 *   serial-assistant hint ✓ and every other sentence about a port is a
 *   wrong fact there ✗ (`no-reply` is reachable over ADB — the wiring falls
 *   through ✓).
 * → The held state gets its own honest line ✓ — on a real board the port
 *   the application itself was sampling was reported as silent ✗ (R15 ✓).
 */
function fallbackHints(kind: WizardRunResult['kind'], transport: Transport): readonly Localised[] {
  const serial = transport === 'serial';
  switch (kind) {
    case 'ok':
      return [];
    case 'port-unopenable':
      return serial
        ? [
            strings.hintPortExclusive,
            strings.hintSelfOccupied,
            strings.hintPortCloseIt,
            strings.hintConfirmDebugPort,
          ]
        : [strings.hintAdbInstalled, strings.hintCheckLink];
    case 'no-reply':
      return serial
        ? [
            strings.hintBaudFirst,
            strings.hintConfirmDebugPort,
            strings.hintCloseAssistant,
            strings.hintNeedsPower,
          ]
        : [strings.hintNeedsPower, strings.hintCheckLink, strings.hintAdbInstalled];
    case 'connection-failed':
      return serial
        ? [
            strings.hintCheckLink,
            strings.hintNotMetaOps,
            strings.hintChangeCable,
            strings.hintPortCloseIt,
          ]
        : [strings.hintAdbInstalled, strings.hintCheckLink, strings.hintChangeCable];
    case 'disk-failed':
      // → **The checks match the failure** ✓ — a serial-hint list is wrong for a
      //   disk error ✓ (the board answered ✓).
      return [strings.hintDataDirWritable, strings.hintDiskSpace, strings.hintDiskRetry];
  }
}

/** Strip the host's markdown-ish emphasis so the UI only shows plain text. */
function plain(text: string): string {
  return text
    .replace(/\*\*/g, '')
    .replace(/\s*[✓✗]\s*/g, ' ')
    .replace(/\s*⚠️?\s*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The host writes `title —— detail`; the detail is what belongs under our headline. */
function detailOf(message: string): string {
  const cleaned = plain(message);
  const at = cleaned.indexOf('——');
  return (at >= 0 ? cleaned.slice(at + 3) : cleaned).trim();
}

/**
 * The hints of a failure — **the host's own hints come first** ✓.
 *
 * → `result.hints` is the most situation-specific text the host has ✓ →
 *   it leads the list ✓ (the maintainer marks are stripped ✓) → the local
 *   table of the transport follows ✓ → and a sentence that appears in both
 *   is shown once ✓.
 */
function hintsFor(
  kind: WizardRunResult['kind'],
  hostHints: readonly string[],
  transport: Transport,
  t: (text: Localised) => string,
): { key: string; text: string }[] {
  const seen = new Set<string>();
  const list: { key: string; text: string }[] = [];
  const add = (key: string, raw: string): void => {
    // The `——` the host uses to separate title from detail is a maintainer
    // mark in a hint — `detailOf` needs it, a hint does not.
    const text = raw
      .replace(/\s*——\s*/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (text.length === 0 || seen.has(text)) return;
    seen.add(text);
    list.push({ key, text });
  };
  hostHints.forEach((hint, index) => add(`host-${index}`, plain(hint)));
  fallbackHints(kind, transport).forEach((hint) => add(`local-${hint['zh-Hans']}`, t(hint)));
  return list;
}

function waitDetail(
  elapsedMs: number,
  t: (text: Localised) => string,
): {
  index: number;
  title: string;
  detail: string;
} {
  // The first command has a 5s timeout in the host; after that the probes are
  // the long part. These are descriptions of the stage, not a progress bar.
  if (elapsedMs < 6_000) {
    return {
      index: 1,
      title: t(strings.stageConnecting),
      detail: t(strings.firstTruthDetail),
    };
  }
  if (elapsedMs < 75_000) {
    return {
      index: 2,
      title: t(strings.metaOpsTitle),
      detail: t(strings.metaOpsDetail),
    };
  }
  return {
    index: 3,
    title: t(strings.firstPackTitle),
    detail: t(strings.firstPackDetail),
  };
}

export function WizardPage({
  run,
  detect,
  onInstalled,
  onClose,
  onError,
}: WizardPageProps): JSX.Element {
  const t = useT();
  const [transport, setTransport] = useState<Transport>('serial');
  const [port, setPort] = useState('');
  const [ports, setPorts] = useState<BoardDetection['ports']>([]);
  const [detectedModel, setDetectedModel] = useState<string | null>(null);
  const [detectBusy, setDetectBusy] = useState(false);
  /** The reason of a failed detection ✓ (`null` = it worked ✓) */
  const [detectError, setDetectError] = useState<string | null>(null);
  const [baud, setBaud] = useState('1500000');
  const [phase, setPhase] = useState<Phase>('form');
  const [result, setResult] = useState<WizardRunResult | null>(null);
  const [runError, setRunError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());
  const [copyState, setCopyState] = useState<'idle' | 'copied' | 'failed'>('idle');
  /**
   * The ability line (what the counts are) belongs to the **first success**
   * of the session — decided the moment the result lands (deciding it at
   * render time would flip the flag before the panel is drawn and the line
   * would never appear).
   */
  const [showCapabilityNote, setShowCapabilityNote] = useState(false);
  const explained = useRef(false);
  const startedAt = useRef(Date.now());
  const sequence = useRef(0);

  useEffect(() => {
    if (phase !== 'running') return;
    const timer = window.setInterval(() => setNow(Date.now()), 500);
    return () => window.clearInterval(timer);
  }, [phase]);

  const loadPorts = (): void => {
    if (detect === undefined || detectBusy) return;
    setDetectBusy(true);
    setDetectError(null);
    void detect()
      .then((found) => {
        setPorts(found.ports);
        setDetectedModel(found.model);
        setPort((current) => {
          if (found.ports.some((candidate) => candidate.path === current)) return current;
          // → **The port that answers leads** ✓ — then any port that can be
          //   opened at all ✓; a held port is picked only when nothing is free ✓.
          const answered = found.ports.find((candidate) => candidate.state === 'answered');
          if (answered !== undefined) return answered.path;
          const openable = found.ports.find((candidate) => candidate.state !== 'busy');
          return openable?.path ?? found.ports[0]?.path ?? '';
        });
      })
      .catch((cause: unknown) => {
        // → **The reason is kept** ✓ → the wording can say what happened ✓
        //   (the old one said "no serial port found" ✓ → a **wrong fact** ✓
        //   → the detection had *failed* ✓ → nobody knows whether there is a
        //   port ✓).
        const message = cause instanceof Error ? cause.message : String(cause);
        setDetectError(message);
        // → **The one exit** ✓ (the failure reaches the log ✓ and the
        //   activity log ✓).
        onError?.(envelopeOf(cause));
      })
      .finally(() => setDetectBusy(false));
  };

  useEffect(() => {
    loadPorts();
  }, []);

  const baudNumber = Number(baud);
  const baudOk = Number.isInteger(baudNumber) && baudNumber > 0;
  const portOk = transport === 'adb' || port.trim().length > 0;
  const canRun = portOk && baudOk;
  const elapsedMs = Math.max(0, now - startedAt.current);
  const waiting = waitDetail(elapsedMs, t);

  const stageIndex =
    phase === 'form'
      ? 0
      : phase === 'running'
        ? 1
        : result !== null && result.kind !== 'ok'
          ? 1
          : 2;

  const railState = (index: number): 'done' | 'current' | 'failed' | 'pending' => {
    if (phase === 'form') return index === 0 ? 'current' : 'pending';
    if (phase === 'running') return index < 1 ? 'done' : index === 1 ? 'current' : 'pending';
    if (result?.kind === 'ok') return 'done';
    if (index < stageIndex) return 'done';
    if (index === stageIndex) return 'failed';
    return 'pending';
  };

  const startRun = (): void => {
    if (!canRun || phase === 'running') return;
    const seq = sequence.current + 1;
    sequence.current = seq;
    startedAt.current = Date.now();
    setNow(startedAt.current);
    setPhase('running');
    setResult(null);
    setRunError(null);
    setCopyState('idle');

    const input: WizardRequest = {
      transport,
      port: transport === 'serial' ? port.trim() : '',
      baudrate: transport === 'serial' ? baudNumber : 0,
    };

    void run(input)
      .then((outcome) => {
        if (sequence.current !== seq) return;
        setResult(outcome);
        setPhase('done');
        // → **The result is handed over** ✓ — the shell needs it to refresh
        //   the connections ✓ and to lay the default cards out ✓ **before**
        //   the primary button is clicked ✓.
        if (outcome.kind === 'ok') {
          setShowCapabilityNote(!explained.current);
          explained.current = true;
          onInstalled?.(outcome);
        }
      })
      .catch((cause: unknown) => {
        if (sequence.current !== seq) return;
        setRunError(cause instanceof Error ? cause.message : String(cause));
        setPhase('done');
      });
  };

  const backToForm = (): void => {
    sequence.current += 1;
    setPhase('form');
    setResult(null);
    setRunError(null);
    setCopyState('idle');
  };

  const resetAll = (): void => {
    sequence.current += 1;
    setPhase('form');
    setResult(null);
    setRunError(null);
    setCopyState('idle');
    setTransport('serial');
    setPort('');
    setBaud('1500000');
  };

  const copyPath = (path: string): void => {
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) {
      setCopyState('failed');
      return;
    }
    void clipboard.writeText(path).then(
      () => setCopyState('copied'),
      () => setCopyState('failed'),
    );
  };

  const stageText = t(STAGES[stageIndex]);
  const stageLabel =
    phase === 'done' && result !== null && result.kind !== 'ok'
      ? `${t(strings.stageStopped)} ${stageIndex + 1}/${STAGES.length}${t(strings.stageFailedTail)}${stageText}`
      : `${stageIndex + 1} / ${STAGES.length} · ${stageText}`;

  return (
    <section className="wizard-card" aria-label={t(strings.title)}>
      <div className="wizard-progress">
        <div className="wizard-track" aria-hidden>
          {STAGES.map((stage, index) => (
            <span
              key={stage['zh-Hans']}
              className={`wizard-track__seg is-${railState(index)}`}
              title={t(stage)}
            />
          ))}
        </div>
        <p className={`wizard-stage${result !== null && result.kind !== 'ok' ? ' is-failed' : ''}`}>
          {stageLabel}
        </p>
      </div>

      {phase === 'done' && result !== null ? (
        <WizardOutcome
          result={result}
          transport={transport}
          showCapabilityNote={showCapabilityNote}
          copyState={copyState}
          onCopy={copyPath}
          onRetry={startRun}
          onAdjust={backToForm}
          onReset={resetAll}
          onClose={onClose}
        />
      ) : null}

      {phase === 'done' && runError !== null ? (
        <div className="wizard-result" role="status">
          <span className="state-chip state-chip--warn">{t(strings.didNotStart)}</span>
          <h2 className="wizard-result__title">{t(strings.wizardNotFinished)}</h2>
          <p className="wizard-failure__detail">{plain(runError)}</p>
          <div className="wizard-result__actions">
            <button type="button" className="btn btn--primary" onClick={startRun}>
              {t(strings.retry)}
            </button>
            <button type="button" className="btn btn--ghost" onClick={backToForm}>
              {t(strings.adjust)}
            </button>
          </div>
        </div>
      ) : null}

      {phase !== 'done' ? (
        <form
          className={`wizard-form${phase === 'running' ? ' is-running' : ''}`}
          aria-busy={phase === 'running'}
          onSubmit={(event) => {
            event.preventDefault();
            startRun();
          }}
        >
          <div className="wizard-form__grid">
            <section className="wizard-form__section">
              <header className="wizard-section-head">
                <span className="wizard-section-head__index">01</span>
                <h2>{t(strings.boardDetails)}</h2>
              </header>
              <div className="wizard-detected">
                <span className="wizard-label">{t(strings.detectedBoard)}</span>
                {/* → **A result that is not one yet** ✗ — until the detection
                      came back the page says so ✓, and "not found" is the
                      honest dash ✓ (the board may simply not be on ✓). */}
                <strong>
                  {detectedModel ?? (detectBusy ? t(strings.detectingModel) : '—')}
                </strong>
              </div>
            </section>

            <section className="wizard-form__section">
              <header className="wizard-section-head">
                <span className="wizard-section-head__index">02</span>
                <h2>{t(strings.connectionDetails)}</h2>
              </header>
              <div className="wizard-channel">
                <span className="wizard-label">{t(strings.howToConnect)}</span>
                <div
                  className="segmented wizard-segmented"
                  role="group"
                  aria-label={t(strings.channelGroup)}
                >
                  <button
                    type="button"
                    className={transport === 'serial' ? 'is-active' : undefined}
                    aria-pressed={transport === 'serial'}
                    disabled={phase === 'running'}
                    onClick={() => setTransport('serial')}
                  >
                    {t(strings.serial)}
                  </button>
                  <button
                    type="button"
                    className={transport === 'adb' ? 'is-active' : undefined}
                    aria-pressed={transport === 'adb'}
                    disabled={phase === 'running'}
                    onClick={() => setTransport('adb')}
                  >
                    ADB
                  </button>
                </div>
              </div>

              <div className="wizard-fields">
                <label className="wizard-field">
                  <span className="wizard-label">{t(strings.serial)}</span>
                  <span className="wizard-select-row">
                  <select
                    name="port"
                    aria-label={t(strings.serial)}
                    value={port}
                    disabled={transport === 'adb' || phase === 'running'}
                    onChange={(event) => setPort(event.target.value)}
                    data-wizard-autofocus
                  >
                    <option value="">
                      {detectBusy
                        ? t(strings.serialDetecting)
                        : ports.length === 0
                          ? t(strings.serialNone)
                          : '—'}
                    </option>
                    {ports.map((candidate) => (
                      <option
                        key={candidate.path}
                        value={candidate.path}
                        title={
                          candidate.state === 'busy' ? t(strings.busyPortTitle) : undefined
                        }
                      >
                        {candidate.path}
                        {candidate.state === 'answered'
                          ? ` · ${t(strings.serialAnswers)}`
                          : candidate.state === 'busy'
                            ? ` · ${t(strings.serialBusy)}`
                            : ` · ${t(strings.serialSilent)}`}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="icon-btn icon-btn--quiet"
                    aria-label={t(strings.refreshPorts)}
                    title={t(strings.refreshPorts)}
                    disabled={detectBusy || phase === 'running'}
                    onClick={loadPorts}
                  >
                    <RefreshIcon size={14} />
                  </button>
                  </span>
                  {detectError ? (
                    <span className="wizard-hint is-warn">
                      {t(strings.detectFailed, { reason: detectError })}
                    </span>
                  ) : null}
                </label>

                <label className="wizard-field">
                  <span className="wizard-label">{t(strings.baudRate)}</span>
                  <select
                    name="baudrate"
                    aria-label={t(strings.baudRate)}
                    value={baud}
                    disabled={transport === 'adb' || phase === 'running'}
                    onChange={(event) => setBaud(event.target.value)}
                  >
                    {BAUD_RATES.map((rate) => (
                      <option key={rate} value={String(rate)}>
                        {String(rate)}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            </section>
          </div>

          <div className="wizard-actions">
            <button
              type="submit"
              className="btn btn--primary wizard-start"
              disabled={!canRun || phase === 'running'}
            >
              <LinkIcon size={14} />
              {phase === 'running' ? t(strings.starting) : t(strings.start)}
            </button>
          </div>
        </form>
      ) : null}

      {phase === 'running' ? (
        <div className="wizard-wait" role="status" aria-live="polite">
          <div className="wizard-wait__head">
            <span className="wizard-wait__dot" aria-hidden />
            <strong className="wizard-wait__title">{waiting.title}</strong>
            <span className="wizard-wait__elapsed">{Math.floor(elapsedMs / 1000)}s</span>
          </div>
          <p className="wizard-wait__detail">{waiting.detail}</p>
          <ol className="wizard-steps">
            {WAIT_STEPS.map((step) => {
              const state =
                step.index < waiting.index
                  ? 'done'
                  : step.index === waiting.index
                    ? 'active'
                    : 'pending';
              return (
                <li key={step.label['zh-Hans']} className={`is-${state}`}>
                  <span className="wizard-steps__dot" aria-hidden />
                  {t(step.label)}
                </li>
              );
            })}
          </ol>
        </div>
      ) : null}
    </section>
  );
}

function WizardOutcome({
  result,
  transport,
  showCapabilityNote,
  copyState,
  onCopy,
  onRetry,
  onAdjust,
  onReset,
  onClose,
}: {
  result: WizardRunResult;
  /** The local hints follow the transport ✓ (a serial sentence is wrong for ADB ✗). */
  transport: Transport;
  /** The ability line explains itself once — the first success only. */
  showCapabilityNote: boolean;
  copyState: 'idle' | 'copied' | 'failed';
  onCopy: (path: string) => void;
  onRetry: () => void;
  onAdjust: () => void;
  onReset: () => void;
  onClose?: () => void;
}): JSX.Element {
  const t = useT();
  if (result.kind !== 'ok') {
    const hints = hintsFor(result.kind, result.hints, transport, t);
    const detail = detailOf(result.message);
    return (
      <div className="wizard-result wizard-result--failed" role="status">
        <h2 className="wizard-result__title">{t(RESULT_TITLE[result.kind])}</h2>
        {detail.length > 0 ? <p className="wizard-failure__detail">{detail}</p> : null}
        {hints.length > 0 ? (
          <div className="wizard-hints">
            <h3>{t(strings.whatToCheck)}</h3>
            <ol>
              {hints.map((hint) => (
                <li key={hint.key}>{hint.text}</li>
              ))}
            </ol>
          </div>
        ) : null}
        <div className="wizard-result__actions">
          <button type="button" className="btn btn--primary" onClick={onRetry}>
            {t(strings.retry)}
          </button>
          <button type="button" className="btn btn--ghost" onClick={onAdjust}>
            {t(strings.adjust)}
          </button>
        </div>
      </div>
    );
  }

  // → **The directory row is a fact about what landed** ✓ — for a board the
  //   application already carries (the built-in profile ✓) nothing was
  //   written ✓ → a path there would point at a place where nothing new
  //   is ✗.
  const wroteSomething = result.packOrigin === 'reused' || result.packOrigin === 'new';

  return (
    <div className="wizard-result wizard-result--ok" role="status">
      <span className="state-chip state-chip--ok">{t(strings.done)}</span>
      <h2 className="wizard-result__title">{t(strings.resultOk)}</h2>

      <p className="wizard-result__summary">
        <strong>{result.greenCount}</strong>
        {' '}
        {t(strings.countAvailable)}
        <span className="wizard-dot" aria-hidden>
          ·
        </span>
        <strong>{result.redCount}</strong>
        {' '}
        {t(strings.countUnavailable)}
      </p>

      {/* → **A count of what** ✓ — said once, the first time the person sees it ✓ */}
      {showCapabilityNote ? <p className="wizard-hint">{t(strings.capabilitiesNote)}</p> : null}

      <p className="wizard-result__id">
        <span className="state-chip state-chip--muted">
          {result.packOrigin === 'matched' ? t(strings.packChipMatched) : t(strings.packChip)}
        </span>
      </p>

      {/* What happened to the pack ✓ — a draft made just now needs no line ✓ */}
      {result.packOrigin === 'matched' ? (
        <p className="wizard-hint">{t(strings.packOriginMatched)}</p>
      ) : result.packOrigin === 'reused' ? (
        <p className="wizard-hint">{t(strings.packOriginReused)}</p>
      ) : null}

      {wroteSomething && result.installedDir !== undefined ? (
        <div className="wizard-installed">
          <span className="wizard-installed__label">{t(strings.packLandedAt)}</span>
          <code>{result.installedDir}</code>
          <button
            type="button"
            className="btn btn--ghost btn--sm"
            onClick={() => {
              if (result.installedDir !== undefined) onCopy(result.installedDir);
            }}
          >
            <CopyIcon size={12} />
            {copyState === 'copied'
              ? t(strings.copied)
              : copyState === 'failed'
                ? t(strings.copyFailed)
                : t(strings.copy)}
          </button>
        </div>
      ) : wroteSomething ? (
        <p className="wizard-hint">{t(strings.noPackLocation)}</p>
      ) : null}

      <div className="wizard-result__actions">
        {/* → **The moment of success** ✓ — the workbench has the default cards
              on it by now ✓ → the primary button goes **there** ✓, exactly
              where the old Done button closed to ✓. */}
        {onClose ? (
          <button type="button" className="btn btn--primary" onClick={onClose}>
            {t(strings.seeReadings)}
          </button>
        ) : null}
        <button
          type="button"
          className={onClose ? 'btn btn--ghost' : 'btn btn--primary'}
          onClick={onReset}
        >
          {t(strings.anotherBoard)}
        </button>
        <button type="button" className="btn btn--ghost" onClick={onAdjust}>
          {t(strings.backToForm)}
        </button>
      </div>
    </div>
  );
}
