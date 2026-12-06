/**
 * Board identity: model as the headline, governor and GPU frequency as rows.
 */

const modelEl = document.getElementById('model');
const governorEl = document.getElementById('governor');
const freqEl = document.getElementById('freq');
const noteEl = document.getElementById('note');

const readings = new Map();

/**
 * The value the runtime already holds (contract spec/03 §7.1: `subscribe`
 * delivers only the **later** values).
 *
 * → Measured on 2026-12-06: the model of the board is sampled every 30 s → a
 *   card placed between two samples showed "waiting for the first sample" for
 *   up to 30 s, although the value was there.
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

function subscribeWithRetry(name, cb) {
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
  const attempt = () => {
    if (stopped) return;
    Promise.resolve(cockpit.tags.subscribe(name, deliver)).then(
      (result) => {
        if (result && result.ok === false && result.reason === 'not_connected') {
          setTimeout(attempt, 150);
          return;
        }
        readHeld(name, deliver, () => stopped);
      },
      () => setTimeout(attempt, 150),
    );
  };
  attempt();
  return () => {
    stopped = true;
  };
}

function statusOf(reading) {
  return reading && typeof reading.status === 'string' ? reading.status : 'pending';
}

function ageText(at) {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds <= 0 ? '刚刚' : `${seconds}s 前`;
}

function fmtFreq(hz) {
  if (typeof hz !== 'number') return '—';
  return hz >= 1e9 ? `${(hz / 1e9).toFixed(2)} GHz` : `${Math.round(hz / 1e6)} MHz`;
}

function render() {
  const model = readings.get('board.model');
  const status = statusOf(model);

  if (modelEl) {
    modelEl.className = 'board__model';
    if (status === 'unavailable') {
      modelEl.textContent = '不可用';
    } else if (status === 'pending') {
      modelEl.textContent = '…';
    } else if (model && typeof model.value === 'string') {
      modelEl.textContent = model.value;
    } else {
      modelEl.textContent = '—';
    }
  }

  const governor = readings.get('cpu.governor');
  if (governorEl) {
    governorEl.textContent =
      governor && typeof governor.value === 'string' ? governor.value : '—';
  }

  const freq = readings.get('gpu.freq_hz');
  if (freqEl) freqEl.textContent = fmtFreq(freq?.value);

  if (noteEl) {
    if (status === 'error') noteEl.textContent = '读取失败';
    else if (status === 'stale') noteEl.textContent = `采样已过时 · ${ageText(model.at)}`;
    else if (status === 'unavailable') noteEl.textContent = '这块板不提供型号';
    else if (status === 'pending') noteEl.textContent = '等待第一次采样';
    else noteEl.textContent = `采样 ${ageText(model.at)}`;
  }
}

for (const name of ['board.model', 'cpu.governor', 'gpu.freq_hz']) {
  subscribeWithRetry(name, (reading) => {
    readings.set(name, reading);
    render();
  });
}

setInterval(render, 1000);
render();
