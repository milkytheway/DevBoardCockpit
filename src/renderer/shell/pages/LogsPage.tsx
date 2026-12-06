import type { ActivityEntry, ActivityLevel } from '../types';
import { useT, type Localised } from '../i18n';
import { CopyIcon, ListIcon } from '../Icons';

/**
 * **Interface wording** —— every string the user can read is in this table ✓.
 *
 * Each entry sits next to the code that uses it, and `t()` picks the one for
 * the active locale ✓.
 */
const strings = {
  title: { 'zh-Hans': '运行日志', en: 'Activity log' },
  entriesCount: { 'zh-Hans': '条记录', en: 'entries' },
  errorsCount: { 'zh-Hans': '条错误', en: 'errors' },
  levelInfo: { 'zh-Hans': '信息', en: 'Info' },
  levelWarn: { 'zh-Hans': '警告', en: 'Warn' },
  levelError: { 'zh-Hans': '错误', en: 'Error' },
  emptyTitle: { 'zh-Hans': '还没有记录', en: 'Nothing recorded yet' },
  emptyFilterTitle: { 'zh-Hans': '这个筛选下没有记录', en: 'Nothing recorded under this filter' },
  copyRow: { 'zh-Hans': '复制这一条', en: 'Copy this entry' },
} satisfies Record<string, Localised>;

/**
 * The log page: what the host did, newest first.
 *
 * ── the host's own story, not the board's data ──
 *
 * Readings belong to the cards. This stream is the **host's** story:
 * sessions opened, cards scanned, transfers done. It is the page you open
 * when something did not happen and you want to know why.
 */
const LEVEL_LABEL: Record<ActivityLevel, Localised> = {
  info: strings.levelInfo,
  warn: strings.levelWarn,
  error: strings.levelError,
};

/**
 * The stamp of an entry.
 *
 * → **A time alone says nothing the morning after** ✗ — the page is opened
 *   the next day and 「14:03:22」 cannot say *which* day a failure happened
 *   ✓ → an entry that is not from today carries its date ✓.
 */
function stampOf(at: number): string {
  const date = new Date(at);
  const sameDay = date.toDateString() === new Date().toDateString();
  return sameDay ? date.toLocaleTimeString() : date.toLocaleString();
}

export function LogsPage({
  activity,
  filter,
}: {
  activity: ActivityEntry[];
  filter: 'all' | ActivityLevel;
}): JSX.Element {
  const t = useT();
  const shown = filter === 'all' ? activity : activity.filter((entry) => entry.level === filter);
  const errors = activity.filter((entry) => entry.level === 'error').length;

  /** `<time> <level> <message>` — the row as it reads, for whoever is asked next. */
  const copyRow = (stamp: string, level: ActivityLevel, message: string): void => {
    const clipboard = navigator.clipboard;
    if (!clipboard?.writeText) return;
    // Failures stay silent — a clipboard that refuses to copy must not turn
    // the log page into the second failure it reports.
    void clipboard.writeText(`${stamp} ${t(LEVEL_LABEL[level])} ${message}`).then(
      () => undefined,
      () => undefined,
    );
  };

  return (
    <div className="page page--logs">
      <header className="page-head">
        <div className="page-head__text">
          <span className="page-head__eyebrow">ACTIVITY</span>
          <h1 className="page-head__title">{t(strings.title)}</h1>
          <p className="page-head__sub">
            {activity.length} {t(strings.entriesCount)} · {errors} {t(strings.errorsCount)}
          </p>
        </div>
      </header>

      {shown.length === 0 ? (
        <div className="page-empty">
          <span className="page-empty__icon" aria-hidden>
            <ListIcon size={26} />
          </span>
          <h2>{activity.length === 0 ? t(strings.emptyTitle) : t(strings.emptyFilterTitle)}</h2>
        </div>
      ) : (
        <ol className="log-list">
          {shown.map((entry) => {
            const stamp = stampOf(entry.at);
            return (
              <li key={entry.id} className={`log-row log-row--${entry.level}`}>
                <span className={`log-row__rail live-dot--${entry.level === 'error' ? 'danger' : entry.level === 'warn' ? 'warn' : 'ok'}`} aria-hidden />
                <span className={`log-row__level log-row__level--${entry.level}`}>
                  {t(LEVEL_LABEL[entry.level])}
                </span>
                <span className="log-row__message">{entry.message}</span>
                {/* The stamp and its copy button share the last grid cell —
                    the row itself keeps its four columns. */}
                <span className="log-row__meta" style={{ display: 'flex', alignItems: 'center', gap: 4 }}>
                  <time className="log-row__time mono">{stamp}</time>
                  <button
                    type="button"
                    className="icon-btn icon-btn--quiet"
                    aria-label={t(strings.copyRow)}
                    title={t(strings.copyRow)}
                    onClick={() => copyRow(stamp, entry.level, entry.message)}
                  >
                    <CopyIcon size={12} />
                  </button>
                </span>
              </li>
            );
          })}
        </ol>
      )}
    </div>
  );
}
