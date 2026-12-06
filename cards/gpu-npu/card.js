/**
 * GPU/NPU card: GPU load is the single claim. NPU load, frequency and
 * temperature are one auxiliary row; the rings and identity colours are gone.
 */

const gpuEl = document.getElementById('gpu');
const npuEl = document.getElementById('npu');
const noteEl = document.getElementById('note');

const readings = new Map();
let lastGood = null;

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
  const gpu = readings.get('gpu.usage');
  const status = statusOf(gpu);

  if (gpuEl) {
    gpuEl.className = 'cockpit-value';
    if (status === 'unavailable') {
      gpuEl.className = 'cockpit-unavailable';
      gpuEl.textContent = '不可用';
    } else if (status === 'pending') {
      gpuEl.className = 'cockpit-pending';
      gpuEl.textContent = '…';
    } else {
      if (typeof gpu?.value === 'number') lastGood = gpu.value;
      const number = typeof gpu?.value === 'number' ? gpu.value : lastGood;
      if (number === null || number === undefined) {
        gpuEl.className = 'cockpit-value cockpit-value--error';
        gpuEl.textContent = '—';
      } else {
        gpuEl.textContent = number.toFixed(0);
        if (status === 'stale') gpuEl.className = 'cockpit-value cockpit-value--stale';
        if (status === 'error') gpuEl.className = 'cockpit-value cockpit-value--error';
      }
    }
  }

  const npu = readings.get('npu.usage');
  if (npuEl) {
    if (statusOf(npu) === 'unavailable') npuEl.textContent = '不可用';
    else if (typeof npu?.value === 'number') npuEl.textContent = `${npu.value.toFixed(0)}%`;
    else npuEl.textContent = '—';
  }

  if (noteEl) {
    if (status === 'error') noteEl.textContent = '读取失败 · 显示的是上一次的值';
    else if (status === 'stale') noteEl.textContent = `采样已过时 · ${ageText(gpu.at)}`;
    else if (status === 'unavailable') noteEl.textContent = '这块板不提供 GPU 负载';
    else if (status === 'pending') noteEl.textContent = '等待第一次采样';
    else {
      const freq = fmtFreq(readings.get('gpu.freq_hz')?.value);
      const temp = readings.get('temp.gpu')?.value;
      const tempText = typeof temp === 'number' ? `${temp.toFixed(1)}°C` : '—';
      noteEl.textContent = `${freq} · ${tempText} · 采样 ${ageText(gpu.at)}`;
    }
  }
}

for (const name of ['gpu.usage', 'npu.usage', 'gpu.freq_hz', 'temp.gpu']) {
  subscribeWithRetry(name, (reading) => {
    readings.set(name, reading);
    render();
  });
}

setInterval(render, 1000);
render();
