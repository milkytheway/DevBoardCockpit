import { describe, it, expect } from 'vitest';
import { cardApis } from '../../../src/main/cards/api-registry';
import { bridgeScriptFor } from '../../../src/main/cards/bridge-script';
import { cspScriptFor } from '../../../src/main/cards/csp-script';

/**
 * A card that **dies must say why** in its runtime log.
 *
 * Why this has to exist (finding N31):

 * Until now only the card's own `cockpit.log` calls and the CSP violations
 * reached the runtime log. A card with a syntax error or an uncaught
 * exception simply **stayed blank**, and the agent looking at the log saw
 * nothing at all — the one message that explains the blank card was missing.
 *
 * Where the entries flow:
 *
 * the `error` / `unhandledrejection` events of the card's window (installed
 * by the classic listener script the host injects, `__host/csp.js` — the
 * bridge is a module and runs too late for a syntax error in `card.js`)
 * → delivered over the **`log` channel** (the same one `cockpit.log` uses;
 * the host attributes it by the port) → the runtime log, with the greppable
 * prefix `uncaught:`.
 *
 * ── The handoff between the two injected scripts ──
 *
 * The listener runs first, the bridge only after the document was parsed.
 * An entry that arrives **before** the bridge is therefore **queued** in the
 * card document (not dropped: it is exactly the entry that explains why the
 * card is blank), and the bridge **drains the queue** when it starts.
 */
interface Listener {
  type: string;
  cb: (event: unknown) => void;
}

interface LogRequest {
  id?: string;
  method?: string;
  args?: { level?: string; message?: string };
}

interface UncaughtBucket {
  queue: { message: string }[];
  deliver: ((entry: { message: string }) => void) | null;
}

function runHostScripts(opts: {
  /** Runs while the document is parsed — **before** the bridge module can run */
  beforeBridge?: (fakeWindow: Record<string, unknown>, listeners: Listener[]) => void;
  deliverPort?: boolean;
} = {}): {
  windowListeners: Listener[];
  sent: LogRequest[];
  port: { postMessage: (m: unknown) => void; onmessage: ((m: { data: unknown }) => void) | null };
  deliverPort: () => void;
  cockpit: Record<string, unknown>;
  bucket: UncaughtBucket | undefined;
} {
  // ① The classic listener script — the host injects it before every other script
  const listener = runListenerScript();
  // (the browser would now parse the card's own scripts — whatever they throw
  // before the bridge module runs is what the listener queues)
  opts.beforeBridge?.(listener.fakeWindow, listener.windowListeners);
  // ② The bridge module — it finds what the listener queued
  const bridge = runBridgeScript(listener.fakeWindow);
  const port: { postMessage: (m: unknown) => void; onmessage: ((m: { data: unknown }) => void) | null } = {
    postMessage: (m) => void bridge.sent.push(m as LogRequest),
    onmessage: null,
  };
  const deliverPort = (): void => {
    const message = listener.windowListeners.find((l) => l.type === 'message');
    message?.cb({ data: { type: 'cockpit-port' }, ports: [port] });
  };
  if (opts.deliverPort !== false) deliverPort();
  return {
    windowListeners: listener.windowListeners,
    sent: bridge.sent,
    port,
    deliverPort,
    cockpit: bridge.cockpit,
    bucket: listener.fakeWindow['__cockpitUncaught'] as UncaughtBucket | undefined,
  };
}

/** Runs only the classic listener script (the earliest thing in the document) */
function runListenerScript(): { fakeWindow: Record<string, unknown>; windowListeners: Listener[] } {
  const windowListeners: Listener[] = [];
  const fakeWindow: Record<string, unknown> = {
    addEventListener: (type: string, cb: (e: unknown) => void) => {
      windowListeners.push({ type, cb });
    },
  };
  const fakeDocument = {
    addEventListener: (_type: string, _cb: (e: unknown) => void) => {
      /* the CSP listener of the card document — not needed here */
    },
  };
  const fakeParent = { postMessage: () => undefined };
  new Function('window', 'document', 'parent', cspScriptFor('inst-1'))(fakeWindow, fakeDocument, fakeParent);
  return { fakeWindow, windowListeners };
}

/** Runs the bridge module on a document the listener script already prepared */
function runBridgeScript(fakeWindow: Record<string, unknown>): {
  sent: LogRequest[];
  cockpit: Record<string, unknown>;
} {
  const sent: LogRequest[] = [];
  const fakeParent = { postMessage: () => undefined };
  new Function('window', 'parent', bridgeScriptFor(cardApis(), 'inst-1'))(fakeWindow, fakeParent);
  return { sent, cockpit: fakeWindow['cockpit'] as Record<string, unknown> };
}

function fire(listenerType: string, listeners: Listener[], event: unknown): void {
  const listener = listeners.find((l) => l.type === listenerType);
  if (!listener) throw new Error(`nobody listens for "${listenerType}"`);
  listener.cb(event);
}

function logRequests(sent: LogRequest[]): { level: string; message: string }[] {
  return sent
    .filter((m) => m.method === 'log')
    .map((m) => ({ level: m.args?.level ?? '', message: m.args?.message ?? '' }));
}

describe('the uncaught errors of a card reach its runtime log', () => {
  it('**an `error` event queued before the bridge starts still reaches the log channel**', async () => {
    // A syntax error in card.js: the window error event fires while the
    // document is parsed, long before the bridge module can run.
    let queueLengthAtErrorTime = -1;
    const host = runHostScripts({
      beforeBridge: (fakeWindow, listeners) => {
        fire('error', listeners, {
          message: 'Unexpected token \'}\'',
          filename: 'cockpit://card/inst-1/card.js',
          lineno: 12,
          colno: 3,
        });
        const bucket = fakeWindow['__cockpitUncaught'] as UncaughtBucket;
        queueLengthAtErrorTime = bucket.queue.length;
      },
      deliverPort: false,
    });
    // The entry was **queued, not dropped** (there was nobody to deliver it to yet)
    expect(queueLengthAtErrorTime).toBe(1);
    // The bridge drained the queue, but nothing could be sent (there is no port yet)
    expect(host.sent).toHaveLength(0);

    host.deliverPort();
    await Promise.resolve();
    await Promise.resolve();
    const entries = logRequests(host.sent);
    expect(entries.length).toBe(1);
    expect(entries[0]?.level).toBe('error');
    expect(entries[0]?.message).toContain('uncaught:');
    // The message **and** the source are carried (the author has to find the line)
    expect(entries[0]?.message).toContain("Unexpected token '}'");
    expect(entries[0]?.message).toContain('cockpit://card/inst-1/card.js');
    expect(entries[0]?.message).toContain('12');
  });

  it('**an `unhandledrejection` after the bridge is ready is forwarded at once**', () => {
    const host = runHostScripts();
    fire('unhandledrejection', host.windowListeners, {
      reason: new Error('async boom'),
      promise: {},
    });
    const entries = logRequests(host.sent);
    expect(entries.length).toBe(1);
    expect(entries[0]?.level).toBe('error');
    expect(entries[0]?.message).toContain('uncaught:');
    expect(entries[0]?.message).toContain('async boom');
  });

  it('the normal **`cockpit.log` path is unchanged** (level and message as the card sent them, no prefix)', () => {
    const host = runHostScripts();
    const log = host.cockpit['log'] as (...a: unknown[]) => Promise<unknown>;
    const pending = log('warn', 'hello from the card');
    host.port.onmessage?.({ data: { id: (host.sent[0] as LogRequest)?.id, ok: true, value: { ok: true } } });
    const entries = logRequests(host.sent);
    expect(entries).toEqual([{ level: 'warn', message: 'hello from the card' }]);
    expect(entries[0]?.message.startsWith('uncaught:')).toBe(false);
    return pending;
  });
});
