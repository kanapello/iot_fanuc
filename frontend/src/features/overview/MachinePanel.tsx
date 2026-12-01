import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import {
  api,
  type Interval,
  type Live,
  type Overview,
  type OverviewMachine,
  type ParetoRow,
  query,
} from "../../api/client";
import { EpisodePopup } from "../../shared/EpisodePopup";
import { duration, number, percent } from "../../shared/format";
import { fill, t } from "../../shared/i18n";
import { QueryState, SkeletonBlock } from "../../shared/QueryState";
import { Icon } from "../../shared/Shell";
import { useMe } from "../../shared/session";
import { STATE_COLORS, stateLabel, stateStyle } from "../../shared/states";
import { ReviewLink, reviewPath } from "./blocks";
import { ChangePp } from "./ChangePp";
import { clockTime, edgeLabels, periodLabel } from "./period";

function Metric({ label, value, change }: { label: string; value: string; change: React.ReactNode }) {
  return (
    <div className="rounded-lg bg-slate-800/60 p-3">
      <div className="text-xs text-slate-400">{label}</div>
      <div className="tabular text-xl font-bold">{value}</div>
      <div className="mt-0.5 min-h-[1.25rem]">{change}</div>
    </div>
  );
}

/** Change of a count: growth is not always good (downtime, alarms), so ``goodWhenUp`` picks the colour. */
function CountChange({
  value,
  previous,
  goodWhenUp,
  format,
}: {
  value: number | null;
  previous: number | null;
  goodWhenUp: boolean;
  format: (v: number) => string;
}) {
  if (value === null || previous === null)
    return <span className="text-xs text-slate-500">{t.overview.noCompare}</span>;
  const diff = value - previous;
  const good = diff === 0 ? null : diff > 0 === goodWhenUp;
  const color = good === null ? "text-slate-400" : good ? "text-emerald-400" : "text-red-400";
  return (
    <span className={`tabular text-sm font-semibold ${color}`}>
      {diff > 0 ? "▲ +" : diff < 0 ? "▼ −" : ""}
      {format(Math.abs(diff))}
    </span>
  );
}

/** Machine of the overview: its figures for the period with changes, a mini timeline, the main downtime reasons. */
export function MachinePanel({
  machine,
  overview,
  live,
  onClose,
}: {
  machine: OverviewMachine;
  overview: Overview;
  live: Live | undefined;
  onClose: () => void;
}) {
  const from = overview.period.from;
  const to = new Date(Math.min(Date.parse(overview.period.to), Date.parse(overview.period.now))).toISOString();
  const params = query({ machine_id: machine.machine_id, from, to });
  const timeline = useQuery({
    queryKey: ["panel-timeline", params],
    queryFn: () => api<{ intervals: Interval[] }>(`/timeline${params}`),
  });
  const pareto = useQuery({
    queryKey: ["panel-pareto", params],
    queryFn: () => api<ParetoRow[]>(`/reports/pareto${params}`),
  });

  const [tapped, setTapped] = useState<number | null>(null); // a moment of the stop tapped on the timeline
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const span = Date.parse(to) - Date.parse(from) || 1;
  // the stops of this machine still missing a reason: «Разметить N простоев» for those who may give reasons
  const { data: me } = useMe();
  const missing = machine.stops_without_reason;
  const review = me?.menu.downtime && missing ? missing.count + missing.partial_count : 0;
  const reasons = (pareto.data ?? []).filter((r) => r.reason_id !== null).slice(0, 3);
  const { utilization, oee, parts, downtime_s, alarms } = machine;
  const open = machine.passport_code ? `/m/${machine.passport_code}` : null;

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside className="relative flex h-full w-full max-w-md flex-col overflow-y-auto border-l border-slate-800 bg-slate-900 p-4 shadow-2xl">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            <h2 className="truncate text-xl font-semibold">{machine.name}</h2>
            <div className="text-sm text-slate-400">{machine.area_name}</div>
            {live && (
              <span
                className="mt-1 inline-block rounded px-2 py-0.5 text-xs font-semibold"
                style={stateStyle(live.state)}
              >
                {stateLabel(live.state)}
                {live.program ? ` · ${live.program}` : ""}
              </span>
            )}
          </div>
          <button
            className="rounded-lg p-2 text-2xl leading-none text-slate-400 hover:bg-slate-800"
            onClick={onClose}
            aria-label={t.overview.panel.close}
          >
            ×
          </button>
        </div>
        <p className="mt-1 text-xs text-slate-500">{periodLabel(overview.period)}</p>

        <div className="mt-3 grid grid-cols-2 gap-2">
          <Metric
            label={`${t.overview.panel.utilization}${utilization.usual !== null ? ` (${t.overview.panel.usual} ${percent(utilization.usual)})` : ""}`}
            value={percent(utilization.value, 1)}
            change={
              <ChangePp
                change={
                  utilization.previous === null || utilization.value === null
                    ? null
                    : utilization.value - utilization.previous
                }
              />
            }
          />
          <Metric
            label={t.overview.panel.oee}
            value={percent(oee.value, 1)}
            change={<ChangePp change={oee.previous === null || oee.value === null ? null : oee.value - oee.previous} />}
          />
          <Metric
            label={t.overview.panel.parts}
            value={number(parts.value ?? 0)}
            change={<CountChange value={parts.value} previous={parts.previous} goodWhenUp format={(v) => number(v)} />}
          />
          <Metric
            label={t.overview.panel.downtime}
            value={duration(downtime_s.value ?? 0)}
            change={
              <CountChange
                value={downtime_s.value}
                previous={downtime_s.previous}
                goodWhenUp={false}
                format={(v) => duration(v)}
              />
            }
          />
          <Metric
            label={t.overview.panel.alarms}
            value={number(alarms.value ?? 0)}
            change={
              <CountChange
                value={alarms.value}
                previous={alarms.previous}
                goodWhenUp={false}
                format={(v) => number(v)}
              />
            }
          />
        </div>

        <h3 className="mt-5 text-sm font-semibold text-slate-300">{t.overview.panel.timeline}</h3>
        <div className="mt-2">
          <QueryState query={timeline} skeleton={<SkeletonBlock className="h-8" />}>
            {(data) => (
              <div className="relative h-8 overflow-hidden rounded bg-slate-800" data-testid="panel-timeline">
                {data.intervals.map((i, n) => {
                  const start = Date.parse(i.start_ts);
                  const end = Date.parse(i.end_ts);
                  const place = {
                    left: `${((start - Date.parse(from)) / span) * 100}%`,
                    width: `${Math.max(((end - start) / span) * 100, 0.15)}%`,
                    backgroundColor: STATE_COLORS[i.state],
                  };
                  const label = `${stateLabel(i.state)} · ${duration((end - start) / 1000)}`;
                  // a segment of a stop opens its card; running is just a colour
                  return i.state === "RUN" ? (
                    <div key={`${i.start_ts}:${n}`} className="absolute inset-y-0" title={label} style={place} />
                  ) : (
                    <button
                      key={`${i.start_ts}:${n}`}
                      type="button"
                      className="absolute inset-y-0 focus-visible:z-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-white"
                      title={label}
                      aria-label={fill(t.episode.segment, {
                        state: stateLabel(i.state),
                        start: clockTime(i.start_ts, overview.period.timezone),
                        length: duration((end - start) / 1000),
                      })}
                      style={place}
                      data-state={i.state}
                      data-start={i.start_ts}
                      onClick={() => setTapped((start + end) / 2)}
                    />
                  );
                })}
              </div>
            )}
          </QueryState>
          {tapped !== null && (
            <EpisodePopup
              key={tapped}
              machineId={machine.machine_id}
              at={tapped}
              timeZone={overview.period.timezone}
              onClose={() => setTapped(null)}
              className="mt-2 w-full"
            />
          )}
        </div>
        <div className="mt-1 flex justify-between text-xs text-slate-500">
          {edgeLabels(overview.period).map((label, i) => (
            <span key={i === 0 ? "from" : "to"}>{label}</span>
          ))}
        </div>

        <h3 className="mt-5 text-sm font-semibold text-slate-300">{t.overview.panel.reasons}</h3>
        <div className="mt-2">
          <QueryState
            query={pareto}
            isEmpty={() => !reasons.length}
            empty={{ title: t.overview.panel.noReasons, hint: t.overview.panel.noReasonsHint }}
          >
            {() => (
              <ul className="space-y-1.5 text-sm">
                {reasons.map((r) => (
                  <li key={r.reason_id} className="flex items-center justify-between gap-2">
                    <span className="flex items-center gap-2">
                      <span
                        className="inline-block h-3 w-3 rounded-sm"
                        style={{ backgroundColor: r.color ?? "#64748b" }}
                      />
                      {r.name}
                    </span>
                    <span className="tabular text-slate-300">{duration(r.duration_s)}</span>
                  </li>
                ))}
              </ul>
            )}
          </QueryState>
        </div>

        {review && (
          <ReviewLink
            to={reviewPath(overview.period.key, overview.period.site_id, machine.area_id, machine.machine_id)}
            stops={review}
            className="mt-4 self-start"
          />
        )}

        <div className="mt-auto pt-6">
          {open && (
            <Link
              to={open}
              className="flex items-center justify-center gap-2 rounded-lg bg-sky-600 px-4 py-3 font-semibold text-white hover:bg-sky-500"
            >
              <Icon name="machines" />
              {t.overview.panel.open}
            </Link>
          )}
        </div>
      </aside>
    </div>
  );
}
