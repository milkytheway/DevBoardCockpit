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

/* ── 一张五态词汇表（contract spec/01 §2；读数卡共用同一套话）────────
   还没采到（pending）  值「…」            注「等待第一次采样」
   板型包不提供         值「不提供」        注「这块板不提供<读数名>」
   读不到（资源不在）   值「不可用」        注「这块板上读不到<读数名>」
   过时                值照旧（过时样式）   注「数据是 <n> 秒前的」
   读取失败、有旧值     值照旧（错误样式）   注「读取失败 · 显示的是 <n> 秒前的值」
   读取失败、无旧值     值「—」             注「读取失败」
   正常                值照旧              注「采样 <age> 前」 */

function matchesPattern(pattern, tag) {
  const ps = pattern.split('.');
  const ns = tag.split('.');
  return ps.length === ns.length && ps.every((p, i) => p === '*' || p === ns[i]);
}

/**
 * 这块板的板型包不提供哪些读数（contract spec/03 §7.2）：卡片启动时问一次。
 * 旧宿主没有这个方法（或它失败）就当没有缺失 —— 等待句不因此变成谎话。
 */
const notProvided = new Set();

function readDegradation(names, onMissing) {
  if (typeof cockpit.degradation !== 'function') return;
  Promise.resolve()
    .then(() => cockpit.degradation())
    .then((entries) => {
      if (!Array.isArray(entries)) return;
      for (const entry of entries) {
        if (!entry || typeof entry.tag !== 'string') continue;
        if (names.some((name) => name === entry.tag || matchesPattern(name, entry.tag))) {
          notProvided.add(entry.tag);
        }
      }
      if (notProvided.size > 0) onMissing();
    })
    .catch(() => undefined);
}

function isNotProvided(name) {
  for (const pattern of notProvided) {
    if (pattern === name || matchesPattern(pattern, name)) return true;
  }
  return false;
}

/** 「这块板不提供<读数名>」—— 拉丁字母开头的读数名前留一个空格（中英混排） */
function notProvidedText(noun) {
  return `这块板不提供${/^[A-Za-z0-9]/.test(noun) ? ' ' : ''}${noun}`;
}

/** 「这块板上读不到<读数名>」 */
function cannotReadText(noun) {
  return `这块板上读不到${/^[A-Za-z0-9]/.test(noun) ? ' ' : ''}${noun}`;
}

/** 上一次真正读到的值的时刻（error 的「显示的是 <n> 秒前的值」用它） */
const lastValueAt = new Map();

function staleText(at) {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds <= 0 ? '数据是 刚刚的' : `数据是 ${seconds} 秒前的`;
}

function errorPrevText(at) {
  const seconds = Math.max(0, Math.round((Date.now() - at) / 1000));
  return seconds <= 0 ? '读取失败 · 显示的是 刚刚的值' : `读取失败 · 显示的是 ${seconds} 秒前的值`;
}

function fmtFreq(hz) {
  if (typeof hz !== 'number') return '—';
  return hz >= 1e9 ? `${(hz / 1e9).toFixed(2)} GHz` : `${Math.round(hz / 1e6)} MHz`;
}

function render() {
  const gpu = readings.get('gpu.usage');
  const status = statusOf(gpu);
  // 板型包不提供 → 这一个槽位明说，不再挂着「…」等一次永远不会来的采样
  const missing = gpu === undefined && isNotProvided('gpu.usage');

  if (gpuEl) {
    gpuEl.className = 'cockpit-value';
    if (missing) {
      gpuEl.className = 'cockpit-unavailable';
      gpuEl.textContent = '不提供';
    } else if (status === 'unavailable') {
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
    npuEl.title = '';
    if (npu === undefined && isNotProvided('npu.usage')) {
      npuEl.textContent = '不提供';
      npuEl.title = notProvidedText('NPU 负载');
    } else if (statusOf(npu) === 'unavailable') {
      npuEl.textContent = '不可用';
      npuEl.title = cannotReadText('NPU 负载');
    } else if (statusOf(npu) === 'error') {
      npuEl.textContent = '读取失败';
    } else if (typeof npu?.value === 'number') {
      npuEl.textContent = `${npu.value.toFixed(0)}%`;
      if (statusOf(npu) === 'stale') npuEl.title = staleText(npu.at);
    } else {
      npuEl.textContent = '…';
    }
  }

  if (noteEl) {
    if (missing) noteEl.textContent = '这块板不提供 GPU 负载';
    else if (status === 'error') {
      // 屏上有旧值才说「显示的是…的值」；没有旧值就是一句「读取失败」
      const number = typeof gpu?.value === 'number' ? gpu.value : lastGood;
      if (number === null || number === undefined) noteEl.textContent = '读取失败';
      else {
        const at = lastValueAt.get('gpu.usage') ?? (typeof gpu?.at === 'number' ? gpu.at : Date.now());
        noteEl.textContent = errorPrevText(at);
      }
    } else if (status === 'stale') noteEl.textContent = staleText(gpu.at);
    else if (status === 'unavailable') noteEl.textContent = '这块板上读不到 GPU 负载';
    else if (status === 'pending') noteEl.textContent = '等待第一次采样';
    else {
      // 三个数字各有名字：频率、温度、采样时刻
      const freqMissing = readings.get('gpu.freq_hz') === undefined && isNotProvided('gpu.freq_hz');
      const freq = freqMissing ? '不提供' : fmtFreq(readings.get('gpu.freq_hz')?.value);
      const temp = readings.get('temp.gpu')?.value;
      const tempText = typeof temp === 'number' ? `${temp.toFixed(1)} °C` : '—';
      noteEl.textContent = `频率 ${freq} · 温度 ${tempText} · 采样 ${ageText(gpu.at)}`;
      noteEl.title = freqMissing ? notProvidedText('GPU 频率') : '';
    }
  }
}

for (const name of ['gpu.usage', 'npu.usage', 'gpu.freq_hz', 'temp.gpu']) {
  subscribeWithRetry(name, (reading) => {
    if (
      reading &&
      reading.status === 'ok' &&
      reading.value !== null &&
      reading.value !== undefined &&
      typeof reading.at === 'number'
    ) {
      lastValueAt.set(name, reading.at);
    }
    readings.set(name, reading);
    render();
  });
}

readDegradation(['gpu.usage', 'npu.usage', 'gpu.freq_hz'], render);

setInterval(render, 1000);
render();
