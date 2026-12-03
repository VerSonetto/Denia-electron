import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import * as api from '../api'
import { t, getLocale } from '../i18n'
import { IconArrowLeft, IconRefresh } from '../components/icons'
import type { UsageRange, UsageSnapshot } from '../types'
import {
  USAGE_RANGE_LABELS,
  axisLabelIndexes,
  barShare,
  cacheHitText,
  chartBucketSize,
  chartCeiling,
  chartPoints,
  formatCount,
  formatTokens,
  fullDateText,
  heatmapColumns,
  modelLabel,
  monthLabels,
  sessionLabel,
  shareText,
  shortDateText,
  totalTokensOf,
  usageSegments,
} from '../usage'
import styles from './UsagePage.module.css'

/**
 * 页面级快照缓存。
 *
 * 切换设置分类会卸载这一页,再回来时没必要从空骨架重来;同一区间也已经在
 * 服务端折叠过一遍。先渲染上次的结果,再静默刷新,是"看起来快"和"数据不旧"
 * 之间最稳的折中。
 */
const snapshotCache = new Map<UsageRange, UsageSnapshot>()

/** 页头时间戳:只给到分钟,避免每次刷新都跳秒。 */
function updatedAtText(at: number, locale: string): string {
  return new Intl.DateTimeFormat(locale.startsWith('zh') ? 'zh-CN' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(at))
}

/**
 * 用量统计页。
 *
 * 三段回答三个不同的问题,顺序不能换:
 *
 * 1. **总览**(全量):一共花了多少、跨了多少天、最忙的一天是哪天。它不随区间
 *    收窄 —— 用户点开"今天"时仍然想看到累计刻度,否则数字忽大忽小。
 * 2. **构成条**:同样的总量拆成未缓存输入 / 缓存读 / 输出。用量是三个数,
 *    读成一条比例才是"贵在哪":缓存占大半说明上下文被复用,输出占大半说明
 *    在长篇生成。
 * 3. **区间**:每日趋势、模型与会话排行跟着区间走。
 *
 * 热力图夹在各段之间,承担"这一年有没有断档"的时间感。
 */
export default function UsagePage({ onBack, embedded = false }: {
  onBack?: () => void
  /** 嵌在设置页里:去掉自己的页头与返回按钮,版式交给外层。 */
  embedded?: boolean
}) {
  const locale = getLocale()
  const [range, setRange] = useState<UsageRange>('30d')
  const [snapshot, setSnapshot] = useState<UsageSnapshot | null>(
    () => snapshotCache.get('30d') ?? null,
  )
  const [error, setError] = useState<string | null>(null)
  const [loading, setLoading] = useState(() => !snapshotCache.has('30d'))
  const [refreshing, setRefreshing] = useState(false)
  const titleRef = useRef<HTMLHeadingElement>(null)
  /** 只接受最后一次请求的结果:切区间很快时,慢的旧响应不能覆盖新的。 */
  const requestRef = useRef(0)

  const load = useCallback((
    next: UsageRange,
    mode: 'first' | 'background' | 'refresh',
  ) => {
    requestRef.current += 1
    const ticket = requestRef.current
    if (mode === 'first') setLoading(true)
    if (mode === 'refresh') setRefreshing(true)
    api
      .getUsage(next, mode === 'refresh')
      .then((data) => {
        if (requestRef.current !== ticket) return
        snapshotCache.set(next, data)
        setSnapshot(data)
        setError(null)
      })
      .catch((reason: unknown) => {
        if (requestRef.current !== ticket) return
        setError(reason instanceof Error ? reason.message : String(reason))
      })
      .finally(() => {
        if (requestRef.current !== ticket) return
        if (mode === 'first') setLoading(false)
        if (mode === 'refresh') setRefreshing(false)
      })
  }, [])

  useEffect(() => {
    if (!embedded) titleRef.current?.focus({ preventScroll: true })
  }, [embedded])

  useEffect(() => {
    const cached = snapshotCache.get(range)
    load(range, cached === undefined ? 'first' : 'background')
  }, [range, load])

  /** 切区间时立刻决定显示缓存还是骨架,避免旧区间数据顶着新标签闪一下。 */
  const selectRange = (next: UsageRange): void => {
    if (next === range) return
    const cached = snapshotCache.get(next)
    setRange(next)
    setSnapshot(cached ?? null)
    setError(null)
    setLoading(cached === undefined)
  }

  const ranges: UsageRange[] = snapshot?.ranges ?? [range]

  const rangeTabs = snapshot === null ? (
    <div className={styles.tabsSkeleton} aria-hidden>
      {[0, 1, 2, 3].map((index) => (
        <span key={index} className={styles.tabSkeleton} />
      ))}
    </div>
  ) : (
    <div className={styles.tabs} role="tablist" aria-label={t('usageRangeTitle')}>
      {ranges.map((option) => (
        <button
          key={option}
          type="button"
          role="tab"
          aria-selected={range === option}
          className={styles.tab}
          onClick={() => selectRange(option)}
        >
          {t(USAGE_RANGE_LABELS[option] as Parameters<typeof t>[0])}
        </button>
      ))}
    </div>
  )

  return (
    <section
      className={styles.page}
      data-embedded={embedded || undefined}
      aria-labelledby={embedded ? undefined : 'usage-page-title'}
      aria-label={embedded ? t('usagePageTitle') : undefined}
      aria-busy={loading || refreshing}
    >
      <div className={styles.content}>
        <header className={styles.header}>
          <div className={styles.headerTop} data-embedded={embedded || undefined}>
            {embedded ? (
              rangeTabs
            ) : (
              onBack && (
                <button type="button" className={styles.back} onClick={onBack}>
                  <IconArrowLeft size={15} />
                  <span>{t('usageBack')}</span>
                </button>
              )
            )}
            <div className={styles.headerActions}>
              {snapshot !== null && (
                <span className={styles.updated}>
                  {t('usageUpdatedAt', {
                    time: updatedAtText(snapshot.generatedAt, locale),
                  })}
                </span>
              )}
              <button
                type="button"
                className={styles.refresh}
                onClick={() => load(range, 'refresh')}
                disabled={refreshing}
              >
                <IconRefresh
                  size={14}
                  className={refreshing ? styles.spinning : undefined}
                />
                <span>{refreshing ? t('usageRefreshing') : t('usageRefresh')}</span>
              </button>
            </div>
          </div>
          {!embedded && (
            <>
              <div className={styles.titleRow}>
                <h1 id="usage-page-title" ref={titleRef} tabIndex={-1}>
                  {t('usagePageTitle')}
                </h1>
                {snapshot !== null && (
                  <span className={styles.timezone} title={snapshot.timeZone}>
                    {snapshot.timeZone}
                  </span>
                )}
              </div>
              <p className={styles.lede}>{t('usagePageDescription')}</p>
            </>
          )}
        </header>

        {loading && snapshot === null ? (
          <UsageSkeleton range={range} />
        ) : error !== null && snapshot === null ? (
          <div className={styles.error} role="alert">
            <p>{error}</p>
            <button type="button" className={styles.refresh} onClick={() => load(range, 'first')}>
              {t('usageRetry')}
            </button>
          </div>
        ) : snapshot === null ? null : (
          <>
            {error !== null && (
              <p className={styles.errorInline} role="alert">
                {error}
              </p>
            )}
            <LifetimeStrip snapshot={snapshot} locale={locale} />
            <Heatmap snapshot={snapshot} locale={locale} />
            <section className={styles.block} aria-label={t('usageRangeTitle')}>
              {!embedded && (
                <div className={styles.blockHead}>
                  <h2>{t('usageRangeTitle')}</h2>
                  {rangeTabs}
                </div>
              )}
              <RangeOverview snapshot={snapshot} />
              {snapshot.days.length <= 1 ? (
                <DayFocus snapshot={snapshot} locale={locale} />
              ) : (
                <DailyTrend snapshot={snapshot} locale={locale} />
              )}
              <div className={styles.columns}>
                <ModelRanking snapshot={snapshot} />
                <SessionRanking snapshot={snapshot} locale={locale} />
              </div>
            </section>
          </>
        )}
      </div>
    </section>
  )
}

/** 首屏骨架:结构与真实内容一一对应,数据到达时不会跳版。 */
function UsageSkeleton({ range }: { range: UsageRange }) {
  return (
    <div className={styles.skeleton} role="status" aria-label={t('loading')}>
      <div className={styles.skSectionHead} aria-hidden>
        <span className={`${styles.skBlock} ${styles.skTitle}`} />
        <span className={`${styles.skBlock} ${styles.skHint}`} />
      </div>
      <div className={styles.skeletonStrip} aria-hidden>
        {[0, 1, 2, 3].map((index) => (
          <span key={index} className={styles.skStat}>
            <i className={`${styles.skBlock} ${styles.skStatValue}`} />
            <i className={`${styles.skBlock} ${styles.skStatLabel}`} />
          </span>
        ))}
      </div>
      <div className={`${styles.skPanel} ${styles.skHeatPanel}`} aria-hidden>
        <div className={styles.skPanelHead}>
          <span className={`${styles.skBlock} ${styles.skTitle}`} />
          <span className={`${styles.skBlock} ${styles.skLegend}`} />
        </div>
        <div className={styles.skHeatmap}>
          {Array.from({ length: 371 }, (_, index) => (
            <span key={index} className={styles.skHeatCell} />
          ))}
        </div>
      </div>
      <div className={styles.skPanel} aria-hidden>
        <div className={styles.skPanelHead}>
          <span className={`${styles.skBlock} ${styles.skTitle}`} />
          <span className={`${styles.skBlock} ${styles.skHint}`} />
        </div>
        <div className={styles.skOverview}>
          <span className={`${styles.skBlock} ${styles.skTotal}`} />
          <div className={styles.skMeta}>
            {[0, 1, 2, 3].map((index) => (
              <span key={index} className={`${styles.skBlock} ${styles.skMetaItem}`} />
            ))}
          </div>
          <span className={`${styles.skBlock} ${styles.skBar}`} />
          <span className={`${styles.skBlock} ${styles.skFacts}`} />
        </div>
      </div>
      <div className={styles.skPanel} aria-hidden>
        <div className={styles.skPanelHead}>
          <span className={`${styles.skBlock} ${styles.skTitle}`} />
          <span className={`${styles.skBlock} ${styles.skHint}`} />
        </div>
        {range === 'today' ? (
          <div className={styles.skDayFocus}>
            <span className={`${styles.skBlock} ${styles.skCompareBar}`} style={{ width: '88%' }} />
            <span className={`${styles.skBlock} ${styles.skCompareBar}`} style={{ width: '46%' }} />
            <span className={`${styles.skBlock} ${styles.skHint}`} />
          </div>
        ) : (
          <div className={styles.skChart}>
            {Array.from({ length: 24 }, (_, index) => (
              <span
                key={index}
                className={styles.skBarColumn}
                style={{ height: `${18 + ((index * 37) % 68)}%` }}
              />
            ))}
          </div>
        )}
      </div>
      <div className={styles.skeletonColumns} aria-hidden>
        {[0, 1].map((panel) => (
          <div key={panel} className={styles.skPanel}>
            <div className={styles.skPanelHead}>
              <span className={`${styles.skBlock} ${styles.skTitle}`} />
            </div>
            <div className={styles.skRankList}>
              {[0, 1, 2, 3, 4].map((row) => (
                <span key={row} className={`${styles.skBlock} ${styles.skRankRow}`} />
              ))}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}

/** 全量刻度条:不随区间变化,回答"一共多少、多久、最忙哪天"。 */
function LifetimeStrip({ snapshot, locale }: { snapshot: UsageSnapshot; locale: string }) {
  const life = snapshot.lifetime
  const items = [
    {
      key: 'total',
      label: t('usageLifetimeTotal'),
      value: formatTokens(life.totalTokens),
      meta: '',
    },
    {
      key: 'peak',
      label: t('usagePeakDay'),
      value: formatTokens(life.peakDayTokens),
      meta: life.peakDay === null ? '' : shortDateText(life.peakDay, locale),
    },
    {
      key: 'active',
      label: t('usageActiveDays'),
      value: formatCount(life.activeDays),
      meta: t('usageCurrentStreak', { n: formatCount(life.currentStreakDays) }),
    },
    {
      key: 'streak',
      label: t('usageLongestStreak'),
      value: t('usageDaysUnit', { n: formatCount(life.longestStreakDays) }),
      meta: '',
    },
  ]
  return (
    <section className={styles.lifetime} aria-label={t('usageLifetimeTitle')}>
      <div className={styles.sectionHead}>
        <div>
          <h2>{t('usageLifetimeTitle')}</h2>
          <p>{t('usageLifetimeHint')}</p>
        </div>
      </div>
      <div className={styles.strip}>
        {items.map((item) => (
          <div key={item.key} className={styles.stripCell} data-key={item.key}>
            <span className={styles.stripValue}>{item.value}</span>
            <span className={styles.stripLabel}>{item.label}</span>
            {item.meta !== '' && <span className={styles.stripMeta}>{item.meta}</span>}
          </div>
        ))}
      </div>
    </section>
  )
}

/** 热力图:全年每天一格,深浅按当天 token 相对最忙那天的比例。 */
function Heatmap({ snapshot, locale }: { snapshot: UsageSnapshot; locale: string }) {
  const columns = useMemo(() => heatmapColumns(snapshot.heatmap), [snapshot.heatmap])
  const labels = useMemo(() => monthLabels(columns, locale), [columns, locale])
  const activeDays = useMemo(() => {
    let count = 0
    for (const column of columns) {
      for (const cell of column.cells) {
        if (cell !== null && cell.totalTokens > 0) count += 1
      }
    }
    return count
  }, [columns])
  const peak = snapshot.heatmap.maxTokens

  return (
    <section className={styles.block} aria-label={t('usageHeatmapTitle')}>
      <div className={styles.blockHead}>
        <div>
          <h2>{t('usageHeatmapTitle')}</h2>
          <p className={styles.blockHint}>
            {t('usageHeatmapHint', { days: formatCount(activeDays) })}
          </p>
        </div>
        <div className={styles.legend} aria-hidden>
          <span>{t('usageLess')}</span>
          {[0, 1, 2, 3, 4].map((level) => (
            <i key={level} className={styles.legendCell} data-level={level} />
          ))}
          <span>{t('usageMore')}</span>
        </div>
      </div>
      <div className={styles.heatmap}>
        <div className={styles.heatAxis} aria-hidden>
          {['', t('usageWeekdayMon'), '', t('usageWeekdayWed'), '', t('usageWeekdayFri'), ''].map(
            (label, index) => (
              <span key={index}>{label}</span>
            ),
          )}
        </div>
        <div className={styles.heatGridWrap}>
          <div
            className={styles.heatGrid}
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
          >
            {columns.map((column) => (
              <div key={column.weekIndex} className={styles.heatColumn}>
                {column.cells.map((cell, index) =>
                  cell === null ? (
                    <span key={index} className={`${styles.heatCell} ${styles.heatCellBlank}`} />
                  ) : (
                    <span
                      key={index}
                      className={styles.heatCell}
                      data-level={cell.level}
                      title={t('usageHeatCell', {
                        date: fullDateText(cell.date, locale),
                        tokens: formatTokens(cell.totalTokens),
                        requests: formatCount(cell.requests),
                      })}
                    />
                  ),
                )}
              </div>
            ))}
          </div>
          <div
            className={styles.heatMonths}
            style={{ gridTemplateColumns: `repeat(${columns.length}, minmax(0, 1fr))` }}
            aria-hidden
          >
            {labels.map((label) => (
              <span key={label.key} style={{ gridColumn: `span ${label.span}` }}>
                {label.label}
              </span>
            ))}
          </div>
        </div>
      </div>
      <p className={styles.heatFoot}>
        {t('usageHeatRange', {
          from: shortDateText(snapshot.heatmap.startDate, locale),
          to: shortDateText(snapshot.heatmap.endDate, locale),
          peak: formatTokens(peak),
        })}
      </p>
    </section>
  )
}

/** 区间总览:总量 + 三段构成条 + 请求/轮次/缓存命中。 */
function RangeOverview({ snapshot }: { snapshot: UsageSnapshot }) {
  const summary = snapshot.summary
  const total = totalTokensOf(summary)
  const segments = usageSegments(summary)
  const hit = cacheHitText(summary)
  const singleDay = snapshot.days.length <= 1
  const average = snapshot.days.length > 0 ? total / snapshot.days.length : 0
  const perRequest = summary.requests > 0 ? total / summary.requests : 0
  const rangeLabel = t(USAGE_RANGE_LABELS[snapshot.range] as Parameters<typeof t>[0])
  const facts = [
    { key: 'input', label: t('turnUsageInputUncached'), tokens: summary.inputTokens },
    { key: 'cache', label: t('cacheReadTokens'), tokens: summary.cacheReadTokens },
    { key: 'output', label: t('outputTokens'), tokens: summary.outputTokens },
  ]

  return (
    <div className={styles.overview}>
      <div className={styles.overviewHead}>
        <div className={styles.overviewMain}>
          <div className={styles.overviewLabelRow}>
            <span className={styles.rangeChip}>{rangeLabel}</span>
            <span className={styles.overviewLabel}>{t('usageWindowTotal')}</span>
          </div>
          <p className={styles.overviewTotal}>{formatTokens(total)}</p>
          {singleDay ? (
            total > 0 && snapshot.lifetime.totalTokens > 0 ? (
              <p className={styles.overviewSub}>
                {t('usageTodayShare', {
                  share: shareText(total / snapshot.lifetime.totalTokens),
                })}
              </p>
            ) : null
          ) : (
            <p className={styles.overviewSub}>
              {t('usageDailyAverage')} <strong>{formatTokens(average)}</strong>
            </p>
          )}
        </div>
        <dl className={styles.overviewMeta}>
          <div>
            <dt>{t('usageRequests')}</dt>
            <dd>{formatCount(summary.requests)}</dd>
          </div>
          <div>
            <dt>{t('usageTurns')}</dt>
            <dd>{formatCount(summary.turns)}</dd>
          </div>
          <div>
            <dt>{t('usageSessions')}</dt>
            <dd>{formatCount(summary.sessions)}</dd>
          </div>
          {hit !== null && (
            <div>
              <dt>{t('statsCacheHitRate')}</dt>
              <dd>{hit}</dd>
            </div>
          )}
        </dl>
      </div>

      {total > 0 ? (
        <>
          <div className={styles.compositionHead}>
            <span>{t('usageCompositionTitle')}</span>
            <span>{t('usagePerRequest', { tokens: formatTokens(perRequest) })}</span>
          </div>
          <div className={styles.segments} aria-hidden>
            {segments.map((segment) => (
              <span
                key={segment.key}
                className={styles.segment}
                data-segment={segment.key}
                style={{ flexGrow: segment.tokens }}
                title={t(segment.labelKey as Parameters<typeof t>[0])}
              />
            ))}
          </div>
          <ul className={styles.segmentFacts}>
            {facts.map((fact) => (
              <li key={fact.key} className={styles.segmentFact}>
                <i className={styles.factChip} data-segment={fact.key} aria-hidden />
                <span className={styles.factLabel}>{fact.label}</span>
                <span className={styles.factValue}>{formatTokens(fact.tokens)}</span>
                <span className={styles.factShare}>
                  {shareText(total > 0 ? fact.tokens / total : 0)}
                </span>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p className={styles.emptyState}>{t('usageEmptyRange')}</p>
      )}
    </div>
  )
}

/**
 * 单日区间不画趋势:一根柱子说明不了走势,还会把"每日用量"写成废话。
 * 改成把今天放到累计刻度里 —— 和累计日均比高低,并标出是否刷新了最忙一天。
 */
function DayFocus({ snapshot, locale }: { snapshot: UsageSnapshot; locale: string }) {
  const day = snapshot.days[0]
  const today = day?.totalTokens ?? 0
  if (day === undefined || today <= 0) return null
  const lifetime = snapshot.lifetime
  const average = lifetime.activeDays > 0 ? lifetime.totalTokens / lifetime.activeDays : 0
  const scale = Math.max(today, average, 1)
  const percent = average > 0 ? (today / average) * 100 : 0
  const percentText = new Intl.NumberFormat(
    locale.startsWith('zh') ? 'zh-CN' : 'en-US',
    { maximumFractionDigits: percent >= 10 ? 0 : 1 },
  ).format(percent)

  return (
    <div className={styles.dayFocus}>
      <div className={styles.dayFocusHead}>
        <div>
          <h3>{t('usageDayFocusTitle')}</h3>
          <p className={styles.dayFocusHint}>{t('usageDayFocusHint')}</p>
        </div>
        <span className={styles.dayFocusDate}>{fullDateText(day.date, locale)}</span>
      </div>
      <div className={styles.compare}>
        <div className={styles.compareRow}>
          <span className={styles.compareLabel}>{t('usageRangeToday')}</span>
          <span className={styles.compareTrack} aria-hidden>
            <i data-tone="today" style={{ width: `${(today / scale) * 100}%` }} />
          </span>
          <span className={styles.compareValue}>{formatTokens(today)}</span>
        </div>
        <div className={styles.compareRow}>
          <span className={styles.compareLabel}>{t('usageLifetimeDailyAverage')}</span>
          <span className={styles.compareTrack} aria-hidden>
            <i data-tone="average" style={{ width: `${(average / scale) * 100}%` }} />
          </span>
          <span className={styles.compareValue}>{formatTokens(average)}</span>
        </div>
      </div>
      <div className={styles.dayFocusFoot}>
        {percent > 0 && <span>{t('usageTodayVsAverage', { percent: percentText })}</span>}
        {lifetime.peakDay === day.date && (
          <span className={styles.dayBadge}>{t('usageTodayPeakBadge')}</span>
        )}
      </div>
    </div>
  )
}

/**
 * 用量趋势。
 *
 * 手绘堆叠柱而不是引图表库:一条柱状序列不需要坐标系、缩放与交互,拉进来
 * 的依赖会立刻成为首屏最大的一块。柱高按窗口内峰值归一 —— 归一化到全量
 * 峰值会让安静的窗口整片贴地。
 *
 * 粒度由区间长度决定(见 `chartBucketSize`):一个月内一天一柱,更长按周、
 * 按月。标题和均值线都跟着粒度走,避免"每日用量"里立着一周高的柱子。
 */
function DailyTrend({ snapshot, locale }: { snapshot: UsageSnapshot; locale: string }) {
  const points = useMemo(() => chartPoints(snapshot.days), [snapshot.days])
  const bucket = chartBucketSize(snapshot.days.length)
  const ceiling = chartCeiling(points)
  const ticks = useMemo(() => axisLabelIndexes(points.length), [points.length])
  // 每根柱的平均,而不是日历日均:按周/按月分桶时,日均线会贴在底部。
  const average = points.length > 0 ? snapshot.summary.totalTokens / points.length : 0
  if (points.length === 0 || snapshot.summary.totalTokens <= 0) return null
  const title = bucket === 1
    ? t('usageDailyTitle')
    : bucket === 7
      ? t('usageChartWeekly')
      : t('usageChartMonthly')

  return (
    <div className={styles.chart}>
      <div className={styles.chartHead}>
        <h3>{title}</h3>
        <div className={styles.chartStats}>
          <span>{t('usageChartPeak', { tokens: formatTokens(ceiling) })}</span>
          <span>{t('usageChartAverage', { tokens: formatTokens(average) })}</span>
        </div>
      </div>
      <div className={styles.chartLegend} aria-hidden>
        <span><i data-segment="uncached" />{t('turnUsageInputUncached')}</span>
        <span><i data-segment="cache" />{t('cacheReadTokens')}</span>
        <span><i data-segment="output" />{t('outputTokens')}</span>
      </div>
      <div className={styles.chartBody}>
        {average > 0 && (
          <span
            className={styles.chartAverage}
            style={{ bottom: `${Math.min(100, barShare(average, ceiling) * 100)}%` }}
            title={t('usageChartAverage', { tokens: formatTokens(average) })}
            aria-hidden
          />
        )}
        <div className={styles.bars}>
          {points.map((point) => (
            <span
              key={point.date}
              className={styles.barSlot}
              data-empty={point.total === 0}
              title={t('usageDayCell', {
                date:
                  point.days > 1
                    ? `${shortDateText(point.date, locale)} — ${shortDateText(point.endDate, locale)}`
                    : fullDateText(point.date, locale),
                tokens: formatTokens(point.total),
              })}
            >
              <span
                className={styles.bar}
                style={{ height: `${Math.max(point.total > 0 ? 3 : 1, barShare(point.total, ceiling) * 100)}%` }}
              >
                <i data-segment="output" style={{ flexGrow: point.output }} />
                <i data-segment="cache" style={{ flexGrow: point.cache }} />
                <i data-segment="uncached" style={{ flexGrow: point.input }} />
              </span>
            </span>
          ))}
        </div>
      </div>
      <div className={styles.chartAxis} aria-hidden>
        {points.map((point, index) =>
          ticks.includes(index) ? (
            <span key={point.date} style={{ left: `${(index / Math.max(1, points.length - 1)) * 100}%` }}>
              {shortDateText(point.date, locale)}
            </span>
          ) : null,
        )}
      </div>
    </div>
  )
}

/** 模型排行:按计费 token 排序,条长相对榜首。 */
function ModelRanking({ snapshot }: { snapshot: UsageSnapshot }) {
  // 只上报了请求、没有计费 token 的行不进排行:用户看的是"钱花在哪"。
  const rows = snapshot.models.filter((row) => row.totalTokens > 0).slice(0, 8)
  const top = rows[0]?.totalTokens ?? 0
  return (
    <div className={styles.rank}>
      <div className={styles.rankHead}>
        <h3>{t('usageModelsTitle')}</h3>
        <span className={styles.rankHint}>{t('usageModelsHint')}</span>
      </div>
      {rows.length === 0 ? (
        <p className={styles.emptyState}>{t('usageEmptyRange')}</p>
      ) : (
        <ol className={styles.rankList}>
          {rows.map((row, index) => (
            <li
              key={`${row.provider}\u0000${row.model}`}
              className={styles.rankRow}
              data-top={index === 0 || undefined}
            >
              <span className={styles.rankIndex}>{String(index + 1).padStart(2, '0')}</span>
              <div className={styles.rankBody}>
                <div className={styles.rankTop}>
                  <span
                    className={styles.rankName}
                    title={modelLabel(row.provider, row.model)}
                  >
                    {row.model}
                  </span>
                  <span className={styles.rankValue}>{formatTokens(row.totalTokens)}</span>
                  <span className={styles.rankShare}>{shareText(row.share)}</span>
                </div>
                <div className={styles.rankTrack} aria-hidden>
                  <span
                    className={styles.rankFill}
                    data-tone="model"
                    style={{ width: `${barShare(row.totalTokens, top) * 100}%` }}
                  />
                </div>
                <span className={styles.rankMeta}>
                  {row.provider} · {t('usageRequestsCount', { n: formatCount(row.requests) })}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** 会话排行:同一份用量按会话归属,回答"哪个会话最贵"。 */
function SessionRanking({ snapshot, locale }: { snapshot: UsageSnapshot; locale: string }) {
  // 同模型榜:零 token 的会话不占排行位置。
  const rows = snapshot.sessions.filter((row) => row.totalTokens > 0).slice(0, 8)
  const top = rows[0]?.totalTokens ?? 0
  return (
    <div className={styles.rank}>
      <div className={styles.rankHead}>
        <h3>{t('usageSessionsTitle')}</h3>
        <span className={styles.rankHint}>{t('usageSessionsHint')}</span>
      </div>
      {rows.length === 0 ? (
        <p className={styles.emptyState}>{t('usageEmptyRange')}</p>
      ) : (
        <ol className={styles.rankList}>
          {rows.map((row, index) => (
            <li
              key={row.id}
              className={styles.rankRow}
              data-top={index === 0 || undefined}
            >
              <span className={styles.rankIndex}>{String(index + 1).padStart(2, '0')}</span>
              <div className={styles.rankBody}>
                <div className={styles.rankTop}>
                  <span className={styles.rankName} title={sessionLabel(row)}>
                    {sessionLabel(row)}
                  </span>
                  <span className={styles.rankValue}>{formatTokens(row.totalTokens)}</span>
                  {row.subagent && <span className={styles.chip}>{t('usageSubagent')}</span>}
                </div>
                <div className={styles.rankTrack} aria-hidden>
                  <span
                    className={styles.rankFill}
                    data-tone="session"
                    style={{ width: `${barShare(row.totalTokens, top) * 100}%` }}
                  />
                </div>
                <span className={styles.rankMeta}>
                  {relativeDay(row.updatedAt, locale)} ·{' '}
                  {t('usageRequestsCount', { n: formatCount(row.requests) })}
                </span>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  )
}

/** 会话行的"最近活动";只给日期,不做到分钟级的相对时间。 */
function relativeDay(at: number, locale: string): string {
  if (at <= 0) return '—'
  return new Intl.DateTimeFormat(locale.startsWith('zh') ? 'zh-CN' : 'en-US', {
    month: 'numeric',
    day: 'numeric',
  }).format(new Date(at))
}
