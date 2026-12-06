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

/** 一行辅助读数：五个状态各说各的话（词与主读数一致） */
function renderRow(element, name, noun, fmt) {
  if (!element) return;
  const reading = readings.get(name);
  const status = statusOf(reading);
  element.title = '';
  if (reading === undefined && isNotProvided(name)) {
    element.textContent = '不提供';
    element.title = notProvidedText(noun);
    return;
  }
  if (status === 'unavailable') {
    element.textContent = '不可用';
    element.title = cannotReadText(noun);
    return;
  }
  if (status === 'error') {
    element.textContent = '读取失败';
    return;
  }
  if (reading && (status === 'ok' || status === 'stale')) {
    const text = fmt(reading.value);
    if (text !== null) {
      element.textContent = text;
      if (status === 'stale') element.title = staleText(reading.at);
      return;
    }
  }
  element.textContent = '…';
}

function render() {
  const model = readings.get('board.model');
  const status = statusOf(model);
  // 板型包不提供 → 这一个槽位明说，不再挂着「…」等一次永远不会来的采样
  const missing = model === undefined && isNotProvided('board.model');

  if (modelEl) {
    modelEl.className = 'board__model';
    modelEl.title = '';
    if (missing) {
      modelEl.textContent = '不提供';
    } else if (status === 'unavailable') {
      modelEl.textContent = '不可用';
    } else if (status === 'pending') {
      modelEl.textContent = '…';
    } else if (model && typeof model.value === 'string') {
      // 型号是这张卡的全部内容：完整给出，不截断（悬停可见完整串）
      modelEl.textContent = model.value;
      modelEl.title = model.value;
      if (status === 'stale') modelEl.title = `${model.value}（${staleText(model.at)}）`;
    } else {
      modelEl.textContent = '—';
    }
  }

  renderRow(governorEl, 'cpu.governor', '调频策略', (value) =>
    typeof value === 'string' ? value : null,
  );
  renderRow(freqEl, 'gpu.freq_hz', 'GPU 频率', (value) =>
    typeof value === 'number' ? fmtFreq(value) : null,
  );

  if (noteEl) {
    if (missing) noteEl.textContent = '这块板不提供板型号';
    else if (status === 'error') {
      // 屏上有旧值才说「显示的是…的值」；没有旧值就是一句「读取失败」
      if (model && typeof model.value === 'string') {
        const at = lastValueAt.get('board.model') ?? (typeof model.at === 'number' ? model.at : Date.now());
        noteEl.textContent = errorPrevText(at);
      } else noteEl.textContent = '读取失败';
    } else if (status === 'stale') noteEl.textContent = staleText(model.at);
    else if (status === 'unavailable') noteEl.textContent = '这块板上读不到板型号';
    else if (status === 'pending') noteEl.textContent = '等待第一次采样';
    else noteEl.textContent = `采样 ${ageText(model.at)}`;
  }
}

for (const name of ['board.model', 'cpu.governor', 'gpu.freq_hz']) {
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

readDegradation(['board.model', 'cpu.governor', 'gpu.freq_hz'], render);

setInterval(render, 1000);
render();
