/**
 * The **CSP violation listener script** injected into cards.
 *
 * ── Why this and not `console-message` ──
 *
 * The host used to catch CSP violations through the renderer's
 * `console-message` event. **In practice it did not catch them all**:
 *
 * | Violation type | `sourceId` of `console-message` (Electron 34.5.8) | Attributable to a card? |
 * |---|---|---|
 * | `img-src` (external image) | the card's URL | yes |
 * | `connect-src` (`fetch` to the network) | **empty string** | **no** |
 * | `script-src` (inline script) | **empty string** | **no** |
 *
 * The contract `spec/03` §6.1 promises exactly that an agent can see **this
 * card tried to reach the network** — and "tried to reach the network" is
 * `connect-src`, which is **precisely the kind the host could not catch**.
 *
 * → Use the browser's only standard signal: the DOM
 * **securitypolicyviolation** event.
 * It fires **inside the document of the card that violated the policy** →
 * attribution is exact by construction; and it carries `blockedURI` /
 * `effectiveDirective` / `violatedDirective`, so an agent can see directly
 * what it was trying to do.
 *
 * ── Why a **classic script** and not a module ──
 *
 * The listener must be installed **before the card's own scripts**.
 * A `type="module"` script is deferred → it runs after the whole document is
 * parsed → violations caused during **parsing** (inline script, external
 * image) are missed. A classic script runs **synchronously during parsing** →
 * it is installed early ✓.
 *
 * ── How it reports ──
 *
 * It calls `parent.postMessage` directly (**not through the bridge**):
 * the bridge is a module → installed too late; and this message is **not a
 * card API** — a card forging one could only pollute **its own** log.
 *
 * ── The uncaught errors of the card ──
 *
 * The same earliness is why the `error` / `unhandledrejection` listeners of
 * the window sit **here** and not in the bridge: a syntax error in `card.js`
 * happens **while the document is parsed**, and the bridge (a module) runs
 * only after that — it could never be there in time.
 *
 * The delivery goes over the **`log` channel of the bridge** (the same one
 * `cockpit.log` uses) so the host attributes the entry by the port. Until the
 * bridge has started, entries are **queued, not dropped** — they are exactly
 * the messages that explain why a card stays blank — and the bridge drains
 * the queue when it starts. (The queue is capped: a card that throws in a
 * loop before the bridge starts must not eat its own memory.)
 */
export const CSP_SCRIPT_MARKER = '/* cockpit-csp:v1 */';

/**
 * Generates the listener script.
 *
 * @param instanceId the id of this instance — **the basis for attribution**
 */
export function cspScriptFor(instanceId: string): string {
  const id = JSON.stringify(instanceId);
  return `${CSP_SCRIPT_MARKER}
(function () {
  'use strict';
  var INSTANCE_ID = ${id};
  function report(detail) {
    try {
      parent.postMessage({ type: 'cockpit-csp', instanceId: INSTANCE_ID, detail: detail }, '*');
    } catch (err) {
      // If the report cannot get out, so be it — **a failed report must not take the card down**
    }
  }
  document.addEventListener('securitypolicyviolation', function (event) {
    report({
      blockedURI: String(event.blockedURI || ''),
      effectiveDirective: String(event.effectiveDirective || ''),
      violatedDirective: String(event.violatedDirective || ''),
      sourceFile: String(event.sourceFile || ''),
      lineNumber: Number(event.lineNumber || 0),
      sample: String(event.sample || '')
    });
  });

  // ── The uncaught errors (a card that dies must say why in its runtime log) ──
  //
  // The bridge installs "deliver" on this bucket when it starts; until then
  // the entries wait in "queue". Both scripts agree on the one name below.
  var UNCAUGHT_KEY = '__cockpitUncaught';
  var UNCAUGHT_QUEUE_LIMIT = 50;
  var uncaught = window[UNCAUGHT_KEY];
  if (!uncaught) {
    uncaught = { queue: [], deliver: null };
    window[UNCAUGHT_KEY] = uncaught;
  }
  function describeReason(reason) {
    if (reason instanceof Error) {
      // The first frame of the stack carries where it happened (file:line)
      var stack = reason.stack ? String(reason.stack).split('\\n')[0].trim() : '';
      return stack ? reason.message + ' — ' + stack : reason.message;
    }
    return typeof reason === 'string' ? reason : String(reason);
  }
  function reportUncaught(message) {
    try {
      if (typeof uncaught.deliver === 'function') {
        uncaught.deliver({ message: message });
        return;
      }
      // The bridge is not there yet → queue, capped (the oldest is dropped)
      uncaught.queue.push({ message: message });
      while (uncaught.queue.length > UNCAUGHT_QUEUE_LIMIT) uncaught.queue.shift();
    } catch (err) {
      // **A failed report must not take the card down** (the same rule as above)
    }
  }
  window.addEventListener('error', function (event) {
    // A resource that failed to load (a missing card.js is the other classic
    // "the card stays blank" case) — the event targets the element, not the window
    var target = event.target;
    if (target && target !== window && (target.src || target.href)) {
      reportUncaught('uncaught: resource failed to load — ' + String(target.src || target.href));
      return;
    }
    var where =
      event.filename
        ? ' (' + event.filename + ':' + event.lineno + ':' + event.colno + ')'
        : '';
    reportUncaught('uncaught: ' + String(event.message || 'error') + where);
  });
  window.addEventListener('unhandledrejection', function (event) {
    reportUncaught('uncaught: unhandled rejection — ' + describeReason(event.reason));
  });
})();
`;
}

/**
 * The injected tag.
 *
 * **No `type="module"`** — a classic script runs synchronously during parsing,
 * so it is installed early.
 */
export function cspScriptTag(instanceId: string): string {
  const id = encodeURIComponent(instanceId);
  return `<script src="cockpit://card/${id}/__host/csp.js"></script>`;
}
