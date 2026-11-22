import type { ErrorCode } from '../../shared/errors';
import type { Localised } from './i18n';

/**
 * The wording of every error code, in both languages.
 *
 * ── Why the wording lives in the renderer and not in `src/shared/` ──
 *
 * → The **code table** is the contract ✓ (`src/shared/errors.ts` ✓ · the
 *   agent's handle ✓ · frozen by a snapshot test ✓) → the **wording** is the
 *   interface's ✓ (the renderer draws ✓ · the main process does not talk to
 *   the user ✓) → so the wording is a **renderer** file ✓ and the main
 *   process never loads it ✓.
 * → **One table** ✓ — "a second source of wording" is an anti-goal of the
 *   design record (§1 ✓) → the pop-up ✓ the log page ✓ and the activity log
 *   all read this one ✓.
 *
 * ── What a line may say, and what it may not ──
 *
 * → **It names the fact and stops there** ✓ — the error model deliberately
 *   offers **no next step** ✓ (the design record §1 lists "no next step for
 *   the error model" among its non-goals ✓) → a line that says "check the
 *   cable and try again" is **a diagnosis this software is not allowed to
 *   make** ✓ (the software transcribes what the tool reported ✓ · it does
 *   not infer a cause ✓) → so every line here ends at the fact ✓.
 * → The **parameters** (the host, the port, the path) are **not** in this
 *   table ✓ — they are in the `message` of the envelope ✓ (the layer that
 *   knows them writes them ✓) → the pop-up shows the two side by side ✓.
 */

/**
 * Every code, one line each.
 *
 * → `satisfies` makes the **compiler** hold the table to the code list ✓ →
 *   a code without a line is a build error ✓ and a line without a code is a
 *   build error too ✓ — both directions ✓ → the table cannot drift away
 *   from the contract ✓ (the runtime test says the same thing ✓ because a
 *   compiler is not the only thing that reads a table ✓).
 */
const ENTRIES = {
  /* ── the codes that already existed (their names are frozen) ── */
  CONN_OPEN_FAILED: {
    'zh-Hans': '连接未能打开。',
    en: 'The connection could not be opened.',
  },
  CONN_CLOSED: {
    'zh-Hans': '连接已关闭。',
    en: 'The connection was closed.',
  },
  CONN_TIMEOUT: {
    'zh-Hans': '连接超时。',
    en: 'The connection timed out.',
  },
  CONN_BUSY: {
    'zh-Hans': '连接忙：另一条命令仍在运行。',
    en: 'The connection was busy: another command was still running.',
  },
  PORT_BUSY: {
    'zh-Hans': '端口被另一个程序占用。',
    en: 'The port is in use by another program.',
  },
  TERM_NOT_FOUND: {
    'zh-Hans': '未找到该终端会话。',
    en: 'The terminal session was not found.',
  },
  FILE_TRANSFER_FAILED: {
    'zh-Hans': '文件传输未完成。',
    en: 'The file transfer did not finish.',
  },
  PACK_INVALID: {
    'zh-Hans': '板型包无效。',
    en: 'The board pack is not valid.',
  },
  IPC_INVALID_PAYLOAD: {
    'zh-Hans': '请求数据无效。',
    en: 'The request payload is not valid.',
  },
  INTERNAL: {
    'zh-Hans': '发生了内部错误。',
    en: 'An internal failure occurred.',
  },
  /* ── the names the contract uses (spec/01 §2.1.1 ✓ · `denied` is the
       action reason of spec/04 §4.1 ✓ — two tables, do not mix them ✓) ── */
  not_found: {
    'zh-Hans': '请求的对象不存在。',
    en: 'The requested object does not exist.',
  },
  denied: {
    'zh-Hans': '操作被拒绝。',
    en: 'The operation was denied.',
  },
  timeout: {
    'zh-Hans': '操作超过了时限。',
    en: 'The operation passed its deadline.',
  },
  device_absent: {
    'zh-Hans': '设备当前不在。',
    en: 'The device is not present.',
  },
  /* ── SSH ── */
  SSH_AUTH_NO_CREDENTIAL: {
    'zh-Hans': '主机已应答，但连接配置里既没有私钥也没有密码。',
    en: 'The host answered, but the profile holds neither a key nor a password.',
  },
  SSH_AUTH_REJECTED: {
    'zh-Hans': '主机拒绝了该凭据。',
    en: 'The host refused the credential.',
  },
  SSH_HOST_UNREACHABLE: {
    'zh-Hans': '主机不可达。',
    en: 'The host is unreachable.',
  },
  SSH_HOST_KEY_MISMATCH: {
    'zh-Hans': '主机密钥与本机记录的不一致。',
    en: 'The host key does not match the one this machine recorded.',
  },
  /* ── ADB ── */
  ADB_TOOL_MISSING: {
    'zh-Hans': '找不到 adb 工具，或它无法运行。',
    en: 'The adb tool is missing or does not run.',
  },
  ADB_DEVICE_OFFLINE: {
    'zh-Hans': 'ADB 设备处于离线状态。',
    en: 'The ADB device is offline.',
  },
  ADB_DEVICE_UNAUTHORIZED: {
    'zh-Hans': 'ADB 设备未授权本机。',
    en: 'The ADB device has not authorized this computer.',
  },
  /* ── serial ── */
  SERIAL_PORT_NOT_FOUND: {
    'zh-Hans': '串口不存在。',
    en: 'The serial port does not exist.',
  },
  /* ── "the tool reported something this software does not classify" ── */
  UNCLASSIFIED: {
    'zh-Hans': '工具报告了一个本软件未归类的失败。',
    en: 'The tool reported a failure this software does not classify.',
  },
} satisfies Readonly<Record<ErrorCode, Localised>>;

/** The wording table — the one source in the renderer. */
export const ERROR_TEXT: Readonly<Record<ErrorCode, Localised>> = ENTRIES;

/**
 * The line for a code this build does not know.
 *
 * → A code that is not in the table is **a code from somewhere else** ✓ (a
 *   newer main process ✓ · a hand-written call ✓) → the table must not
 *   answer with nothing ✓ — the pop-up would render an empty box ✓ → a
 *   generic line that still names the fact ✓.
 */
const GENERIC: Localised = {
  'zh-Hans': '发生了一个未知的失败。',
  en: 'An unknown failure occurred.',
};

/**
 * The table, indexed by an arbitrary string.
 *
 * → The lookup has to survive a code that is **not** in the table ✓ (the
 *   type of the parameter says it is ✓ · the value that arrives says
 *   otherwise ✓ — the boundary is the outside ✓) → so the index is a
 *   string and the miss is a normal outcome ✓ and not a type error ✓.
 */
const TABLE: Readonly<Record<string, Localised>> = ENTRIES;

/**
 * The line for a code.
 *
 * → **Never `undefined`** ✓ — the caller draws it ✓ → a missing entry is a
 *   defect ✓ and it must not become an empty pop-up ✓.
 */
export function errorText(code: ErrorCode): Localised {
  const entry: Localised | undefined = TABLE[code];
  return entry ?? GENERIC;
}
