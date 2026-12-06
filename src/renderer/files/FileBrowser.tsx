import { useCallback, useEffect, useRef, useState } from 'react';
import type { AppErrorPayload } from '../../shared/errors';
import { envelopeOf } from '../shell/error-envelope';
import { errorText } from '../shell/error-text';
import type { ConnectionCapabilities, TransportKind } from '../../shared/ipc-contract';
import { useT, type Localised } from '../shell/i18n';

/**
 * The dual-tree file browser.
 *
 * The interaction follows the predecessor project: **keep the interaction
 * design, rewrite the implementation** — a dual tree, lazy loading, a target
 * selector and arrow transfers:
 *
 * ```
 *   local                       remote
 *  ┌──────────┐  ↑upload  ↓download ┌──────────┐
 *  │  file tree│                │  file tree│
 *  └──────────┘                └──────────┘
 * ```
 *
 * **The remote tree is lazy**: a directory has to be asked of the host, and
 * that must not happen while rendering. The listing is fetched when the user
 * asks for it.
 *
 * **A serial line has no file channel** (device fact S7): when
 * `capabilities.files === false`, neither arrow is offered and a single line of
 * explanation is left instead — without an entry point the user learns that
 * this line does not support it, instead of thinking the feature is broken.
 */

/** The wording of the browser, in both languages. */
const strings = {
  noFileChannel: {
    'zh-Hans': '文件传输不可用',
    en: 'File transfer unavailable',
  },
  // → **"unavailable" said that it is not there ✗ — not why ✗** → a serial line
  //   does one thing at a time (device fact S7 ✓) → the page names the
  //   reason ✓ and says what to use instead ✓.
  noFileChannelSerial: {
    'zh-Hans': '串口同一时间只能做一件事，不能传文件 —— 请用 ADB 或 SSH 连接',
    en: 'A serial port can do one thing at a time — files cannot be transferred over it. Connect with ADB or SSH.',
  },
  local: { 'zh-Hans': '本地', en: 'Local' },
  chooseFile: { 'zh-Hans': '选择文件', en: 'Choose file' },
  noneSelected: { 'zh-Hans': '还没有选择文件', en: 'No file chosen yet' },
  upload: { 'zh-Hans': '上传', en: 'Upload' },
  uploadTo: { 'zh-Hans': '上传到 {dir}', en: 'Upload to {dir}' },
  download: { 'zh-Hans': '下载', en: 'Download' },
  up: { 'zh-Hans': '上一级', en: 'One level up' },
  refresh: { 'zh-Hans': '刷新', en: 'Refresh' },
  listing: { 'zh-Hans': '正在列出 {path}…', en: 'Listing {path}…' },
  emptyDir: { 'zh-Hans': '这个目录是空的', en: 'This directory is empty.' },
  // → **One failure, one surface** ✓ — the pop-up says *what* happened ✓ →
  //   this line is the **locator**: which listing failed ✓ and where the
  //   reason lives ✓ (the localised wording of the code ✓ — never the raw
  //   English of the tool ✗).
  listFailed: { 'zh-Hans': '无法列出 {path} —— {reason}', en: 'Could not list {path} — {reason}' },
  reasonInDialog: { 'zh-Hans': '原因见弹窗', en: 'The reason is in the dialog box.' },
} satisfies Record<string, Localised>;

/** One entry of a remote directory (the same shape as `FileEntry` in `shared/ipc-contract`) */
export interface RemoteEntry {
  name: string;
  path: string;
  isDirectory: boolean;
  sizeBytes: number | null;
  modifiedAt: string | null;
}

export interface FileBrowserProps {
  connectionId: string;
  capabilities: ConnectionCapabilities;
  /**
   * Which transport carries this connection ✓ — the serial reason needs it ✓
   * (the capability bit says *that* it cannot, the transport says *why* ✓).
   */
  transport?: TransportKind;
  /** Upload: a local file → the remote directory */
  onPush: (file: File, remotePath: string) => void;
  /** Download: remote → local */
  onPull: (connectionId: string, remotePath: string) => void;
  /** Lists a remote directory. The host runs the transfer */
  listRemote: (connectionId: string, remotePath: string) => Promise<RemoteEntry[]>;
  /**
   * **The one exit** ✓ — the failure of a listing is reported there ✓ (the
   * inline text below says *where* it happened ✓ · the exit says *what* it
   * was ✓ — the code ✓ · the log ✓ · the activity log ✓).
   */
  onError?: (envelope: AppErrorPayload) => void;
  /** The current remote directory; the root by default */
  remotePath?: string;
}

/**
 * The parent directory.
 *
 * A remote path is normally POSIX (`/root/sub`), but a **local target** gives
 * a Windows path (`C:\Users\me`) — so both separators have to be recognised.
 */
export function parentPath(path: string): string {
  const m = /^(.*?)[\\/][^\\/]+[\\/]*$/.exec(path);
  if (!m) return path;
  // m[1] empty = the path sits directly under the root (`/.cache`) → the parent is the root
  if (m[1] === '') return '/';
  // A Windows drive root (`C:\Users` → `C:\`)
  if (/^[A-Za-z]:$/.test(m[1])) return `${m[1]}\\`;
  return m[1];
}

export function FileBrowser({
  connectionId,
  capabilities,
  transport,
  onPush,
  onPull,
  listRemote,
  onError,
  remotePath = '/',
}: FileBrowserProps): JSX.Element {
  const [remote, setRemote] = useState<RemoteEntry[]>([]);
  const [selectedRemote, setSelectedRemote] = useState<RemoteEntry | null>(null);
  const [selectedLocal, setSelectedLocal] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /**
   * The remote directory the browser is in.
   *
   * **The remote tree has to be navigable** — otherwise the user only ever
   * sees the root directory and "upload into a directory" is not even a
   * thing that can be asked for. (`remotePath` used to be a constant prop
   * that the component never changed, so clicking a directory selected it
   * instead of entering it.)
   */
  const [currentPath, setCurrentPath] = useState(remotePath);
  const inputRef = useRef<HTMLInputElement | null>(null);
  /** The sequence number of the last listing request (used to drop stale responses) */
  const loadSeq = useRef(0);
  const t = useT();

  /**
   * Lists a directory.
   *
   * **The path is the source of truth and the listing follows it** — entering a
   * directory and going back up both list again, otherwise the path has
   * changed while the listing still shows the previous directory.
   */
  const load = useCallback(
    async (path: string) => {
      // Request sequence number: **clicking two directories in a row means the
      // first request may come back after the second** —
      // without the guard the listing of the old directory overwrites the new
      // one, and the path has changed while the listing still shows the
      // previous directory (the bug this round is meant to kill).
      const seq = ++loadSeq.current;
      setBusy(true);
      setError(null);
      try {
        const entries = await listRemote(connectionId, path);
        if (seq !== loadSeq.current) return; // A newer request exists; drop this result
        setRemote(entries);
      } catch (err) {
        if (seq !== loadSeq.current) return;
        // → **The inline line is the locator** ✓ (which listing ✓ · where the
        //   reason lives ✓ — the localised wording of the code ✓) → the raw
        //   message of the tool stays in the pop-up alone ✓.
        const envelope = envelopeOf(err);
        const reason =
          envelope.code === 'INTERNAL'
            ? t(strings.reasonInDialog)
            : t(errorText(envelope.code));
        setError(t(strings.listFailed, { path, reason }));
        setRemote([]);
        // → **The one exit** ✓ — the inline text says where it happened ✓ ·
        //   the exit says what it was ✓ (the code ✓ · the log ✓).
        onError?.(envelope);
      } finally {
        if (seq === loadSeq.current) setBusy(false);
      }
    },
    [connectionId, listRemote, t],
  );

  const refresh = useCallback(() => {
    void load(currentPath);
  }, [load, currentPath]);

  useEffect(() => {
    void load(remotePath);
  }, [connectionId]);

  /** Enter a directory */
  const enter = useCallback(
    (entry: RemoteEntry) => {
      if (!entry.isDirectory) return;
      setSelectedRemote(null);
      setCurrentPath(entry.path);
      void load(entry.path);
    },
    [load],
  );

  /** Go to the parent */
  const goUp = useCallback(() => {
    setSelectedRemote(null);
    const parent = parentPath(currentPath);
    setCurrentPath(parent);
    void load(parent);
  }, [load, currentPath]);

  const handleChange = (e: React.ChangeEvent<HTMLInputElement>): void => {
    const file = e.target.files?.[0];
    if (!file) return;
    setSelectedLocal(file);
  };

  const handleDrop = (e: React.DragEvent<HTMLLabelElement>): void => {
    // Without preventDefault Electron takes the file for a navigation and
    // **replaces the whole window with that file** — the application looks
    // like it has crashed.
    e.preventDefault();
    const file = e.dataTransfer.files?.[0];
    if (!file) return;
    setSelectedLocal(file);
  };

  if (!capabilities.files) {
    return (
      <section className="cockpit-files">
        {/* → **The reason follows the transport** ✓ — over a serial line the
              page says why it cannot transfer ✓ and what to use instead ✓;
              another transport without a file channel keeps the short line ✓. */}
        <p className="cockpit-files__disabled" data-testid="file-push-disabled">
          {transport === 'serial' ? t(strings.noFileChannelSerial) : t(strings.noFileChannel)}
        </p>
      </section>
    );
  }

  const push = (): void => {
    if (!selectedLocal) return;
    // The remote target of the upload = **the directory currently shown**
    onPush(selectedLocal, currentPath);
  };

  const pull = (): void => {
    // A directory cannot be downloaded — clicking one should do nothing
    if (!selectedRemote || selectedRemote.isDirectory) return;
    onPull(connectionId, selectedRemote.path);
  };

  return (
    <section className="cockpit-files" data-connection={connectionId}>
      <div className="cockpit-files__trees">
        {/* ── left: local ── */}
        <div className="cockpit-tree" data-testid="tree-local">
          <div className="cockpit-tree__head">{t(strings.local)}</div>
          {/* → **The native picker is browser chrome ✗** — a themed label acts
                as the button ✓, the input stays focusable and usable by
                keyboard under it ✓. */}
          <label
            className="cockpit-files__label"
            onDragOver={(e) => e.preventDefault()}
            onDrop={handleDrop}
            data-testid="file-drop"
          >
            <span className="btn btn--ghost btn--sm">{t(strings.chooseFile)}</span>
            <input
              ref={inputRef}
              type="file"
              data-testid="file-input"
              aria-label={t(strings.chooseFile)}
              onChange={handleChange}
              style={{
                position: 'absolute',
                width: '1px',
                height: '1px',
                opacity: 0,
                overflow: 'hidden',
                clip: 'rect(0 0 0 0)',
                whiteSpace: 'nowrap',
              }}
            />
          </label>
          {/* → **One status line** ✓ — the chosen name is said once ✓; the
                native "nothing selected" chrome is hidden with the input ✓. */}
          {selectedLocal ? (
            <p className="cockpit-tree__selected">{selectedLocal.name}</p>
          ) : (
            <p className="cockpit-tree__hint">{t(strings.noneSelected)}</p>
          )}
        </div>

        {/* ── middle: the arrows ── */}
        <div className="cockpit-files__arrows">
          <button
            type="button"
            data-testid="push-button"
            onClick={push}
            disabled={!selectedLocal}
            title={t(strings.uploadTo, { dir: currentPath })}
          >
            ↑
          </button>
          <button
            type="button"
            data-testid="pull-button"
            onClick={pull}
            disabled={!selectedRemote}
            title={t(strings.download)}
          >
            ↓
          </button>
        </div>

        {/* ── right: remote ── */}
        <div className="cockpit-tree" data-testid="tree-remote">
          <div className="cockpit-tree__head">
            <span className="cockpit-tree__path" data-testid="remote-path">
              {currentPath}
            </span>
            <span className="cockpit-tree__actions">
              <button
                type="button"
                data-testid="remote-up"
                onClick={goUp}
                disabled={busy}
                title={t(strings.up)}
              >
                ↑
              </button>
              <button
                type="button"
                data-testid="remote-refresh"
                onClick={() => void refresh()}
                disabled={busy}
              >
                {t(strings.refresh)}
              </button>
            </span>
          </div>
          {/* → **An empty directory renders nothing ✗** → the page says the
                directory is empty ✓ (otherwise "no files" and "still loading"
                look exactly the same ✓); while listing, the page says what is
                being listed ✓. */}
          {busy ? (
            <p className="cockpit-tree__hint" data-testid="remote-listing">
              {t(strings.listing, { path: currentPath })}
            </p>
          ) : null}
          {!busy && remote.length === 0 ? (
            <p className="cockpit-tree__hint" data-testid="remote-empty">
              {t(strings.emptyDir)}
            </p>
          ) : null}
          <ul className="cockpit-tree__list">
            {remote.map((entry) => (
              <li key={entry.path}>
                <button
                  type="button"
                  data-testid={entry.isDirectory ? 'remote-dir' : 'remote-file'}
                  className={
                    selectedRemote?.path === entry.path ? 'is-selected' : undefined
                  }
                  // Clicking a directory **enters** it, clicking a file **selects** it
                  onClick={() => (entry.isDirectory ? enter(entry) : setSelectedRemote(entry))}
                >
                  {/* The icon is a CSS class and not mixed into the text — mixed in, the text could no longer be matched */}
                  <span className={entry.isDirectory ? 'is-dir' : 'is-file'} aria-hidden />
                  {entry.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      </div>

      {error ? (
        <p className="cockpit-files__error" role="alert">
          {error}
        </p>
      ) : null}
    </section>
  );
}
