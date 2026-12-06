/**
 * Board actions: LED, backlight, governor. Every call goes through the host's
 * permission check, executes once, then returns the readback.
 */

const ledEl = document.getElementById('led');
const ledTextEl = document.getElementById('led-text');
const ledNoteEl = document.getElementById('led-note');
const blEl = document.getElementById('bl');
const blTextEl = document.getElementById('bl-text');
const blApplyEl = document.getElementById('bl-apply');
const blNoteEl = document.getElementById('bl-note');
const govEl = document.getElementById('gov');
const govTextEl = document.getElementById('gov-text');
const govApplyEl = document.getElementById('gov-apply');
const govNoteEl = document.getElementById('gov-note');

// null = nobody has read the LED yet and no write was verified by readback.
// Until then the switch may not claim 「关」: the interface reports the
// board's real state, not the state the application believes it set.
// (No brightness tag is subscribed: the contract cannot declare a read
// "optional", so a tag only some packs provide would degrade the card on
// the packs that lack it — the shipped rk3588-atk pack has none.)
let ledOn = null;
let blTouched = false;

const REASON_TEXT = {
  denied: '没有授权',
  readback_mismatch: '回读不符',
  not_found: '没有这个动作',
  invalid_params: '参数不合法',
  busy: '链路正忙',
  timeout: '超时',
  unsupported_transport: '这个通道不支持',
  not_connected: '宿主未连接',
  floor: '被危险地板拦住',
};

function note(el, text, tone) {
  if (!el) return;
  el.textContent = text;
  el.className = `ops__note${tone ? ` is-${tone}` : ''}`;
}

function reasonText(reason) {
  return REASON_TEXT[reason] ?? `失败（${reason}）`;
}

function renderLed() {
  // While the state is unknown the switch shows "—" and claims nothing:
  // an ARIA switch has no honest "unknown" value (aria-checked allows
  // true/false only), so it carries no aria-checked at all.
  if (ledTextEl) ledTextEl.textContent = ledOn === null ? '—' : ledOn ? '开' : '关';
  if (ledEl) {
    if (ledOn === null) ledEl.removeAttribute('aria-checked');
    else ledEl.setAttribute('aria-checked', ledOn ? 'true' : 'false');
  }
}

function resultText(result) {
  if (!result || result.ok === false) return { text: reasonText(result && result.reason ? result.reason : 'failed'), tone: 'bad' };
  if (result.verified === false) return { text: '已发出 · 未确认', tone: 'warn' };
  return { text: '已生效', tone: 'ok' };
}

async function invoke(action, params) {
  return cockpit.actions.invoke(action, params);
}

async function toggleLed() {
  if (!ledEl) return;
  ledEl.disabled = true;
  const next = ledOn === true ? 0 : 1;
  note(ledNoteEl, '执行中…', null);
  const result = await invoke('led.set', { value: next });
  const done = resultText(result);
  note(ledNoteEl, done.text, done.tone);
  // Claim a state only when the host verified the write by readback (the
  // shipped pack reads /sys/class/leds/work/brightness back). A write that
  // was sent but not confirmed leaves the state unknown.
  if (result && result.ok === true && result.verified !== false) {
    ledOn = next === 1;
    renderLed();
  }
  ledEl.disabled = false;
}

async function applyBacklight() {
  if (!blEl || !blApplyEl) return;
  blApplyEl.disabled = true;
  blTouched = false;
  const value = Number(blEl.value);
  note(blNoteEl, '执行中…', null);
  const result = await invoke('backlight.set', { value });
  const done = resultText(result);
  note(blNoteEl, done.text, done.tone);
  blApplyEl.disabled = false;
}

async function applyGovernor() {
  if (!govEl || !govApplyEl) return;
  govApplyEl.disabled = true;
  note(govNoteEl, '执行中…', null);
  const result = await invoke('cpu.governor.set_all', { governor: govEl.value });
  const done = resultText(result);
  note(govNoteEl, done.text, done.tone);
  govApplyEl.disabled = false;
}

/**
 * The value the runtime already holds (contract spec/03 §7.1: `subscribe`
 * delivers only the **later** values).
 *
 * → Measured on 2026-12-06: the brightness of the backlight is sampled every
 *   30 s → a card placed between two samples showed "—" for up to 30 s,
 *   although the value was there.
 * → `tags.list()` holds only what was really read (a tag without permission
 *   and one not sampled yet are simply not in it) → nothing is invented.
 */
function readHeld(name, deliver, stopped) {
  Promise.resolve()
    .then(() => cockpit.tags.list())
    .then(
      (held) => {
        if (stopped() || !Array.isArray(held)) return;
        for (const item of held) {
          if (item && item.tag === name && typeof item.status === 'string') deliver(item);
        }
      },
      () => undefined,
    );
}

function subscribeWithRetry(kind, name, cb) {
  let stopped = false;
  // → **A reading never travels back in time** (the held value may be older
  //   than a push that arrived first).
  let newestAt = -Infinity;
  const deliver = (reading) => {
    const at = reading && typeof reading.at === 'number' ? reading.at : NaN;
    if (at === at && at < newestAt) return;
    if (at === at) newestAt = at;
    cb(reading);
  };
  const start = () => {
    if (stopped) return;
    const call = kind === 'pattern' ? cockpit.tags.subscribePattern(name, deliver) : cockpit.tags.subscribe(name, deliver);
    call.then((result) => {
      if (!result || result.ok === false) {
        setTimeout(start, 150);
        return;
      }
      // A pattern has no single value to read: its tags are sampled every second anyway
      if (kind !== 'pattern') readHeld(name, deliver, () => stopped);
    }).catch(() => setTimeout(start, 150));
  };
  start();
  return () => { stopped = true; };
}

function onBacklight(reading) {
  if (!reading || reading.status !== 'ok' || typeof reading.value !== 'number') return;
  if (blTextEl) blTextEl.textContent = String(Math.round(reading.value));
  if (blEl && !blTouched) blEl.value = String(Math.round(reading.value));
}

function onGovernor(reading) {
  if (!reading || reading.status !== 'ok' || typeof reading.value !== 'string') return;
  if (govTextEl) govTextEl.textContent = reading.value;
  if (govEl) {
    const known = Array.from(govEl.options).some((option) => option.value === reading.value);
    if (!known) {
      const option = document.createElement('option');
      option.value = reading.value;
      option.textContent = reading.value;
      govEl.appendChild(option);
    }
    govEl.value = reading.value;
  }
}

if (ledEl) ledEl.addEventListener('click', () => void toggleLed());
if (blApplyEl) blApplyEl.addEventListener('click', () => void applyBacklight());
if (govApplyEl) govApplyEl.addEventListener('click', () => void applyGovernor());
if (blEl) blEl.addEventListener('input', () => { blTouched = true; });

renderLed();
subscribeWithRetry('name', 'custom.rk3588-atk.backlight.brightness', onBacklight);
subscribeWithRetry('name', 'cpu.governor', onGovernor);
