import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useState } from "react";
import { api, type Machine, type Overview, type OverviewMetric, type OverviewPeriod, query } from "../../api/client";
import { t } from "../../shared/i18n";
import { QueryState, SkeletonBlock, SkeletonCards, StaleBadge } from "../../shared/QueryState";
import { useShellNode } from "../../shared/Shell";
import { useMe } from "../../shared/session";
import { useLive, useLiveLost } from "../../shared/useLive";
import { usePhone } from "../../shared/useMedia";
import { BelowUsualCard, DowntimeCard, MachinesNowCard, OutputCard, reviewPath, SlowCyclesCard } from "./blocks";
import { KpiCard, KpiChart, KpiTile } from "./KpiCard";
import { MachinePanel } from "./MachinePanel";
import { periodLabel, updatedLabel } from "./period";

const PERIODS: OverviewPeriod[] = ["shift", "today", "yesterday", "7d", "30d"];
const METRICS: OverviewMetric[] = ["utilization", "oee", "performance", "availability"];
const PERIOD_KEY = "mm_overview_period";
const REFRESH_MS = 60_000;

function readPeriod(): OverviewPeriod {
  try {
    const value = localStorage.getItem(PERIOD_KEY) as OverviewPeriod | null;
    return value && PERIODS.includes(value) ? value : "today";
  } catch {
    return "today";
  }
}

/** The overview while its figures come: the shape of the page, no "Загрузка…". */
function OverviewSkeleton({ phone }: { phone: boolean }) {
  return (
    <div className="space-y-4">
      {phone ? (
        <SkeletonCards count={4} className="h-24" grid="grid grid-cols-2 gap-3" />
      ) : (
        <SkeletonCards count={4} className="h-[190px]" grid="grid grid-cols-2 gap-4 xl:grid-cols-4" />
      )}
      <SkeletonCards count={3} className="h-56" grid="grid grid-cols-1 gap-4 lg:grid-cols-3" />
      <SkeletonCards count={2} className="h-24" grid="grid grid-cols-1 gap-4 lg:grid-cols-2" />
    </div>
  );
}

function PeriodBar({
  period,
  setPeriod,
  data,
  stale,
}: {
  period: OverviewPeriod;
  setPeriod: (p: OverviewPeriod) => void;
  data?: Overview;
  stale?: ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1 md:flex-row md:flex-wrap md:items-center md:gap-3">
      {/* one row: on a phone it scrolls sideways instead of wrapping */}
      <div className="-mx-3 overflow-x-auto px-3 md:mx-0 md:px-0" data-testid="periods">
        <div className="flex w-max flex-nowrap rounded-lg bg-slate-900 p-1">
          {PERIODS.map((p) => (
            <button
              key={p}
              onClick={() => setPeriod(p)}
              aria-pressed={period === p}
              className={`whitespace-nowrap rounded-md px-3 py-1.5 text-sm font-medium ${period === p ? "bg-sky-600 text-white" : "text-slate-300 hover:bg-slate-800"}`}
            >
              {t.overview.periods[p]}
            </button>
          ))}
        </div>
      </div>
      {data && (
        <p className="text-sm text-slate-300" data-testid="period-label">
          {periodLabel(data.period)}
          <span className="text-slate-500"> · {updatedLabel(data.period)}</span>
          <span className="ml-2 empty:hidden">{stale}</span>
        </p>
      )}
    </div>
  );
}

export function OverviewPage() {
  const { siteId, areaId } = useShellNode();
  const { data: me } = useMe();
  const [period, setPeriodState] = useState<OverviewPeriod>(readPeriod);
  const [picked, setPicked] = useState<number | null>(null);
  const [chart, setChart] = useState<OverviewMetric | null>(null); // a phone: the chart opened by a tap
  const phone = usePhone();
  const setPeriod = (value: OverviewPeriod) => {
    setPeriodState(value);
    try {
      localStorage.setItem(PERIOD_KEY, value);
    } catch {
      /* not remembered */
    }
  };

  const params = query({ period, site_id: siteId, area_id: areaId });
  const overview = useQuery({
    queryKey: ["overview", params],
    queryFn: () => api<Overview>(`/overview${params}`),
    enabled: siteId !== null,
    refetchInterval: REFRESH_MS,
    placeholderData: (previous) => previous,
  });
  const machines = useQuery({ queryKey: ["machines"], queryFn: () => api<Machine[]>("/machines") });
  const { machines: live, connected } = useLive();
  const liveLost = useLiveLost(connected);
  const inScope = (all: Machine[]) => all.filter((m) => m.site_id === siteId && (!areaId || m.area_id === areaId));
  const data = overview.data;
  const pickedMachine = data?.machines.find((m) => m.machine_id === picked);

  return (
    <div className="space-y-4">
      {liveLost && (
        <output
          className="block rounded-lg bg-amber-500 px-4 py-2 font-semibold text-slate-950"
          data-testid="live-lost"
        >
          {t.overview.liveOffline}
        </output>
      )}
      <PeriodBar
        period={period}
        setPeriod={setPeriod}
        data={data}
        stale={<StaleBadge updatedAt={overview.dataUpdatedAt} intervalMs={REFRESH_MS} withTime={false} />}
      />

      <QueryState
        query={overview}
        skeleton={<OverviewSkeleton phone={phone} />}
        empty={{ title: t.load.empty, hint: t.overview.chooseSite }}
      >
        {(data) => (
          <>
            {phone ? (
              <>
                <div className="grid grid-cols-2 gap-3">
                  {METRICS.map((metric) => (
                    <KpiTile
                      key={metric}
                      metric={metric}
                      overview={data}
                      open={chart === metric}
                      onToggle={() => setChart(chart === metric ? null : metric)}
                    />
                  ))}
                </div>
                {chart && (
                  <section className="rounded-xl border border-slate-800 bg-slate-900 p-3" data-testid="kpi-chart">
                    <h2 className="text-sm font-medium text-slate-300">{t.overview.cards[chart]}</h2>
                    <KpiChart metric={chart} overview={data} height={170} />
                  </section>
                )}
              </>
            ) : (
              <div className="grid grid-cols-2 gap-4 xl:grid-cols-4">
                {METRICS.map((metric) => (
                  <KpiCard key={metric} metric={metric} overview={data} />
                ))}
              </div>
            )}
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-3">
              <OutputCard output={data.output} comparable={data.period.comparable} />
              <QueryState query={machines} skeleton={<SkeletonBlock className="h-56 rounded-xl" />}>
                {(all) => <MachinesNowCard machines={inScope(all)} live={live} onPick={setPicked} />}
              </QueryState>
              <DowntimeCard
                downtime={data.downtime}
                review={me?.menu.downtime && siteId !== null ? reviewPath(period, siteId, areaId) : null}
              />
            </div>
            <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-2">
              <BelowUsualCard data={data} onPick={setPicked} />
              <SlowCyclesCard data={data} onPick={setPicked} />
            </div>
          </>
        )}
      </QueryState>
      {data && pickedMachine && (
        <MachinePanel
          machine={pickedMachine}
          overview={data}
          live={live[pickedMachine.machine_id]}
          onClose={() => setPicked(null)}
        />
      )}
    </div>
  );
}
