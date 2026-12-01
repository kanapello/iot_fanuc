import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Live, type Machine } from "../../api/client";
import { percent } from "../../shared/format";
import { t } from "../../shared/i18n";
import { PartsVsPlan } from "../../shared/PartsVsPlan";
import { EmptyState, ErrorState, SkeletonCards, timeOfDay } from "../../shared/QueryState";
import { StateDuration } from "../../shared/StateDuration";
import { NodePicker, useMe, useNodeSelection } from "../../shared/session";
import { stateLabel, stateStyle } from "../../shared/states";
import { useLive, useLiveLost, useNow } from "../../shared/useLive";
import { chooseLayout, GAP, PADDING, TILE } from "./layout";

/** The reason of a stop, or that it is missing; other states show a reason only when there is one. */
function reasonOf(state: string, live: Live | undefined): string {
  if (live?.reason) return live.reason.name;
  return state === "STOP" || state === "ALARM" ? t.dashboard.noReason : "";
}

/**
 * A machine on the TV: the state large, how long it lasts by meaning ("в простое 4 мин"), the reason of a stop,
 * parts against the plan. Text colour by contrast with the state colour (never below 4.5:1). ``compact``: for
 * many machines — the figures shrink, the state stays large.
 */
function Tile({
  machine,
  live,
  now,
  compact,
}: {
  machine: Machine;
  live: Live | undefined;
  now: number;
  compact: boolean;
}) {
  const state = live?.state ?? "OFFLINE";
  const seconds = live?.since ? (now - Date.parse(live.since)) / 1000 : null;
  const reason = reasonOf(state, live);
  const shift = live?.shift;
  const parts = <PartsVsPlan good={shift?.good_parts} plan={shift?.plan_now} onColour />;
  return (
    <Link
      to={`/operator/${machine.id}`}
      className={`flex min-w-0 flex-col rounded-2xl shadow-lg ${compact ? "p-4" : "p-5"}`}
      style={{ ...stateStyle(state), minHeight: `${(compact ? TILE.compact : TILE.normal).height}rem` }}
      data-testid="tile"
      data-state={state}
    >
      <div className={`truncate font-bold ${compact ? "text-2xl" : "text-3xl"}`}>{machine.name}</div>
      <div
        className={`font-extrabold uppercase leading-[1.1] ${compact ? "text-5xl" : "text-6xl tracking-wide"}`}
        data-testid="tile-state"
      >
        {stateLabel(state)}
      </div>
      <div className="mt-1">
        <StateDuration
          state={state}
          seconds={seconds}
          wordsClass={compact ? "text-lg font-semibold" : "text-2xl font-semibold"}
          valueClass={compact ? "text-3xl font-bold" : "text-4xl font-bold"}
        />
      </div>
      {compact ? (
        <div className="mt-1 min-h-[1.75rem] truncate text-xl font-semibold">{reason || (shift ? parts : "")}</div>
      ) : (
        <>
          <div className="mt-1 min-h-[2rem] truncate text-2xl font-semibold">{reason}</div>
          <div className="mt-auto flex flex-wrap items-end justify-between gap-x-6 gap-y-2 pt-3">
            <div>
              <div className="text-base font-semibold uppercase">{t.dashboard.program}</div>
              <div className="text-3xl font-bold">{live?.program ?? "—"}</div>
            </div>
            <div>
              <div className="text-base font-semibold uppercase">{t.dashboard.parts}</div>
              <div className="text-3xl font-bold">{parts}</div>
            </div>
            <div className="text-right">
              <div className="text-base font-semibold uppercase">{t.dashboard.oeeShift}</div>
              <div className="tabular text-3xl font-bold">{percent(shift?.oee)}</div>
            </div>
          </div>
        </>
      )}
    </Link>
  );
}

function useViewport(): { width: number; height: number } {
  const read = () => ({ width: window.innerWidth, height: window.innerHeight });
  const [size, setSize] = useState(read);
  useEffect(() => {
    const onResize = () => setSize({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  return size;
}

export function Board({
  siteId,
  areaId,
  header,
  fit = false,
}: {
  siteId: number | null;
  areaId: number | null;
  header?: ReactNode;
  /** The TV: everything on one screen — compact tiles when the normal ones do not fit. */
  fit?: boolean;
}) {
  const machinesQuery = useQuery({ queryKey: ["machines"], queryFn: () => api<Machine[]>("/machines") });
  const machines = machinesQuery.data;
  const { machines: live, connected, updatedAt } = useLive();
  // two reconnect intervals (2 s each) without live data: what the TV shows is stale
  const lost = useLiveLost(connected, 4000);
  const now = useNow();
  const viewport = useViewport();

  const visible = (machines ?? []).filter((m) => (areaId ? m.area_id === areaId : !siteId || m.site_id === siteId));
  const groups = [
    ...new Map(
      visible.map((m) => [`${m.site_id}:${m.area_id}`, { site: m.site_name, area: m.area_name ?? "" }]),
    ).entries(),
  ];
  const manySites = new Set(visible.map((m) => m.site_id)).size > 1;
  const inGroup = (key: string) => visible.filter((m) => `${m.site_id}:${m.area_id}` === key);
  const layout = fit
    ? chooseLayout(
        viewport.width,
        viewport.height,
        groups.map(([key]) => inGroup(key).length),
      )
    : null;
  const compact = layout?.compact ?? false;
  useRootFont(layout?.rootPx ?? null);
  // auto-fill: as many columns as the screen holds; on the TV the minimum widths are those of the layout
  const minWidth = fit ? (compact ? TILE.compact : TILE.normal).minWidth : 24;

  return (
    <>
      {lost && (
        <output
          className="mb-4 block rounded-lg bg-amber-500 px-4 py-2 text-lg font-semibold text-slate-950"
          data-testid="live-lost"
        >
          {t.common.connectionLost}
          {updatedAt > 0 && ` · ${t.load.stale}, ${t.load.updated} ${timeOfDay(updatedAt)}`}
        </output>
      )}
      {header}
      {!machines &&
        (machinesQuery.isError ? (
          <ErrorState
            large
            error={machinesQuery.error}
            onRetry={() => machinesQuery.refetch()}
            retrying={machinesQuery.isFetching}
          />
        ) : (
          <SkeletonCards
            count={6}
            className="h-[18.5rem]"
            grid="grid grid-cols-1 gap-5 md:grid-cols-2 xl:grid-cols-3"
          />
        ))}
      {machines && !visible.length && (
        <EmptyState large title={t.dashboard.noMachines} hint={t.dashboard.noMachinesHint} />
      )}
      {groups.map(([key, { site, area }]) => (
        <section key={key} style={{ marginBottom: `${GAP}rem` }}>
          <h2 className="mb-3 text-2xl font-semibold text-slate-300">{manySites ? `${site} · ${area}` : area}</h2>
          <div
            className="grid"
            style={{
              gap: `${GAP}rem`,
              gridTemplateColumns: `repeat(auto-fill, minmax(min(100%, ${minWidth}rem), 1fr))`,
            }}
            data-compact={compact || undefined}
          >
            {inGroup(key).map((m) => (
              <Tile key={m.id} machine={m} live={live[m.id] ?? m.live ?? undefined} now={now} compact={compact} />
            ))}
          </div>
        </section>
      ))}
    </>
  );
}

/**
 * The TV page sizes everything in rem from the root font of the layout: the screen and the number of machines
 * (features/dashboard/layout.ts). Restored when the page is left.
 */
function useRootFont(px: number | null): void {
  useEffect(() => {
    if (px === null) return;
    const root = document.documentElement;
    const previous = root.style.fontSize;
    root.style.fontSize = `${px.toFixed(2)}px`;
    return () => {
      root.style.fontSize = previous;
    };
  }, [px]);
}

/** Shop-floor TV (and its area link): full screen, no menu, own site and area pickers. */
export function DashboardPage() {
  const { areaId: areaParam } = useParams();
  const { data: me } = useMe();
  const selection = useNodeSelection(me?.sites);
  // an area in the address (TV dashboard) wins over the picker
  const areaId = areaParam ? Number(areaParam) : selection.areaId;
  return (
    <div className="min-h-full" style={{ padding: `${PADDING}rem` }}>
      <Board
        fit
        siteId={areaParam ? null : selection.siteId}
        areaId={areaId}
        header={
          !areaParam && me ? (
            <div className="mb-4">
              <NodePicker sites={me.sites} selection={selection} large />
            </div>
          ) : null
        }
      />
    </div>
  );
}
