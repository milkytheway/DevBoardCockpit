/**
 * CPU card: one number and per-core bars.
 *
 * The card deliberately does NOT draw a gauge, a sparkline or min/p95/max:
 * those live in the host detail panel (see docs/UI设计/11). One readout, one
 * auxiliary form, one status line.
 */

const valueEl = document.getElementById('value');
const groupsEl = document.getElementById('groups');
const noteEl = document.getElementById('note');

const readings = new Map();
let lastGood = null;

// The cores come from the readings, not from a constant: one cell per core
// that the board really has (a 4-core board gets 4 cells, a 12-core board
// gets 12). The pack's `proc_stat` reader emits one `cpu.core.<n>.usage`
// (and one `cpu.core.<n>.cluster`) per core that `/proc/stat` reports.
const CORE_USAGE_PATTERN = 'cpu.core.*.usage';
const CORE_CLUSTER_PATTERN = 'cpu.core.*.cluster';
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

function noteFor(reading) {
  const status = statusOf(reading);
  if (reading === undefined && isNotProvided('cpu.usage')) return '这块板不提供 CPU 占用';
  if (status === 'unavailable') return '这块板上读不到 CPU 占用';
  if (status === 'pending') return '等待第一次采样';
  if (status === 'error') {
    // 屏上有旧值才说「显示的是…的值」；没有旧值就是一句「读取失败」
    const number = typeof reading?.value === 'number' ? reading.value : lastGood;
    if (number === null || number === undefined) return '读取失败';
    const at = lastValueAt.get('cpu.usage') ?? (typeof reading?.at === 'number' ? reading.at : Date.now());
    return errorPrevText(at);
  }
  if (status === 'stale') return staleText(reading.at);
  return `采样 ${ageText(reading.at)} · 每核分布`;
}

function setValue(reading) {
  if (!valueEl) return;
  const status = statusOf(reading);

  valueEl.className = 'cockpit-value';
  valueEl.textContent = '—';

  if (reading === undefined && isNotProvided('cpu.usage')) {
    valueEl.className = 'cockpit-unavailable';
    valueEl.textContent = '不提供';
    return;
  }
  if (status === 'unavailable') {
    valueEl.className = 'cockpit-unavailable';
    valueEl.textContent = '不可用';
    return;
  }
  if (status === 'pending') {
    valueEl.className = 'cockpit-pending';
    valueEl.textContent = '…';
    return;
  }
  if (typeof reading?.value === 'number') lastGood = reading.value;
  const number = typeof reading?.value === 'number' ? reading.value : lastGood;
  if (number === null || number === undefined) {
    valueEl.className = 'cockpit-value cockpit-value--error';
    valueEl.textContent = '—';
    return;
  }
  valueEl.textContent = number.toFixed(1);
  if (status === 'stale') valueEl.className = 'cockpit-value cockpit-value--stale';
  if (status === 'error') valueEl.className = 'cockpit-value cockpit-value--error';
}

function coreFillClass(value) {
  if (typeof value !== 'number') return 'cpu__bar-fill';
  if (value >= 85) return 'cpu__bar-fill is-danger';
  if (value >= 60) return 'cpu__bar-fill is-warn';
  return 'cpu__bar-fill';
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

function renderGroups() {
  if (!groupsEl) return;
  groupsEl.replaceChildren();

  const clusters = new Map();
  for (const index of coreIndexes()) {
    const cluster = readings.get(`cpu.core.${index}.cluster`);
    const label = cluster && typeof cluster.value === 'string' ? cluster.value : '核心';
    if (!clusters.has(label)) clusters.set(label, []);
    clusters.get(label).push(index);
  }
  // Before the first reading there is nothing to draw: the card waits instead
  // of inventing cores (the headline keeps its pending presentation).

  for (const [label, indexes] of clusters) {
    const group = document.createElement('div');
    group.className = 'cpu__group';

    const heading = document.createElement('span');
    heading.className = 'cpu__group-label';
    heading.textContent = label;
    group.append(heading);

    const bars = document.createElement('div');
    bars.className = 'cpu__bars';
    for (const index of indexes) {
      const reading = readings.get(`cpu.core.${index}.usage`);
      const percent =
        reading && typeof reading.value === 'number' ? Math.max(0, Math.min(100, reading.value)) : 0;

      const column = document.createElement('div');
      column.className = 'cpu__bar';
      column.title = `核心 ${index}`;

      const track = document.createElement('div');
      track.className = 'cpu__bar-track';
      const fill = document.createElement('div');
      fill.className = coreFillClass(reading?.value);
      fill.style.height = `${percent}%`;
      track.append(fill);

      const caption = document.createElement('span');
      caption.className = 'cpu__bar-value';
      caption.textContent = reading && typeof reading.value === 'number' ? `${Math.round(percent)}%` : '—';

      column.append(track, caption);
      bars.append(column);
    }

    group.append(bars);
    groupsEl.append(group);
  }
}

function update() {
  const reading = readings.get('cpu.usage');
  setValue(reading);
  if (noteEl) noteEl.textContent = noteFor(reading);
  renderGroups();
}

subscribeWithRetry('pattern', CORE_USAGE_PATTERN, (reading) => {
  if (!reading || typeof reading.tag !== 'string') return;
  readings.set(reading.tag, reading);
  update();
});
subscribeWithRetry('pattern', CORE_CLUSTER_PATTERN, (reading) => {
  if (!reading || typeof reading.tag !== 'string') return;
  readings.set(reading.tag, reading);
  update();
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
  update();
});

readDegradation(['cpu.usage'], update);

setInterval(() => {
  const reading = readings.get('cpu.usage');
  if (noteEl && reading) noteEl.textContent = noteFor(reading);
}, 1000);

update();
