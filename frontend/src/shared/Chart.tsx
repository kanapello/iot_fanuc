import * as echarts from "echarts";
import { useEffect, useRef } from "react";
import { number } from "./format";

type Axis = { type?: string; axisLabel?: { formatter?: unknown } & Record<string, unknown> } & Record<string, unknown>;

/** Value axes without their own formatter: Russian numbers ("12 345", "0,5"), not the default "12,345". */
function russianAxes(axes: unknown): unknown {
  if (axes === undefined) return axes;
  const list = (Array.isArray(axes) ? axes : [axes]) as Axis[];
  const fixed = list.map((axis) =>
    (axis.type ?? "value") === "value" && !axis.axisLabel?.formatter
      ? { ...axis, axisLabel: { ...axis.axisLabel, formatter: (v: number) => number(v, 2) } }
      : axis,
  );
  return Array.isArray(axes) ? fixed : fixed[0];
}

/** Every chart writes numbers through shared/format.ts: axes and tooltips that have no formatter get one. */
export function russianNumbers(option: echarts.EChartsOption): echarts.EChartsOption {
  const tooltip = option.tooltip as Record<string, unknown> | undefined;
  return {
    ...option,
    xAxis: russianAxes(option.xAxis) as echarts.EChartsOption["xAxis"],
    yAxis: russianAxes(option.yAxis) as echarts.EChartsOption["yAxis"],
    tooltip:
      tooltip && !Array.isArray(tooltip) && !tooltip.valueFormatter && !tooltip.formatter
        ? { ...tooltip, valueFormatter: (v: unknown) => (typeof v === "number" ? number(v, 2) : String(v ?? "—")) }
        : option.tooltip,
  };
}

/** Minimal ECharts wrapper: re-applies the option and follows container size. */
export function Chart({ option, height = 320 }: { option: echarts.EChartsOption; height?: number }) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts>();

  useEffect(() => {
    if (!ref.current) return;
    chart.current = echarts.init(ref.current, "dark");
    const observer = new ResizeObserver(() => chart.current?.resize());
    observer.observe(ref.current);
    return () => {
      observer.disconnect();
      chart.current?.dispose();
    };
  }, []);

  useEffect(() => {
    chart.current?.setOption({ backgroundColor: "transparent", ...russianNumbers(option) }, true);
  }, [option]);

  return <div ref={ref} style={{ height }} />;
}
