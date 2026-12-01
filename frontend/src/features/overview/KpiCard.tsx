import type { EChartsOption } from "echarts";
import { useMemo } from "react";
import type { Overview, OverviewCard, OverviewMetric } from "../../api/client";
import { Chart } from "../../shared/Chart";
import { percent, percentValue } from "../../shared/format";
import { t } from "../../shared/i18n";
import { ChangePp } from "./ChangePp";
import { bucketLabel } from "./period";

/** "Сейчас" a solid line, "прошлый период" a dashed grey one, "обычно" a light wide band behind them. */
export const SERIES = {
  current: { color: "#38bdf8", width: 2.5 },
  previous: { color: "#94a3b8", width: 1.5, dash: [5, 4] },
  usual: { color: "#e2e8f0", width: 9, opacity: 0.2 },
} as const;

const AXIS = "#64748b";
const toPercent = (v: number | null) => (v === null ? null : Math.round(v * 1000) / 10);

/** A sample of the line of a series for the tooltip. */
function sample(kind: keyof typeof SERIES): string {
  if (kind === "usual")
    return `<span style="display:inline-block;width:18px;height:8px;border-radius:4px;background:${SERIES.usual.color};opacity:.35"></span>`;
  if (kind === "previous")
    return `<span style="display:inline-block;width:18px;border-top:2px dashed ${SERIES.previous.color};vertical-align:middle"></span>`;
  return `<span style="display:inline-block;width:18px;border-top:3px solid ${SERIES.current.color};vertical-align:middle"></span>`;
}

function chartOption(card: OverviewCard, overview: Overview): EChartsOption {
  const labels = overview.buckets.map((b) => b.label);
  const last = labels.length - 1;
  const middle = Math.round(last / 2);
  const values = {
    current: card.series.map(toPercent),
    previous: card.previous_series.map(toPercent),
    usual: card.usual_series.map(toPercent),
  };
  const line = (kind: keyof typeof SERIES, z: number) => {
    const style = SERIES[kind];
    return {
      name: t.overview[kind],
      type: "line" as const,
      data: values[kind],
      z,
      showSymbol: false,
      connectNulls: false,
      lineStyle: {
        color: style.color,
        width: style.width,
        type: "dash" in style ? [...style.dash] : ("solid" as const),
        opacity: "opacity" in style ? style.opacity : 1,
        cap: "round" as const,
      },
      itemStyle: { color: style.color },
      emphasis: { disabled: true },
    };
  };
  return {
    animation: false,
    grid: { left: 40, right: 6, top: 12, bottom: 20 },
    tooltip: {
      trigger: "axis",
      confine: true, // inside the card: the chart is small
      backgroundColor: "#0f172a",
      borderColor: "#334155",
      textStyle: { color: "#e2e8f0", fontSize: 12 },
      axisPointer: { type: "line", lineStyle: { color: "#475569" } },
      formatter: (params: unknown) => {
        const index = (Array.isArray(params) ? params[0] : params)?.dataIndex ?? 0;
        const bucket = overview.buckets[index];
        const row = (kind: keyof typeof SERIES) =>
          `<div style="display:flex;align-items:center;gap:8px;justify-content:space-between">` +
          `<span>${sample(kind)} ${t.overview[kind]}</span><b>${percentValue(values[kind][index], 1)}</b></div>`;
        return `<div style="min-width:180px"><div style="margin-bottom:4px;color:#94a3b8">${bucket ? bucketLabel(bucket, overview.period) : ""}</div>${row("current")}${row("previous")}${row("usual")}</div>`;
      },
    },
    xAxis: {
      type: "category",
      data: labels,
      boundaryGap: false,
      axisTick: { show: false },
      axisLine: { lineStyle: { color: "#334155" } },
      // three labels at most: the start, the middle and the end of the period
      axisLabel: {
        color: AXIS,
        fontSize: 10,
        interval: (i: number) => i === 0 || i === middle || i === last,
        alignMinLabel: "left",
        alignMaxLabel: "right",
      },
    },
    yAxis: {
      type: "value",
      min: 0,
      max: (extent: { max: number }) => Math.max(100, Math.ceil(extent.max / 50) * 50),
      interval: 50,
      axisLabel: { color: AXIS, fontSize: 10, formatter: (v: number) => percentValue(v) },
      splitLine: { lineStyle: { color: "#1e293b" } },
    },
    series: [line("usual", 1), line("previous", 2), line("current", 3)],
  };
}

/** The chart of a figure: now, the previous period and the usual level by hour or by day. */
export function KpiChart({ metric, overview, height }: { metric: OverviewMetric; overview: Overview; height: number }) {
  const card = overview.cards[metric];
  const option = useMemo(() => chartOption(card, overview), [card, overview]);
  return <Chart option={option} height={height} />;
}

/** A figure of the period: the value, its change to the previous period and its chart. */
export function KpiCard({ metric, overview }: { metric: OverviewMetric; overview: Overview }) {
  const card = overview.cards[metric];
  return (
    <section
      className="rounded-xl border border-slate-800 bg-slate-900 p-4"
      title={t.overview.cardHints[metric]}
      data-testid={`kpi-${metric}`}
    >
      <h2 className="text-sm font-medium text-slate-300">{t.overview.cards[metric]}</h2>
      {/* the change beside the value; a long "нет данных для сравнения" wraps under it, the charts stay aligned */}
      <div className="flex min-h-[2.25rem] flex-wrap items-baseline justify-between gap-x-2">
        <span className="tabular text-3xl font-bold">{percent(card.value, 1)}</span>
        <ChangePp change={card.change} comparable={overview.period.comparable} />
      </div>
      <KpiChart metric={metric} overview={overview} height={110} />
    </section>
  );
}

/** A figure on a phone: a tile with the value and its change; a tap opens its chart below the tiles. */
export function KpiTile({
  metric,
  overview,
  open,
  onToggle,
}: {
  metric: OverviewMetric;
  overview: Overview;
  open: boolean;
  onToggle: () => void;
}) {
  const card = overview.cards[metric];
  return (
    <button
      className={`rounded-xl border bg-slate-900 p-3 text-left ${open ? "border-sky-500" : "border-slate-800"}`}
      onClick={onToggle}
      aria-pressed={open}
      title={t.overview.cardHints[metric]}
      data-testid={`kpi-${metric}`}
    >
      <h2 className="text-sm font-medium text-slate-300">{t.overview.cards[metric]}</h2>
      <div className="tabular text-2xl font-bold">{percent(card.value, 1)}</div>
      <div className="min-h-[1.25rem]">
        <ChangePp change={card.change} comparable={overview.period.comparable} />
      </div>
    </button>
  );
}
