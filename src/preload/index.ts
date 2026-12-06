import { contextBridge, ipcRenderer, webUtils, type IpcRendererEvent } from 'electron';
import {
  IPC,
  type CockpitApi,
  type ConnectionsChangeReason,
  type IpcChannel,
  type IpcResult,
  type TerminalNotice,
} from '../shared/ipc-contract';
import { appErrorToException, type AppErrorPayload } from '../shared/errors';
import type { TagReading } from '../shared/tag-reading';

/**
 * The only exit to the host capabilities.
 *
 * The renderer and the cards can only reach the main process through here —
 * no `ipcRenderer` itself, no fs, no child_process (AGENTS.md §3).
 *
 * **Two things happen here that the main process does not do**:
 *
 * 1. **Unpacking the structured result**: the main process returns
 *    `{ok:true,value}` or `{ok:false,error}`; here the failure is turned back
 *    into an **exception that carries the error code** and thrown.
 *    Without this, Electron wraps a main-process error into
 *    `Error invoking remote method 'x': [object Object]` —
 *    the user sees `[object Object]`, and "the serial port COM3 is busy" never
 *    reaches the screen.
 * 2. **Proxying `webUtils.getPathForFile`**: since Electron 32 `File.path` is
 *    gone, and `webUtils` can only be called in the renderer / preload.
 */
/**
 * The failures the invokes reported.
 *
 * ── Why they are kept here ──
 *
 * → **The context bridge rebuilds a thrown error on the far side** ✓ →
 *   only `message` and `stack` survive ✓ → **the code, the detail, the scope
 *   and the moment are gone** ✓ (measured on Electron 34.5.8 ✓ — a preload
 *   that throws an `AppError` with a `code` arrives in the renderer as a
 *   plain `Error` with **two** own properties ✓).
 * → The error code is **the handle the agent gets** ✓ → losing it at the
 *   boundary would make every failure an `INTERNAL` ✗ → so the payload is
 *   kept **here** ✓ and the renderer reads it back ✓.
 * → **Plain data crosses the bridge intact** ✓ (that is what the push
 *   channels use ✓) → the payload is plain data ✓ → it arrives whole ✓.
 * → The lookup is by the **message** ✓ — the message is the one thing the
 *   bridge does carry ✓ → and the renderer asks for it in the same tick as
 *   the rejection ✓ (the catch handler runs in the first microtask ✓).
 */
const failures: AppErrorPayload[] = [];

/** How many failures are kept (the renderer asks for one in the same tick ✓ — a handful is plenty ✓) */
const FAILURE_MEMORY = 16;

/**
 * The payload of the failure whose message is the given one.
 *
 * → The **most recent** one wins ✓ (two failures with the same message have
 *   the same code ✓ → the older one is just as good ✓).
 */
function failureFor(message: string): AppErrorPayload | undefined {
  for (let i = failures.length - 1; i >= 0; i -= 1) {
    const candidate = failures[i];
    if (candidate !== undefined && candidate.message === message) return candidate;
  }
  return undefined;
}

async function invoke<T>(channel: IpcChannel, ...args: unknown[]): Promise<T> {
  const result = (await ipcRenderer.invoke(channel, ...args)) as IpcResult<T>;
  if (!result.ok) {
    // → **The payload is kept before the throw** ✓ → the thrown error only
    //   carries the message across the bridge ✓ → the renderer finds the
    //   payload by that message ✓.
    failures.push(result.error);
    while (failures.length > FAILURE_MEMORY) failures.shift();
    throw appErrorToException(result.error);
  }
  return result.value;
}

export const api: CockpitApi = {
  terminalOpen: (profileId) => invoke(IPC.terminalOpen, profileId),
  terminalWrite: (sessionId, data) => ipcRenderer.send(IPC.terminalWrite, sessionId, data),
  terminalResize: (sessionId, cols, rows) => ipcRenderer.send(IPC.terminalResize, sessionId, cols, rows),
  terminalClose: (sessionId) => invoke(IPC.terminalClose, sessionId),
  onTerminalData: (cb) => {
    const handler = (_e: IpcRendererEvent, sessionId: string, chunk: string): void => cb(sessionId, chunk);
    ipcRenderer.on(IPC.terminalData, handler);
    return () => ipcRenderer.off(IPC.terminalData, handler);
  },
  onTerminalNotice: (cb) => {
    const handler = (_e: IpcRendererEvent, sessionId: string, notice: TerminalNotice): void =>
      cb(sessionId, notice);
    ipcRenderer.on(IPC.terminalNotice, handler);
    return () => ipcRenderer.off(IPC.terminalNotice, handler);
  },
  onTerminalExit: (cb) => {
    const handler = (_e: IpcRendererEvent, sessionId: string, exitCode: number | null): void =>
      cb(sessionId, exitCode);
    ipcRenderer.on(IPC.terminalExit, handler);
    return () => ipcRenderer.off(IPC.terminalExit, handler);
  },
  filesList: (connectionId, remotePath) => invoke(IPC.filesList, connectionId, remotePath),
  filesPush: (connectionId, localPath, remotePath) =>
    invoke(IPC.filesPush, connectionId, localPath, remotePath),
  filesPull: (connectionId, remotePath, localPath) =>
    invoke(IPC.filesPull, connectionId, remotePath, localPath),
  // → **The host picks the link** ✓ (ADB → SSH → serial ✓) → the file page
  //   does not need an open terminal ✓.
  filesEndpoint: () => invoke(IPC.filesEndpoint),
  connectionsList: () => invoke(IPC.connectionsList),
  devicesSelect: (deviceKey) => invoke(IPC.devicesSelect, deviceKey),
  devicesDelete: (deviceKey) => invoke(IPC.devicesDelete, deviceKey),
  tagsReadings: () => invoke(IPC.tagsReadings),
  tagsStatus: () => invoke(IPC.tagsStatus),
  cardsList: () => invoke(IPC.cardsList),
  cardsHello: (instanceId) => invoke(IPC.cardsHello, instanceId),
  cardsRequest: (req) => invoke(IPC.cardsRequest, req),
  cardsCsp: (instanceId, detail) => invoke(IPC.cardsCsp, instanceId, detail),
  layoutGet: () => invoke(IPC.layoutGet),
  layoutSet: (state) => invoke(IPC.layoutSet, state),
  // → **The default workbench again** ✓ (decision D15 ✓) — the reset returns
  //   the state that was written ✓.
  layoutResetDefault: () => invoke(IPC.layoutResetDefault),
  // → **The sampling pauses on purpose** ✓ (a serial line carries one thing
  //   at a time ✓) → the resume picks the connections of the same board ✓
  //   and throws when nothing works ✓.
  runtimePause: () => invoke(IPC.runtimePause),
  runtimeResume: (exceptProfileId) => invoke(IPC.runtimeResume, exceptProfileId),
  setTheme: (theme) => invoke(IPC.themeSet, theme),
  workflowsRecent: () => invoke(IPC.workflowsRecent),
  workflowsCancel: (runId: string) => invoke(IPC.workflowsCancel, runId),
  // **The board setup wizard** ✓ — **host only** ✓ (neither the cards nor an agent get it ✓)
  wizardRun: (input) => invoke(IPC.wizardRun, input),
  boardDetect: () => invoke(IPC.boardDetect),
  boardApply: (values) => invoke(IPC.boardApply, values),
  permissionsList: () => invoke(IPC.permissionsList),
  permissionsSet: (actor, op, allowed) => invoke(IPC.permissionsSet, actor, op, allowed),
  onCardEvent: (cb) => {
    const handler = (_e: IpcRendererEvent, instanceId: string, payload: unknown): void =>
      cb(instanceId, payload);
    ipcRenderer.on(IPC.cardsEvent, handler);
    return () => ipcRenderer.off(IPC.cardsEvent, handler);
  },
  onCardsChanged: (cb) => {
    const handler = (): void => cb();
    ipcRenderer.on(IPC.cardsChanged, handler);
    return () => ipcRenderer.off(IPC.cardsChanged, handler);
  },
  // → **The set of connections changed** ✓ (a profile was written or deleted
  //   ✓ · the runtime moved to another connection ✓) → the shell fetches the
  //   list again ✓ (finding N1 ✓ — the picker said "not connected" while the board
  //   was already sampling ✗).
  onConnectionsChanged: (cb) => {
    const handler = (_e: IpcRendererEvent, reason: ConnectionsChangeReason): void => cb(reason);
    ipcRenderer.on(IPC.connectionsChanged, handler);
    return () => ipcRenderer.off(IPC.connectionsChanged, handler);
  },
  onTagChanged: (cb) => {
    const handler = (_e: IpcRendererEvent, reading: TagReading): void => cb(reading);
    ipcRenderer.on(IPC.tagsChanged, handler);
    return () => ipcRenderer.off(IPC.tagsChanged, handler);
  },
  // → **The failures that do not come back as an IPC failure** ✓ (a workflow
  //   step that failed ✓ · a card whose host call threw ✓ · a terminal whose
  //   link dropped ✓) → they carry the same envelope ✓ → the shell shows
  //   them in the same pop-up ✓.
  onError: (cb) => {
    const handler = (_e: IpcRendererEvent, payload: AppErrorPayload): void => cb(payload);
    ipcRenderer.on(IPC.errorReport, handler);
    return () => ipcRenderer.off(IPC.errorReport, handler);
  },
  getPathForFile: (file) => webUtils.getPathForFile(file),
  // → **The payload of the failure the last failed invoke carried** ✓ (the
  //   bridge drops the custom properties of a thrown error ✓ — see the note
  //   above ✓) → the renderer asks for it by the message of the rejection ✓.
  failureFor: (message) => failureFor(message),
};

contextBridge.exposeInMainWorld('cockpit', api);
