/**
 * Per-core load: one headline (average), one bar per core, peak/total as a
 * compact auxiliary line. No gradient fills, no glow.
 */

const valueEl = document.getElementById('value');
const peakEl = document.getElementById('peak');
const totalEl = document.getElementById('total');
const barsEl = document.getElementById('bars');
const noteEl = document.getElementById('note');

const readings = new Map();
let lastGood = null;

// The cores come from the readings, not from a constant: one bar per core
// that the board really has (the pack's `proc_stat` reader emits one
// `cpu.core.<n>.usage` per core that `/proc/stat` reports).
const CORE_USAGE_PATTERN = 'cpu.core.*.usage';
const CORE_USAGE_RE = /^cpu\.core\.(\d+)\.usage$/;

/**
 * The value the runtime already holds (contract spec/03 §7.1: `subscribe`
 * delivers only the **later** values) — measured on 2026-12-06: a card
 * placed between two samples showed "…" until the next push, although the
 * value was there. `tags.list()` holds only what was really read → nothing
 * is invented.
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
  const attempt = () => {
    if (stopped) return;
    const call =
      kind === 'pattern' ? cockpit.tags.subscribePattern(name, deliver) : cockpit.tags.subscribe(name, deliver);
    Promise.resolve(call).then(
      (result) => {
        if (result && result.ok === false && result.reason === 'not_connected') {
          setTimeout(attempt, 150);
          return;
        }
        // A pattern has no single value to read: its tags are sampled every second anyway
        if (kind !== 'pattern') readHeld(name, deliver, () => stopped);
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

function fillClass(value) {
  if (value >= 85) return 'core__fill is-danger';
  if (value >= 60) return 'core__fill is-warn';
  return 'core__fill';
}

/** The core indexes the readings report, ordered by index */
function coreIndexes() {
  const indexes = [];
  for (const tag of readings.keys()) {
    const match = CORE_USAGE_RE.exec(tag);
    if (match) indexes.push(Number(match[1]));
  }
  return indexes.sort((a, b) => a - b);
}

function renderBars() {
  if (!barsEl) return;
  const indexes = coreIndexes();
  // Before the first reading there is nothing to draw: the card waits instead
  // of inventing cores (the headline keeps its pending presentation).
  const existing = barsEl.children.length;
  if (existing !== indexes.length) {
    barsEl.replaceChildren();
    for (const index of indexes) {
      const column = document.createElement('div');
      column.className = 'core__bar';
      column.title = `核心 ${index}`;

      const track = document.createElement('div');
      track.className = 'core__track';
      const fill = document.createElement('div');
      fill.className = 'core__fill';
      track.append(fill);

      const caption = document.createElement('span');
      caption.className = 'core__caption';
      caption.textContent = String(index);

      column.append(track, caption);
      barsEl.append(column);
    }
  }

  for (let position = 0; position < indexes.length; position += 1) {
    const column = barsEl.children[position];
    if (!column) continue;
    const index = indexes[position];
    const reading = readings.get(`cpu.core.${index}.usage`);
    const percent =
      reading && typeof reading.value === 'number' ? Math.max(0, Math.min(100, reading.value)) : 0;
    const fill = column.querySelector('.core__fill');
    if (fill) {
      fill.className = fillClass(percent);
      fill.style.height = `${percent}%`;
    }
    column.title = `核心 ${index} · ${reading && typeof reading.value === 'number' ? `${Math.round(percent)}%` : '—'}`;
  }
}

function render() {
  const usage = readings.get('cpu.usage');
  const status = statusOf(usage);
  // 板型包不提供 → 这一个槽位明说，不再挂着「…」等一次永远不会来的采样
  const missing = usage === undefined && isNotProvided('cpu.usage');

  if (valueEl) {
    valueEl.className = 'cockpit-value';
    if (missing) {
      valueEl.className = 'cockpit-unavailable';
      valueEl.textContent = '不提供';
    } else if (status === 'unavailable') {
      valueEl.className = 'cockpit-unavailable';
      valueEl.textContent = '不可用';
    } else if (status === 'pending') {
      valueEl.className = 'cockpit-pending';
      valueEl.textContent = '…';
    } else {
      if (typeof usage?.value === 'number') lastGood = usage.value;
      const number = typeof usage?.value === 'number' ? usage.value : lastGood;
      if (number === null || number === undefined) {
        valueEl.className = 'cockpit-value cockpit-value--error';
        valueEl.textContent = '—';
      } else {
        valueEl.textContent = number.toFixed(1);
        if (status === 'stale') valueEl.className = 'cockpit-value cockpit-value--stale';
        if (status === 'error') valueEl.className = 'cockpit-value cockpit-value--error';
      }
    }
  }

  let peak = null;
  for (const index of coreIndexes()) {
    const core = readings.get(`cpu.core.${index}.usage`);
    if (core && typeof core.value === 'number') {
      peak = peak === null ? core.value : Math.max(peak, core.value);
    }
  }
  if (peakEl) peakEl.textContent = peak === null ? '—' : `${peak.toFixed(0)}%`;
  if (totalEl) {
    totalEl.textContent = typeof usage?.value === 'number' ? `${usage.value.toFixed(1)}%` : '—';
  }

  if (noteEl) {
    if (missing) noteEl.textContent = '这块板不提供 CPU 占用';
    else if (status === 'error') {
      // 屏上有旧值才说「显示的是…的值」；没有旧值就是一句「读取失败」
      const number = typeof usage?.value === 'number' ? usage.value : lastGood;
      if (number === null || number === undefined) noteEl.textContent = '读取失败';
      else {
        const at = lastValueAt.get('cpu.usage') ?? (typeof usage?.at === 'number' ? usage.at : Date.now());
        noteEl.textContent = errorPrevText(at);
      }
    } else if (status === 'stale') noteEl.textContent = staleText(usage.at);
    else if (status === 'unavailable') noteEl.textContent = '这块板上读不到 CPU 占用';
    else if (status === 'pending') noteEl.textContent = '等待第一次采样';
    else noteEl.textContent = `采样 ${ageText(usage.at)}`;
  }

  renderBars();
}

subscribeWithRetry('pattern', CORE_USAGE_PATTERN, (reading) => {
  if (!reading || typeof reading.tag !== 'string') return;
  readings.set(reading.tag, reading);
  render();
});
subscribeWithRetry('name', 'cpu.usage', (reading) => {
  if (
    reading &&
    reading.status === 'ok' &&
    reading.value !== null &&
    reading.value !== undefined &&
    typeof reading.at === 'number'
  ) {
    lastValueAt.set('cpu.usage', reading.at);
  }
  readings.set('cpu.usage', reading);
  render();
});

readDegradation(['cpu.usage'], render);

setInterval(render, 1000);
render();
