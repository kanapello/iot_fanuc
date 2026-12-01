import type { EChartsOption } from "echarts";
import { LineChart } from "echarts/charts";
import { GridComponent, TooltipComponent } from "echarts/components";
import * as echarts from "echarts/core";
import { CanvasRenderer } from "echarts/renderers";
import { useEffect, useRef } from "react";
import { number } from "./format";

// ECharts is tree-shaken: here what every chart needs (lines on a grid with a tooltip, the canvas). A page that
// draws more registers it in its own module with registerCharts (bars, the custom series of the timeline, polar
// coordinates, a legend, mark lines, zoom), so the overview does not download what only analytics draws.
// A kind of chart or component nobody registered makes ECharts say so in the console.
echarts.use([LineChart, GridComponent, TooltipComponent, CanvasRenderer]);

/** Registers more kinds of charts and components: called once at the top of the module of a page that draws them. */
export const registerCharts = echarts.use;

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
export function russianNumbers(option: EChartsOption): EChartsOption {
  const tooltip = option.tooltip as Record<string, unknown> | undefined;
  return {
    ...option,
    xAxis: russianAxes(option.xAxis) as EChartsOption["xAxis"],
    yAxis: russianAxes(option.yAxis) as EChartsOption["yAxis"],
    tooltip:
      tooltip && !Array.isArray(tooltip) && !tooltip.valueFormatter && !tooltip.formatter
        ? { ...tooltip, valueFormatter: (v: unknown) => (typeof v === "number" ? number(v, 2) : String(v ?? "—")) }
        : option.tooltip,
  };
}

/** A click on an item of a chart: its value and where it was, in pixels of the chart. */
export interface ChartClick {
  value: unknown;
  x: number;
  y: number;
}

/** Minimal ECharts wrapper: re-applies the option and follows container size; ``onClick`` — a click on an item. */
export function Chart({
  option,
  height = 320,
  onClick,
}: {
  option: EChartsOption;
  height?: number;
  onClick?: (click: ChartClick) => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const chart = useRef<echarts.ECharts>();
  const handler = useRef(onClick);
  handler.current = onClick;

  useEffect(() => {
    if (!ref.current) return;
    chart.current = echarts.init(ref.current, "dark");
    chart.current.on("click", (params) => {
      const event = (params as { event?: { offsetX?: number; offsetY?: number } }).event;
      handler.current?.({ value: params.value, x: event?.offsetX ?? 0, y: event?.offsetY ?? 0 });
    });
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
