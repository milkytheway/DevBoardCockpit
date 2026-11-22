import { StringDecoder } from 'node:string_decoder';
import { basename, join } from 'node:path';
import { Client, type ClientChannel, type SFTPWrapper } from 'ssh2';
import { makeError, AppError, type ErrorCode, type ErrorDetail, type ErrorScope } from '../../shared/errors';
import type { FileEntry } from '../../shared/ipc-contract';
import type { SessionLog } from '../logging/session-log';
import type { ConnectionProfile } from '../profiles/schema';
import { Session, TIMEOUT_EXIT_CODE } from './session';
import { capabilitiesFor, transportDefaults } from './capabilities';
import { readFileSync } from 'node:fs';
import type { ConnectionCapabilities, Connection, ExecOptions, ExecResult } from './connection';
import { connectionScope } from './connection';
import { hostKeyFingerprint, type HostKeyStore } from './host-keys';

/**
 * The SSH transport.
 *
 * **Fact H1**: it uses `ssh2` (on the Node side) and **not** an `ssh.exe`
 * script — a script cannot do password authentication.
 *
 * SSH is in pty mode: the remote side provides a real terminal, echoes by
 * itself and emits ANSI, so the host only forwards the keystrokes (see the
 * two terminal modes of the legacy behaviour).
 */

export function sshCapabilities(): ConnectionCapabilities {
  return transportDefaults('ssh');
}

/**
 * Read the private key file (**read it as content**).
 *
 * If it cannot be read → **raise an error** (not "connect without the
 * private key" → and then fail authentication for no apparent reason ✗).
 */
function readPrivateKey(path: string): Buffer {
  try {
    return readFileSync(path);
  } catch (err) {
    throw makeError('CONN_OPEN_FAILED', `cannot read the private key file ${path}`, {
      detail: { path, cause: err instanceof Error ? err.message : String(err) },
    });
  }
}

export interface SshConnectOptions {
  host: string;
  port: number;
  username?: string;
  /**
   * How long the handshake may take ✓ (in milliseconds ✓).
   *
   * → **The default of ssh2 is 20 seconds** ✓ → the interface says nothing
   *   for 20 seconds ✓ → **it looks like the application is hanging** ✓
   *   (found on 2026-11-21 ✓).
   */
  readyTimeout?: number;
  /** The private key (**content**, not a path — ssh2 wants the key itself ✓) */
  privateKey?: Buffer | string;
  /**
   * **The path of the key** ✓ (the content is the credential ✓ — the path is
   * only a fact about the machine ✓).
   *
   * → It goes into the detail of a failure ✓ (the design record §8 ✓: "the
   *   paths of a private key and of a host" ✓) → an agent that has to look
   *   at the credential needs the path ✓ → **the content of the key never
   *   lands in a detail** ✓.
   */
  keyPath?: string;
  password?: string;
}

/**
 * The shape of the failures ssh2 reports.
 *
 * → ssh2 puts **its own facts** on the error ✓:
 *
 * | Field | What it is |
 * |---|---|
 * | `level` | **which kind of failure** ✓ (`client-socket` ✓ · `client-dns` ✓ · `client-timeout` ✓ · `client-authentication` ✓ · `agent` ✓ · `handshake` ✓) |
 * | `code` | **the code** ✓ — the Node error code of a socket failure ✓ (`ECONNREFUSED` ✓) **or** the DISCONNECT reason ✓ (a **number** ✓) |
 *
 * → The two shapes never mix ✓: a failure **with** a `level` is a **local**
 *   one ✓ (the socket ✓ the handshake ✓ the authentication ✓) → a failure
 *   **without** a `level` but with a **numeric** `code` is a **DISCONNECT** ✓
 *   (the other side sent it ✓ · `node_modules/ssh2/lib/client.js` ✓ the
 *   DISCONNECT handler ✓).
 */
export type SshFailure = Error & { level?: string; code?: string | number };

/**
 * The DISCONNECT reasons ssh2 reports → the code each of them carries.
 *
 * → **The numbers are ssh2's own** ✓ (`node_modules/ssh2/lib/protocol/constants.js` ✓
 *   the table `DISCONNECT_REASON` ✓) → they are **transcribed here** ✓ (the
 *   library is the authority ✓ → this file is the copy ✓).
 * → A DISCONNECT error has **no `level`** ✓ and its `code` **is the reason** ✓.
 *
 * | reason | meaning | code |
 * |---|---|---|
 * | 9 | `HOST_KEY_NOT_VERIFIABLE` | `SSH_HOST_KEY_MISMATCH` |
 * | 13 / 14 | `AUTH_CANCELED_BY_USER` / `NO_MORE_AUTH_METHODS_AVAILABLE` | `SSH_AUTH_REJECTED` |
 * | 10 | `CONNECTION_LOST` | `CONN_CLOSED` |
 * | the rest (1/2/3/4/5/6/7/8/11/12/15) | the protocol layer | `UNCLASSIFIED` |
 */
export const SSH_DISCONNECT_REASON_CODES: Readonly<Record<number, ErrorCode | undefined>> = {
  9: 'SSH_HOST_KEY_MISMATCH',
  13: 'SSH_AUTH_REJECTED',
  14: 'SSH_AUTH_REJECTED',
  10: 'CONN_CLOSED',
};

/**
 * The code a failure of the SSH transport carries.
 *
 * → **Only the facts ssh2 reports** ✓ — the `level` first ✓ · the DISCONNECT
 *   reason second ✓ → **never the message** ✓.
 * → Why not the message ✗: a message is **prose** ✓ → prose is
 *   **translated** ✓ (and the library may reword it ✗) → a sentence like
 *   "All configured authentication methods failed" would have to be
 *   recognized to tell "there was no credential" from "the credential was
 *   refused" ✗ → the two are **different problems** ✓ (measured on
 *   2026-11-21 ✓) → the difference has to come from a **fact** ✓ (the kind of
 *   the credential ✓), never from a wording ✓.
 */
export function classifySshFailure(err: SshFailure, credential: CredentialKind): ErrorCode {
  switch (err.level) {
    case 'client-authentication':
      // → **The host answered** ✓ → the only question left is whether there
      //   was a credential at all ✓.
      return credential === 'none' ? 'SSH_AUTH_NO_CREDENTIAL' : 'SSH_AUTH_REJECTED';
    case 'client-socket':
    case 'client-dns':
      // → **Nothing answered** ✓ (the port is closed ✓ · the name does not
      //   resolve ✓) → the host may come back ✓ → retryable ✓.
      return 'SSH_HOST_UNREACHABLE';
    case 'client-timeout':
      return 'CONN_TIMEOUT';
    case 'agent':
    case 'handshake':
      // → The tool reported something **this software does not classify** ✓
      //   → `UNCLASSIFIED` ✓ (not `INTERNAL` ✓ — that one means "not an
      //   AppError" ✓ and would throw away the only handle the agent has ✗).
      return 'UNCLASSIFIED';
    default:
      break;
  }
  // → **No level** ✓ → the failure is a **DISCONNECT** ✓ → ssh2 puts the
  //   reason into `err.code` ✓ **as a number** ✓.
  if (typeof err.code === 'number') {
    return SSH_DISCONNECT_REASON_CODES[err.code] ?? 'UNCLASSIFIED';
  }
  return 'UNCLASSIFIED';
}

/**
 * **The failure has to say which problem it is** ✓.
 *
 * → **"cannot reach the SSH host"** for *every* failure ✓ sends the user
 *   looking for a network problem that does not exist ✓ — the board
 *   answered ✓ and refused the credential ✓ (measured on 2026-11-21 ✓:
 *   "All configured authentication methods failed" ✓ became "cannot reach
 *   the SSH host" ✓).
 * → The failures are **different problems** ✓ and each of them has **its own
 *   code** ✓ (the design record §3.3 ✓) — the code is what an agent
 *   branches on ✓ · the sentence is what an engineer reads ✓.
 *
 * | What happened | What it means | What the fix is |
 * |---|---|---|
 * | the host did not answer | the address is wrong or the board is off | the address ✓ |
 * | the host answered and refused the credential | the key is not the credential of this host | the credential ✓ |
 * | there was no credential at all | the profile has no key and no password | the credential ✓ |
 */
export function sshOpenError(
  err: SshFailure,
  opts: SshConnectOptions,
  credential: CredentialKind,
  /** What the failure is about ✓ (the board ✓ — the merge key of the pop-up ✓) */
  scope?: ErrorScope,
): AppError {
  // → **An error that is already classified stays as it is** ✓ — the host key
  //   mismatch is built by us ✓ (both fingerprints are only in hand there ✓)
  //   → a second classification would drop it onto `UNCLASSIFIED` ✗.
  if (err instanceof AppError) return err;

  const code = classifySshFailure(err, credential);
  const raw = err.message;
  const detail: ErrorDetail = {
    source: 'ssh',
    host: opts.host,
    port: opts.port,
    target: `${opts.host}:${opts.port}`,
    // → **The facts ssh2 reported** ✓ — never the prose ✓.
    level: err.level,
    // → The code the tool reported ✓ — the Node error code of a socket
    //   failure ✓ or the DISCONNECT reason ✓ → when the tool reported none
    //   ✓ the level is the only code there is ✓.
    rawCode: err.code ?? err.level,
    // → **The message of the tool, verbatim** ✓ — it is paraphrased nowhere ✓.
    raw,
    // → **The kind** of the credential ✓ — **not the credential itself** ✓
    //   (the password and the key never land in a detail ✓).
    credential,
    // → **The path of the key** ✓ — a fact about the machine ✓ → an agent
    //   that has to look at the credential needs it ✓ (the content never
    //   lands here ✓).
    ...(opts.keyPath === undefined ? {} : { keyPath: opts.keyPath }),
  };
  return makeError(code, sshFailureMessage(code, opts, raw), {
    detail,
    ...(scope === undefined ? {} : { scope }),
  });
}

/**
 * The error for a host whose key is not the one this machine knows.
 *
 * → **This is our own judgement** ✓ — ssh2 has **no known_hosts check** ✓
 *   (the `hostVerifier` is a callback we write ✓) → nobody else can report
 *   this ✓ → the error has to be built **where the refusal happens** ✓
 *   (there, and only there, **both fingerprints are in hand** ✓).
 * → Why there and not when an error of the library arrives ✗: the library
 *   knows only that the **handshake** failed ✗ → it does not know **which
 *   key** was offered ✗ → the agent would get "the handshake failed" instead
 *   of "the host presented key X and you know key Y" ✗.
 */
export function sshHostKeyMismatchError(
  opts: Pick<SshConnectOptions, 'host' | 'port'>,
  known: string,
  offered: string,
  raw: string,
  /** What the failure is about ✓ (the board ✓ — the merge key of the pop-up ✓) */
  scope?: ErrorScope,
): AppError {
  const detail: ErrorDetail = {
    source: 'ssh',
    host: opts.host,
    port: opts.port,
    target: `${opts.host}:${opts.port}`,
    // → **The fingerprint this machine knows** ✓ and **the one the host
    //   presented** ✓ — both in the representation of the store ✓ (base64 ✓)
    //   → they can be compared ✓.
    known,
    offered,
    // → **The key of the host, verbatim** ✓ — the tool handed it over as
    //   bytes ✓ → the text of those bytes is what it said ✓.
    raw,
  };
  return makeError(
    'SSH_HOST_KEY_MISMATCH',
    sshFailureMessage('SSH_HOST_KEY_MISMATCH', opts, raw),
    { detail, ...(scope === undefined ? {} : { scope }) },
  );
}

/**
 * The one sentence that says what happened ✓.
 *
 * → **English** ✓ · a **technical fact** ✓ · it names the **host and the
 *   port** ✓ (an engineer reads it ✓ · an agent copies it ✓).
 */
function sshFailureMessage(code: ErrorCode, opts: SshConnectOptions, raw: string): string {
  const host = `${opts.host}:${opts.port}`;
  switch (code) {
    case 'SSH_AUTH_NO_CREDENTIAL':
      return `the SSH host ${host} answered but there is no credential for it — the profile names no key and no password`;
    case 'SSH_AUTH_REJECTED':
      return `the SSH host ${host} answered but refused the credential — the key is not the credential of this host`;
    case 'SSH_HOST_UNREACHABLE':
      return `cannot reach the SSH host ${host}`;
    case 'CONN_TIMEOUT':
      return `the SSH host ${host} did not answer within the handshake timeout`;
    case 'CONN_CLOSED':
      return `the SSH host ${host} closed the connection`;
    case 'SSH_HOST_KEY_MISMATCH':
      return `the key of the SSH host ${host} is not the one this machine knows — somebody may be in the middle (or the machine was replaced)`;
    default:
      // → **The words of the tool** ✓ — the software does not paraphrase them ✗.
      return `the SSH connection to ${host} failed — the tool reported: ${raw}`;
  }
}

/** Which credential the connection carries ✓ */
export type CredentialKind = 'none' | 'key' | 'password';

/** Parse the connection parameters from the profile. A missing host raises an error right away — when the connection fails it has to name the host. */
export function sshArgs(profile: ConnectionProfile): SshConnectOptions {
  const host = profile.options['host'];
  if (typeof host !== 'string' || host.length === 0) {
    throw makeError('IPC_INVALID_PAYLOAD', "the SSH connection has no 'host'", {
      // → `source` names **the layer** ✓ (the contract's `DetailSource` ✓) —
      //   it used to hold the **id of the profile** ✗ → that is a **different
      //   fact** ✓ → it has its own key ✓ (`profileId` ✓).
      detail: { source: 'connection', profileId: profile.id, field: 'host' },
    });
  }
  const port = Number(profile.options['port'] ?? 22);
  const username = profile.options['username'];
  const keyFilename = profile.options['key_filename'];
  const password = profile.options['password'];

  return {
    host,
    port,
    // **Without this the SSH handshake waits 20 seconds** ✓ (the default of
    // ssh2 ✓) → the interface says nothing for 20 seconds ✓ → **it looks like
    // the application is hanging** ✓ (found on 2026-11-21 ✓).
    readyTimeout: 8000,
    ...(typeof username === 'string' ? { username } : {}),
    ...(typeof password === 'string' ? { password } : {}),
    // **The private key has to be read as content (Buffer), a path is not
    // enough** — the `privateKey` of ssh2 takes **the key itself**; given a
    // path it tries to parse the path as key content
    // → "Unsupported key format" (hit in a real-device test on 2026-11-15).
    ...(typeof keyFilename === 'string'
      ? { privateKey: readPrivateKey(keyFilename), keyPath: keyFilename }
      : {}),
  };
}

export interface SshConnectionOptions {
  /** Inject the ssh2 client, used by tests */
  clientFactory?: (opts: SshConnectOptions) => Client;
  /**
   * **The keys of the hosts we have already seen** ✓ (trust on first use ✓).
   *
   * → Without it a successful authentication would prove **"the credential
   *   was accepted"** ✓ but not **"the other side is the board"** ✓ → on a
   *   shared network somebody could take the place of the board ✗.
   */
  hostKeys?: HostKeyStore;
}

/**
 * **Does this key authenticate at this host?** ✓
 *
 * → The criterion is the handshake itself ✓ — "the host answered **and**
 *   accepted the key" ✓.
 * → **A refusal is not an error** ✓ — it is the answer "this key is not the
 *   credential of this host" ✓ (the search goes on ✓).
 * → **The host that does not answer is not a refusal** ✓ — it is the answer
 *   "there is nothing there" ✓ (the same false ✓).
 */
export async function sshAuthenticates(
  target: { host: string; port: number; username: string },
  privateKey: Buffer,
): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    const client = new Client();
    let settled = false;
    const done = (answer: boolean): void => {
      if (settled) return;
      settled = true;
      client.end();
      resolve(answer);
    };
    client.once('ready', () => done(true));
    client.once('error', () => done(false));
    try {
      client.connect({ ...target, privateKey, readyTimeout: 6000 });
    } catch {
      done(false);
    }
  });
}

/**
 * One entry of an sftp readdir reply.
 *
 * The type ssh2 hands over is `FileEntryWithStats` (attrs always carries a
 * pile of methods), but a real server does not necessarily provide all of
 * them — here only the three fields we actually use are declared, and the
 * missing ones are treated as "unobtainable" instead of being faked.
 */
interface SftpDirEntry {
  filename: string;
  longname?: string;
  attrs?: {
    /** POSIX mode: the high bits are the file type bits */
    mode?: number;
    size?: number;
    /** **Seconds**, not milliseconds */
    mtime?: number;
  };
}

/**
 * One sftp entry → the `FileEntry` of the contract.
 *
 * **The sizeBytes of a directory is null** (what cannot be read is not 0 —
 * Fact G2): the 4096 that `ls -la` shows for a directory is the number of
 * blocks the file system allocated to it, not its "size", and showing it as
 * a file size is a lie.
 */
function toFileEntry(entry: SftpDirEntry, remotePath: string): FileEntry {
  const attrs = entry.attrs ?? {};
  const mode = typeof attrs.mode === 'number' ? attrs.mode : undefined;

  // Directory detection: the high bits of the POSIX mode are the file type
  // bits (0o170000), 0o040000 = directory. When the mode is unobtainable
  // (absent or 0 — 0 is not the mode of any legal file type) fall back to the
  // first character of longname, which is the notation of ls -l (d
  // directory / - file / l symlink).
  const isDirectory =
    mode !== undefined && mode > 0
      ? (mode & 0o170000) === 0o040000
      : (entry.longname ?? '').charAt(0) === 'd';

  // The mtime of sftp is in **seconds** (not milliseconds) — treating it as
  // milliseconds is off by a factor of a thousand.
  // An mtime of 0 means "the server gave no timestamp", not 1970: showing it
  // as 1970 is a lie, so it is reported as null, the "unobtainable" case
  // (the same principle as sizeBytes, Fact G2).
  const mtime = typeof attrs.mtime === 'number' && Number.isFinite(attrs.mtime) ? attrs.mtime : undefined;
  const modifiedAt = mtime !== undefined && mtime > 0 ? new Date(mtime * 1000).toISOString() : null;

  const size = typeof attrs.size === 'number' ? attrs.size : null;

  return {
    name: entry.filename,
    // Strip the trailing slash of remotePath before appending, so that it does not become `/root//a.txt`
    path: `${remotePath.replace(/\/+$/, '')}/${entry.filename}`,
    isDirectory,
    sizeBytes: isDirectory ? null : size,
    modifiedAt,
  };
}

export class SshConnection implements Connection {
  readonly id: string;
  readonly transport = 'ssh' as const;

  private client: Client | undefined;
  private readonly opts: SshConnectOptions;
  /** **Which credential this connection carries** ✓ (the failure names it ✓) */
  private readonly credential: CredentialKind;
  /** The most recent link error. Lets the layers above check the connection health */
  lastError: Error | undefined;

  constructor(
    private readonly profile: ConnectionProfile,
    private readonly log: SessionLog,
    private readonly options: SshConnectionOptions = {},
  ) {
    this.id = profile.id;
    this.opts = sshArgs(profile);
    this.credential =
      this.opts.privateKey !== undefined
        ? 'key'
        : this.opts.password !== undefined
          ? 'password'
          : 'none';
  }

  capabilities(): ConnectionCapabilities {
    // **profile aware** — not a transport constant (see the notes in `capabilities.ts`).
    return capabilitiesFor(this.profile);
  }

  async open(): Promise<void> {
    const client = this.options.clientFactory
      ? this.options.clientFactory(this.opts)
      : new Client();

    await new Promise<void>((resolve, reject) => {
      const onReady = (): void => {
        resolve();
      };
      /**
       * **The refusal of the host key is judged by us** ✓ → the error is built
       * **while both fingerprints are in hand** ✓ → it is kept here too ✓ (so
       * that the error handler can prefer it over the error of the library ✓ —
       * the library only knows that the handshake failed ✗ → it does not know
       * **which key** ✗).
       */
      let hostKeyMismatch: AppError | undefined;
      const onError = (err: SshFailure): void => {
        // An error after the connection was established (the link dropped)
        // also has to be handled — an 'error' event without a listener turns
        // into an uncaught exception and takes the main process down.
        if (this.client) {
          this.lastError = err;
        } else {
          reject(
            hostKeyMismatch ?? sshOpenError(err, this.opts, this.credential, connectionScope(this.profile)),
          );
        }
      };
      client.once('ready', onReady);
      // A resident listener: it is not removed after the handshake
      client.on('error', onError);
      // → **The key of the other side is checked** ✓ (trust on first use ✓)
      //   → a host whose key changed is **refused** ✓ (somebody is in the
      //   middle ✓ — found on 2026-11-21 ✓).
      const connectOptions: SshConnectOptions & { hostVerifier?: (key: Buffer) => boolean } = {
        ...this.opts,
      };
      if (this.options.hostKeys !== undefined) {
        const store = this.options.hostKeys;
        connectOptions.hostVerifier = (key: Buffer): boolean => {
          const given = hostKeyFingerprint(key);
          const known = store.known(this.opts.host, this.opts.port);
          if (known === undefined) {
            store.remember(this.opts.host, this.opts.port, given);
            return true;
          }
          if (known === given) return true;
          // → **The refusal** ✓ → **both fingerprints are in hand** ✓ → the
          //   error is built **right here** ✓ (waiting for an error event of
          //   the library ✗ → the library has no known_hosts check ✗ → its
          //   error would only say "the handshake failed" ✗).
          const mismatch = sshHostKeyMismatchError(
            this.opts,
            known,
            given,
            key.toString('utf8'),
            connectionScope(this.profile),
          );
          hostKeyMismatch = mismatch;
          // → **The throw reaches the caller as the connect error** ✓ — ssh2
          //   catches what the verifier throws ✓ and emits it as the 'error'
          //   event ✓ (`node_modules/ssh2/lib/client.js` ✓ the socket data
          //   handler ✓) → the connection fails with **our** code ✓ and not
          //   with "the handshake failed" ✗.
          throw mismatch;
        };
      }
      client.connect(connectOptions);
    });

    this.client = client;
  }

  async close(): Promise<void> {
    this.client?.end();
    this.client = undefined;
  }

  async exec(command: string, opts?: ExecOptions): Promise<ExecResult> {
    if (!this.client) {
      throw makeError('CONN_CLOSED', 'the SSH connection is not open', { detail: { id: this.id } });
    }
    const timeoutMs = opts?.timeoutMs ?? 30_000;
    const startedAt = Date.now();

    return new Promise<ExecResult>((resolve, reject) => {
      let stdout = '';
      let stderr = '';
      let timedOut = false;
      let cancelled = false;
      let settled = false;
      let stream: ClientChannel | undefined;

      // **Reassembly across chunks** (constraint G15 / risk RF-3):
      // a Chinese character may be split across two chunks, and
      // `Buffer.toString('utf8')` decodes each chunk independently — that
      // yields two U+FFFD and silently corrupts valid content. Serial
      // (serial.ts) and ADB (adb.ts) both use StringDecoder, so SSH has to
      // as well.
      const stdoutDecoder = new StringDecoder('utf8');
      const stderrDecoder = new StringDecoder('utf8');

      /** Settle once. Repeated calls have no effect — a timeout and a close may arrive at the same time */
      const settle = (code: number | null): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        opts?.signal?.removeEventListener('abort', onAbort);
        // Flush the tail: the tail of the last chunk may still be sitting in the decoder
        stdout += stdoutDecoder.end();
        stderr += stderrDecoder.end();
        resolve({
          exitCode: timedOut ? TIMEOUT_EXIT_CODE : code,
          stdout,
          stderr,
          durationMs: Date.now() - startedAt,
          timedOut,
          ...(cancelled ? { cancelled: true } : {}),
        });
      };

      /**
       * A timeout **closes only that one channel**, it does not tear down
       * the whole connection.
       *
       * This used to call `this.client.end()` — that closes **all** channels
       * of that client: the interactive terminal the user is using drops
       * immediately, while the connection is already dead and still treated
       * as "open" (`this.client` is not cleared), so every later command
       * goes to a dead connection.
       */
      const timer = setTimeout(() => {
        timedOut = true;
        try {
          stream?.close();
        } catch {
          // The channel is already closed, never mind
        }
        // A timeout has to **settle by itself**: if the remote side does not
        // close the channel, this Promise never settles on the close event
        // alone and the caller hangs forever.
        settle(TIMEOUT_EXIT_CODE);
      }, timeoutMs);

      // ── Cancellation: **close that one channel** ──
      // → Same as the timeout (close only the channel, do not tear down the
      //   whole connection ✓ — otherwise the user's interactive terminal
      //   would drop immediately ✗)
      const onAbort = (): void => {
        if (settled) return;
        cancelled = true;
        try {
          stream?.close();
        } catch {
          // The channel is already closed, never mind
        }
        // **Settle by itself**: if the remote side does not close the channel, this Promise never settles ✗
        settle(null);
      };
      if (opts?.signal !== undefined) {
        if (opts.signal.aborted) onAbort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
      }

      this.client!.exec(command, (err, ch) => {
        if (err) {
          clearTimeout(timer);
          opts?.signal?.removeEventListener('abort', onAbort);
          reject(makeError('CONN_OPEN_FAILED', `SSH execution failed: ${err.message}`, {
            detail: { host: this.opts.host, cause: err.message },
          }));
          return;
        }
        stream = ch;
        stream.on('data', (d: Buffer) => { stdout += stdoutDecoder.write(d); });
        stream.stderr.on('data', (d: Buffer) => { stderr += stderrDecoder.write(d); });
        stream.on('close', (code: number | null) => settle(code));
      });
    });
  }

  /**
   * Download: goes through ssh2's sftp.
   *
   * **Not** a remote `pull` command — the remote shell has no such command.
   */
  async pull(remotePath: string, localPath: string): Promise<void> {
    const sftp = await this.openSftp();
    try {
      await new Promise<void>((resolve, reject) => {
        sftp.fastGet(remotePath, localPath, (err) => {
          if (err) {
            reject(makeError('FILE_TRANSFER_FAILED', `download failed: ${remotePath}`, {
              detail: { remotePath, localPath, cause: err.message },
            }));
            return;
          }
          resolve();
        });
      });
    } finally {
      // It has to be closed on failure too — otherwise every failure leaks one sftp channel
      sftp.end();
    }
  }

  /**
   * Upload: goes through ssh2's sftp.
   *
   * `remotePath` is a **directory** (the unified semantics, see
   * `connection.ts`) — `fastPut` wants a full file path, so the basename is
   * appended here.
   */
  async push(localPath: string, remotePath: string): Promise<void> {
    const target = join(remotePath, basename(localPath));
    const sftp = await this.openSftp();
    try {
      await new Promise<void>((resolve, reject) => {
        sftp.fastPut(localPath, target, (err) => {
          if (err) {
            reject(makeError('FILE_TRANSFER_FAILED', `upload failed: ${localPath}`, {
              detail: { localPath, remotePath, target, cause: err.message },
            }));
            return;
          }
          resolve();
        });
      });
    } finally {
      sftp.end();
    }
  }

  /**
   * List a remote directory.
   *
   * **It goes through the `sftp` of ssh2** (Task 9, Step 3 of the original
   * implementation plan: "adb uses `adb shell ls -la`, ssh uses the `sftp`
   * of ssh2") — **not** by running a remote `ls`.
   * That is the way of the adb line; SSH has an sftp channel here, so use it.
   */
  async list(remotePath: string): Promise<FileEntry[]> {
    const sftp = await this.openSftp();
    try {
      const entries = await new Promise<SftpDirEntry[]>((resolve, reject) => {
        sftp.readdir(remotePath, (err, list) => {
          if (err) {
            reject(makeError('FILE_TRANSFER_FAILED', `listing the directory failed: ${remotePath}`, {
              detail: { remotePath, cause: err.message },
            }));
            return;
          }
          resolve(list);
        });
      });
      return entries.map((entry) => toFileEntry(entry, remotePath));
    } finally {
      // Close it when done (the same as pull / push). **It has to be closed
      // on failure too** — the sftp channel hangs off the connection, and one
      // leak keeps it occupied forever.
      sftp.end();
    }
  }

  /** Open one sftp channel */
  private openSftp(): Promise<SFTPWrapper> {
    return new Promise((resolve, reject) => {
      if (!this.client) {
        reject(makeError('CONN_CLOSED', 'the SSH connection is not open'));
        return;
      }
      this.client.sftp((err, sftp) => {
        if (err) {
          reject(makeError('FILE_TRANSFER_FAILED', `opening sftp failed: ${err.message}`, {
            detail: { host: this.opts.host, cause: err.message },
          }));
          return;
        }
        resolve(sftp);
      });
    });
  }

  async openSession(opts?: { cols?: number; rows?: number }): Promise<Session> {
    if (!this.client) {
      throw makeError('CONN_CLOSED', 'the SSH connection is not open', { detail: { id: this.id } });
    }
    // The shell() of ssh2 is **asynchronous**: the channel only arrives after
    // one round trip. Checking the channel synchronously is bound to yield
    // undefined — the SSH terminal would not come up.
    const channel = await this.openShell(opts?.cols ?? 80, opts?.rows ?? 24);
    return new SshSession(channel, this.log);
  }

  /** Open one shell channel */
  private openShell(cols: number, rows: number): Promise<ClientChannel> {
    return new Promise((resolve, reject) => {
      this.client!.shell({ term: 'xterm-256color', cols, rows }, (err, ch) => {
        if (err) {
          reject(makeError('CONN_OPEN_FAILED', `opening the SSH shell failed: ${err.message}`, {
            detail: { host: this.opts.host, cause: err.message },
          }));
          return;
        }
        resolve(ch);
      });
    });
  }

}

/** The interactive session of SSH. The remote side echoes by itself and emits ANSI, the host only forwards the keystrokes */
class SshSession extends Session {
  /**
   * Reassemble multi-byte characters across chunks (constraint G15 / risk
   * RF-3).
   *
   * It hangs off the session instance — one decoder per session, otherwise
   * two terminals each receive their own bytes and cannot piece together one
   * complete character.
   */
  private readonly decoder = new StringDecoder('utf8');
  private readonly dataCbs: ((chunk: string) => void)[] = [];
  /** Only one data listener is attached to the channel: decoder.write may be called only once per chunk */
  private listening = false;

  constructor(
    private readonly channel: ClientChannel,
    log: SessionLog,
  ) {
    super(log);
  }

  readonly exitCode: number | null = null;

  write(data: string): void {
    this.channel.write(data);
  }

  onData(cb: (chunk: string) => void): void {
    this.dataCbs.push(cb);
    if (this.listening) return;
    this.listening = true;
    this.channel.on('data', (d: Buffer) => {
      const chunk = this.decoder.write(d);
      // An empty string = this chunk carried only half a character, wait for
      // the next one. Handing it out as is would turn the half character into
      // a U+FFFD.
      if (chunk.length === 0) return;
      for (const c of this.dataCbs) c(chunk);
    });
  }

  resize(cols: number, rows: number): void {
    this.channel.setWindow(rows, cols, 0, 0);
  }

  /**
   * The remote shell exited on its own → report it.
   *
   * Without it, after the user types `exit` the interface keeps the tab and
   * further typing goes into a **dead** channel — "the board went offline
   * and the interface does not know".
   */
  onExit(cb: (exitCode: number | null) => void): void {
    this.channel.on('close', (code: number | null) => cb(code));
  }

  close(): void {
    // Flush the tail: the remote side may have sent only half a character
    // before the link dropped, and that half character has to be shown as a
    // replacement character, it must not be dropped silently (losing half of
    // it makes the screen content easier to misjudge than showing a blank).
    const tail = this.decoder.end();
    if (tail.length > 0) {
      for (const c of this.dataCbs) c(tail);
    }
    this.channel.close();
  }
}
