/**
 * Display metadata for the cards the host knows about.
 *
 * The host never inspects a card's internals — the manifest only carries the
 * machine identity (`cpu-usage`). This module turns that id into the words
 * and the pictogram the shell draws in its chrome, the detail panel and the
 * card library. An unknown card falls back to its raw id, so a card the AI
 * just wrote still looks intentional.
 */
import type { Localised } from './i18n';
import { DEFAULT_WORKBENCH } from '../../shared/layout';

export type CardTone = 'blue' | 'violet' | 'green' | 'amber' | 'cyan' | 'rose' | 'slate';

/** The sidebar buckets, in display order. */
export const CARD_GROUPS = [
  { 'zh-Hans': '性能', en: 'Performance' },
  { 'zh-Hans': '内存与温度', en: 'Memory and temperature' },
  { 'zh-Hans': '系统', en: 'System' },
  { 'zh-Hans': '自定义', en: 'Custom' },
] as const satisfies readonly Localised[];
export type CardGroup = Localised;

export interface CardLook {
  /** Human name shown in the card chrome. */
  name: Localised;
  /** One line: what the card is for. */
  note: Localised;
  /** Icon family drawn by the shell. */
  icon: 'cpu' | 'gpu' | 'memory' | 'thermal' | 'board' | 'activity' | 'bolt';
  /** Accent used for the icon tile and the card's left edge. */
  tone: CardTone;
  /** Which sidebar bucket the card belongs to. */
  group: Localised;
  /**
   * The tags this card is expected to read.
   *
   * The renderer cannot read a card's manifest (the card lives in an opaque
   * iframe, and the host does not expose manifests over IPC). This list is
   * display metadata for the built-in cards only; an unknown card shows an
   * honest "the host does not disclose its tag list" note in the detail panel.
   */
  tags: string[];
}

const LOOKS: Record<string, CardLook> = {
  'cpu-usage': {
    name: { 'zh-Hans': 'CPU 占用', en: 'CPU usage' },
    // **The note describes the card, not one board** — the card draws a bar
    // per core it is given, and a board can have any number of cores. A
    // hard-coded core count of 8 was wrong on every other board.
    note: { 'zh-Hans': '总占用 · 每核分布', en: 'Total usage · per core' },
    icon: 'cpu',
    tone: 'blue',
    group: { 'zh-Hans': '性能', en: 'Performance' },
    tags: ['cpu.usage', 'cpu.governor'],
  },
  'core-load': {
    name: { 'zh-Hans': '核心负载', en: 'Core load' },
    note: { 'zh-Hans': 'A55 / A76 逐核负载', en: 'Per-core load on A55 / A76' },
    icon: 'activity',
    tone: 'cyan',
    group: { 'zh-Hans': '性能', en: 'Performance' },
    tags: ['cpu.usage', 'cpu.core.*.usage', 'cpu.core.*.cluster'],
  },
  'gpu-npu': {
    name: { 'zh-Hans': 'GPU / NPU', en: 'GPU / NPU' },
    note: { 'zh-Hans': '负载 · 频率 · 温度', en: 'Load · frequency · temperature' },
    icon: 'gpu',
    tone: 'violet',
    group: { 'zh-Hans': '性能', en: 'Performance' },
    tags: ['gpu.usage', 'gpu.freq_hz', 'npu.usage', 'temp.gpu', 'temp.npu'],
  },
  memory: {
    name: { 'zh-Hans': '内存', en: 'Memory' },
    note: { 'zh-Hans': '已用 / 可用 · 采样趋势', en: 'Used / available · sampled over time' },
    icon: 'memory',
    tone: 'green',
    group: { 'zh-Hans': '内存与温度', en: 'Memory and temperature' },
    tags: ['mem.usage', 'mem.used_bytes', 'mem.total_bytes', 'mem.available_bytes'],
  },
  thermal: {
    name: { 'zh-Hans': '温度', en: 'Temperature' },
    note: { 'zh-Hans': 'SoC / GPU / NPU 温区', en: 'SoC / GPU / NPU zones' },
    icon: 'thermal',
    tone: 'amber',
    group: { 'zh-Hans': '内存与温度', en: 'Memory and temperature' },
    tags: ['temp.soc', 'temp.gpu', 'temp.npu'],
  },
  'board-identity': {
    name: { 'zh-Hans': '板卡身份', en: 'Board identity' },
    note: { 'zh-Hans': '型号 · 调频 · 频率', en: 'Model · governor · frequency' },
    icon: 'board',
    tone: 'rose',
    group: { 'zh-Hans': '系统', en: 'System' },
    tags: ['board.model', 'cpu.governor', 'gpu.freq_hz'],
  },
  'build-deploy': {
    name: { 'zh-Hans': '编译上板', en: 'Build and deploy' },
    note: { 'zh-Hans': '流程 · 编译 / 上传 / 运行', en: 'Workflow · compile / upload / run' },
    icon: 'activity',
    tone: 'blue',
    group: { 'zh-Hans': '系统', en: 'System' },
    tags: [],
  },
  workflows: {
    name: { 'zh-Hans': '流程', en: 'Workflows' },
    note: { 'zh-Hans': '体检 · 自检 · 抓帧 · 测速', en: 'Health check · self test · capture · benchmark' },
    icon: 'activity',
    tone: 'cyan',
    group: { 'zh-Hans': '系统', en: 'System' },
    tags: [],
  },
  'board-hardware': {
    name: { 'zh-Hans': '板卡硬件', en: 'Board hardware' },
    note: { 'zh-Hans': '手册清单 · 参考', en: 'Manual inventory · reference' },
    icon: 'board',
    tone: 'slate',
    group: { 'zh-Hans': '系统', en: 'System' },
    tags: ['board.model'],
  },
  'board-actions': {
    name: { 'zh-Hans': '板级操作', en: 'Board actions' },
    note: { 'zh-Hans': 'LED · 背光 · 调频', en: 'LED · backlight · governor' },
    icon: 'bolt',
    tone: 'amber',
    group: { 'zh-Hans': '系统', en: 'System' },
    tags: ['cpu.governor', 'custom.rk3588-atk.backlight.brightness'],
  },
  'boot-log': {
    name: { 'zh-Hans': '启动日志', en: 'Boot log' },
    note: { 'zh-Hans': '内核启动信息', en: 'Kernel boot messages' },
    icon: 'activity',
    tone: 'cyan',
    group: { 'zh-Hans': '系统', en: 'System' },
    tags: [],
  },
};

const FALLBACK: CardLook = {
  name: { 'zh-Hans': '自定义卡片', en: 'Custom card' },
  note: { 'zh-Hans': '自定义', en: 'Custom' },
  icon: 'activity',
  tone: 'slate',
  group: { 'zh-Hans': '自定义', en: 'Custom' },
  tags: [],
};

/**
 * The display metadata for a card.
 *
 * An unknown card falls back to its raw id, so a card the AI just wrote
 * still looks intentional.
 *
 * The text is returned in both languages. The caller picks, because the
 * component knows the active locale.
 */
export function cardLook(cardId: string): CardLook {
  const look = LOOKS[cardId];
  if (look === undefined) {
    return { ...FALLBACK, name: { 'zh-Hans': cardId, en: cardId } };
  }
  return look;
}

/** CSS custom property value for the card's accent. */
export function cardToneVar(tone: CardTone): string {
  switch (tone) {
    case 'blue':
      return 'var(--cockpit-accent)';
    case 'violet':
      return 'var(--cockpit-accent-2)';
    case 'green':
      return 'var(--cockpit-ok)';
    case 'amber':
      return 'var(--cockpit-warn)';
    case 'cyan':
      return 'var(--cockpit-series-3)';
    case 'rose':
      return 'var(--cockpit-danger)';
    default:
      return 'var(--cockpit-text-dim)';
  }
}

/**
 * The reading cards the **default layout** places — the ones the "Set up
 * the default cards" button puts on the workbench. Display metadata, like `LOOKS` above: the host owns
 * the default layout itself (`layoutResetDefault`); the renderer only needs
 * to know which of those cards *read* something, to decide whether the
 * offer is worth showing on the board that is connected.
 *
 * → **It is the host's list, not a copy** ✓ (`DEFAULT_WORKBENCH` in
 *   `shared/layout.ts` ✓): measured while integrating (2026-12-06), a hand
 *   copy here named another card → the button could be hidden on a board
 *   the host would have laid out ✓, or shown for a layout that stays empty ✗.
 */
export const DEFAULT_READING_CARDS: readonly string[] = DEFAULT_WORKBENCH.map((entry) => entry.cardId);

/** The slice of a card instance the fit decision needs. */
export interface CardFitInfo {
  cardId: string;
  /**
   * The read patterns this board's pack does not provide
   * (`CardInstanceInfo.unsupportedTags`; a host that does not send the field
   * yet is treated as "all provided" — no information means no complaint).
   */
  unsupportedTags?: string[];
}

/**
 * Is at least one of the default reading cards supported by this board?
 *
 * → **No board connected** (no card info at all) → **yes** ✓ — the offer is
 *   shown ✓.
 * → **Every default reading card lacks its tags on this board** → **no** ✓ —
 *   placing them would fill the workbench with "not provided" readings.
 * → A supported card that is **not** a default reading card does not count ✓ —
 *   the button offers the *default* cards ✓.
 */
export function hasSupportedDefaultCard(cards: readonly CardFitInfo[]): boolean {
  return DEFAULT_READING_CARDS.some((cardId) =>
    cards.some((card) => card.cardId === cardId && (card.unsupportedTags ?? []).length === 0),
  );
}

/**
 * The name a card is shown under, in both languages ✓.
 *
 * → **The manifest's display name first** ✓ (the card author's word ✓) → the
 *   built-in wording of `cards.ts` only when the manifest does not carry a
 *   name ✓ (an empty name counts as no name ✓). A manifest name is one
 *   string, so it is the same word in both locales ✓.
 */
export function cardNameOf(card: { cardId: string; name?: string }): Localised {
  const manifestName = typeof card.name === 'string' ? card.name.trim() : '';
  if (manifestName.length > 0) return { 'zh-Hans': manifestName, en: manifestName };
  return cardLook(card.cardId).name;
}
