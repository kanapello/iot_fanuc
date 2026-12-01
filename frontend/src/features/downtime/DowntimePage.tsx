import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { useSearchParams } from "react-router-dom";
import {
  api,
  type DowntimeEpisode,
  type DowntimeEpisodes,
  type DowntimeSummary,
  type Machine,
  type OverviewPeriod,
  query,
} from "../../api/client";
import { textOn } from "../../shared/contrast";
import { count, duration } from "../../shared/format";
import { fill, t } from "../../shared/i18n";
import { EmptyState, QueryState, Skeleton } from "../../shared/QueryState";
import { ReasonDialog } from "../../shared/ReasonDialog";
import { useShellNode } from "../../shared/Shell";
import { useMe } from "../../shared/session";
import { stateLabel, stateStyle } from "../../shared/states";
import { usePhone } from "../../shared/useMedia";
import { clockTime, periodLabel } from "../overview/period";

// Reasons of past stops, one by one and in batches (ADR 0016): the stops the operator screen asks a reason for
// (STOP with the IDLE it grew from, ALARM), the filters of the overview's period, the tree of reasons of the
// operator (group, then reason). Works with the keyboard (checkboxes, buttons, a dialog with Escape) and on a
// phone (cards to tap, the action bar at the bottom).

const PERIODS: OverviewPeriod[] = ["shift", "today", "yesterday", "7d", "30d"];
const PERIOD_KEY = "mm_downtime_period";
const REFRESH_MS = 60_000;
const ACTION = "#0369a1"; // the main action and the chosen period (sky-700); its text by contrast
const actionStyle = { backgroundColor: ACTION, color: textOn(ACTION) };

const keyOf = (e: DowntimeEpisode) => `${e.machine_id}|${e.start_ts}`;

function readPeriod(fromLink: string | null): OverviewPeriod {
  if (fromLink && PERIODS.includes(fromLink as OverviewPeriod)) return fromLink as OverviewPeriod;
  try {
    const value = localStorage.getItem(PERIOD_KEY) as OverviewPeriod | null;
    return value && PERIODS.includes(value) ? value : "today";
  } catch {
    return "today";
  }
}

const dayFormat = new Map<string, Intl.DateTimeFormat>();
/** "14:32", or "01.12 14:32" when the day matters, in the time zone of the site. */
function startLabel(iso: string, timeZone: string, withDay: boolean): string {
  const time = clockTime(iso, timeZone);
  if (!withDay) return time;
  let format = dayFormat.get(timeZone);
  if (!format) {
    format = new Intl.DateTimeFormat("ru-RU", { day: "2-digit", month: "2-digit", timeZone });
    dayFormat.set(timeZone, format);
  }
  return `${format.format(new Date(iso))} ${time}`;
}

/** The reason of a stop in words: none, a part of it, or the reason with who gave it and when. */
function ReasonCell({ episode, timeZone }: { episode: DowntimeEpisode; timeZone: string }) {
  if (episode.status === "none" || !episode.reason)
    return <span className="font-semibold text-amber-300">{t.downtime.none}</span>;
  const by =
    episode.annotated_by && episode.annotated_at
      ? fill(t.downtime.by, { who: episode.annotated_by, when: startLabel(episode.annotated_at, timeZone, true) })
      : null;
  return (
    <span className="block min-w-0">
      <span className="font-medium">{episode.reason.name}</span>
      {episode.status === "partial" && (
        <span className="block text-amber-300">
          {fill(t.downtime.partial, { time: duration(episode.unexplained_s) })}
        </span>
      )}
      {(by || episode.comment) && (
        <span className="block text-xs text-slate-400">{[by, episode.comment].filter(Boolean).join(" · ")}</span>
      )}
    </span>
  );
}

function StateBadge({ state }: { state: string }) {
  return (
    <span className="inline-block rounded px-2 py-0.5 text-xs font-semibold" style={stateStyle(state)}>
      {stateLabel(state)}
    </span>
  );
}

/** "Не размечено: 3 простоя, 58 мин · простои от 5 мин"; the partial ones apart. */
function Counter({ summary }: { summary: DowntimeSummary }) {
  const { unexplained, partial } = summary;
  const minimum = duration(summary.min_duration_s);
  const busy = unexplained.count > 0 || partial.count > 0;
  return (
    <div
      className={`rounded-lg border px-3 py-2 ${busy ? "border-amber-500/50 bg-amber-500/10" : "border-slate-700"}`}
      data-testid="downtime-counter"
    >
      <p className="tabular">
        <span className="font-semibold">
          {fill(t.downtime.counter, {
            stops: count(unexplained.count, t.words.downtimes),
            time: duration(unexplained.duration_s),
          })}
        </span>
        <span className="text-slate-400"> · {fill(t.downtime.counterThreshold, { min: minimum })}</span>
      </p>
      {partial.count > 0 && (
        <p className="tabular text-sm text-slate-300" data-testid="downtime-partial">
          {fill(t.downtime.counterPartial, {
            stops: count(partial.count, t.words.downtimes),
            time: duration(partial.unexplained_s),
          })}
        </p>
      )}
    </div>
  );
}

function Filters({
  machines,
  machineId,
  setMachineId,
  onlyMissing,
  setOnlyMissing,
  minMinutes,
  setMinMinutes,
  defaultMinutes,
}: {
  machines: Machine[];
  machineId: number | null;
  setMachineId: (id: number | null) => void;
  onlyMissing: boolean;
  setOnlyMissing: (value: boolean) => void;
  minMinutes: string;
  setMinMinutes: (value: string) => void;
  defaultMinutes: number | null;
}) {
  const field = "min-h-11 rounded-lg border border-slate-700 bg-slate-900 px-3 text-sm";
  return (
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex flex-col gap-1 text-xs text-slate-400">
        {t.downtime.machine}
        <select
          className={field}
          value={machineId ?? ""}
          onChange={(event) => setMachineId(event.target.value ? Number(event.target.value) : null)}
        >
          <option value="">{t.downtime.allMachines}</option>
          {machines.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <label className="flex flex-col gap-1 text-xs text-slate-400">
        {t.downtime.minLength}
        <input
          className={`${field} w-24`}
          type="number"
          inputMode="numeric"
          min={0}
          max={1440}
          step={1}
          value={minMinutes}
          placeholder={defaultMinutes === null ? "" : String(defaultMinutes)}
          onChange={(event) => setMinMinutes(event.target.value)}
        />
      </label>
      <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm">
        <input
          type="checkbox"
          className="h-5 w-5 accent-sky-500"
          checked={onlyMissing}
          onChange={(event) => setOnlyMissing(event.target.checked)}
        />
        {t.downtime.onlyMissing}
      </label>
    </div>
  );
}

function EpisodeTable({
  episodes,
  selected,
  toggle,
  timeZone,
  withDay,
}: {
  episodes: DowntimeEpisode[];
  selected: Set<string>;
  toggle: (episode: DowntimeEpisode) => void;
  timeZone: string;
  withDay: boolean;
}) {
  const head = "px-3 py-2 text-left text-xs font-semibold uppercase text-slate-400";
  return (
    <table className="w-full text-sm" data-testid="downtime-table">
      <thead className="border-b border-slate-800">
        <tr>
          <th className={`${head} w-10`}>
            <span className="sr-only">{t.downtime.selectAll}</span>
          </th>
          <th className={head}>{t.downtime.machine}</th>
          <th className={head}>{t.downtime.start}</th>
          <th className={head}>{t.downtime.length}</th>
          <th className={head}>{t.downtime.state}</th>
          <th className={head}>{t.downtime.reason}</th>
        </tr>
      </thead>
      <tbody className="divide-y divide-slate-800">
        {episodes.map((e) => {
          const start = startLabel(e.start_ts, timeZone, withDay);
          const checked = selected.has(keyOf(e));
          return (
            <tr
              key={keyOf(e)}
              className={checked ? "bg-sky-500/10" : ""}
              data-testid="episode"
              data-status={e.status}
              data-key={keyOf(e)}
            >
              <td className="px-3 py-1">
                <label className="flex min-h-11 cursor-pointer items-center">
                  <input
                    type="checkbox"
                    className="h-5 w-5 accent-sky-500"
                    checked={checked}
                    onChange={() => toggle(e)}
                    aria-label={fill(t.downtime.select, { machine: e.machine_name, start })}
                  />
                </label>
              </td>
              <td className="px-3 py-2 font-medium">{e.machine_name}</td>
              <td className="tabular px-3 py-2">{start}</td>
              <td className="tabular px-3 py-2">
                {duration(e.duration_s)}
                {e.open && <span className="text-slate-400"> · {t.downtime.going}</span>}
              </td>
              <td className="px-3 py-2">
                <StateBadge state={e.state} />
              </td>
              <td className="px-3 py-2">
                <ReasonCell episode={e} timeZone={timeZone} />
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** A phone: a card per stop; a tap anywhere on it chooses it. */
function EpisodeCards({
  episodes,
  selected,
  toggle,
  timeZone,
  withDay,
}: {
  episodes: DowntimeEpisode[];
  selected: Set<string>;
  toggle: (episode: DowntimeEpisode) => void;
  timeZone: string;
  withDay: boolean;
}) {
  return (
    <ul className="space-y-2" data-testid="downtime-cards">
      {episodes.map((e) => {
        const start = startLabel(e.start_ts, timeZone, withDay);
        const checked = selected.has(keyOf(e));
        return (
          <li key={keyOf(e)} data-testid="episode" data-status={e.status} data-key={keyOf(e)}>
            <label
              className={`flex cursor-pointer gap-3 rounded-xl border p-3 ${checked ? "border-sky-500 bg-sky-500/10" : "border-slate-800 bg-slate-900"}`}
            >
              <input
                type="checkbox"
                className="mt-1 h-6 w-6 shrink-0 accent-sky-500"
                checked={checked}
                onChange={() => toggle(e)}
                aria-label={fill(t.downtime.select, { machine: e.machine_name, start })}
              />
              <span className="min-w-0 flex-1 space-y-1">
                <span className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold">{e.machine_name}</span>
                  <StateBadge state={e.state} />
                </span>
                <span className="tabular block text-sm text-slate-300">
                  {start} · {duration(e.duration_s)}
                  {e.open && ` · ${t.downtime.going}`}
                </span>
                <span className="block text-sm">
                  <ReasonCell episode={e} timeZone={timeZone} />
                </span>
              </span>
            </label>
          </li>
        );
      })}
    </ul>
  );
}

/** A number of the address (?site=1), or null. */
const idOf = (value: string | null) => (value && Number.isInteger(Number(value)) ? Number(value) : null);

/**
 * Links from the overview and the side panel of a machine open the page on what they counted:
 * ``?period=today&site=1&area=2&machine=5&missing=1`` — the period, the site and area at the top of the screen,
 * the machine, "only without a reason".
 */
export function DowntimePage() {
  const { data: me } = useMe();
  const node = useShellNode();
  const { siteId, areaId, site } = node;
  const [params] = useSearchParams();
  const queryClient = useQueryClient();
  const phone = usePhone();
  const [period, setPeriodState] = useState<OverviewPeriod>(() => readPeriod(params.get("period")));
  const [machineId, setMachineId] = useState<number | null>(() => idOf(params.get("machine")));
  const [onlyMissing, setOnlyMissing] = useState(params.get("missing") !== "0");
  // the site and area of the link become those of the screen (shared by the pages of the frame)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once, for the address the page was opened with
  useEffect(() => {
    const [linkSite, linkArea] = [idOf(params.get("site")), idOf(params.get("area"))];
    if (linkSite !== null && (linkSite !== siteId || linkArea !== areaId)) node.setNode(linkSite, linkArea);
  }, []);
  const [minText, setMinText] = useState(""); // empty: the default of the server
  const typed = minText.trim() === "" ? null : Number(minText.replace(",", "."));
  const minMinutes = typed !== null && Number.isFinite(typed) && typed >= 0 ? Math.min(typed, 1440) : null;
  const [selected, setSelected] = useState<Set<string>>(() => new Set());
  const [dialog, setDialog] = useState(false);
  const [notice, setNotice] = useState("");
  const selectAll = useRef<HTMLInputElement>(null);

  const setPeriod = (value: OverviewPeriod) => {
    setPeriodState(value);
    try {
      localStorage.setItem(PERIOD_KEY, value);
    } catch {
      /* not remembered */
    }
  };

  const machinesQuery = useQuery({ queryKey: ["machines"], queryFn: () => api<Machine[]>("/machines") });
  const machines = (machinesQuery.data ?? []).filter((m) => m.site_id === siteId && (!areaId || m.area_id === areaId));
  const machine = machines.some((m) => m.id === machineId) ? machineId : null;
  const search = query({
    period,
    site_id: siteId,
    area_id: areaId,
    machine_id: machine,
    unexplained_only: onlyMissing ? "true" : "false",
    min_minutes: minMinutes ?? undefined,
  });
  const episodes = useQuery({
    queryKey: ["downtime", search],
    queryFn: () => api<DowntimeEpisodes>(`/downtime/episodes${search}`),
    enabled: siteId !== null,
    refetchInterval: REFRESH_MS,
    placeholderData: (previous) => previous,
  });
  const listed = episodes.data?.episodes ?? [];
  const chosen = listed.filter((e) => selected.has(keyOf(e)));
  const all = listed.length > 0 && chosen.length === listed.length;

  useEffect(() => {
    if (selectAll.current) selectAll.current.indeterminate = chosen.length > 0 && !all;
  });

  if (me && !me.menu.downtime) return <p className="text-slate-400">{t.common.noAccess}</p>;

  const toggle = (episode: DowntimeEpisode) =>
    setSelected((current) => {
      const next = new Set(current);
      if (next.has(keyOf(episode))) next.delete(keyOf(episode));
      else next.add(keyOf(episode));
      return next;
    });
  const toggleAll = () => setSelected(all ? new Set() : new Set(listed.map(keyOf)));
  const saved = (n: number) => {
    setDialog(false);
    setSelected(new Set());
    setNotice(fill(t.downtime.saved, { stops: count(n, t.words.downtimes) }));
    for (const key of ["downtime", "overview", "pareto", "timeline", "panel-pareto", "panel-timeline"])
      queryClient.invalidateQueries({ queryKey: [key] });
  };
  const timeZone = episodes.data?.period?.timezone ?? site?.timezone ?? "UTC";
  const minimum = duration((minMinutes ?? episodes.data?.filters.min_minutes ?? 5) * 60);

  return (
    <div className="space-y-4 pb-36 md:pb-4">
      <div>
        <h1 className="text-xl font-semibold">{t.downtime.title}</h1>
        <p className="text-sm text-slate-400">{t.downtime.hint}</p>
      </div>
      <div className="flex flex-col gap-1 md:flex-row md:flex-wrap md:items-center md:gap-3">
        <div className="-mx-3 overflow-x-auto px-3 md:mx-0 md:px-0" data-testid="periods">
          <div className="flex w-max flex-nowrap rounded-lg bg-slate-900 p-1">
            {PERIODS.map((p) => (
              <button
                key={p}
                onClick={() => setPeriod(p)}
                aria-pressed={period === p}
                className={`min-h-11 whitespace-nowrap rounded-md px-3 text-sm font-medium md:min-h-0 md:py-1.5 ${period === p ? "" : "text-slate-300 hover:bg-slate-800"}`}
                style={period === p ? actionStyle : undefined}
              >
                {t.overview.periods[p]}
              </button>
            ))}
          </div>
        </div>
        {episodes.data?.period && (
          <p className="text-sm text-slate-300" data-testid="period-label">
            {periodLabel({
              ...episodes.data.period,
              from: episodes.data.from,
              to: episodes.data.to,
              now: episodes.data.now,
            })}
          </p>
        )}
      </div>
      <Filters
        machines={machines}
        machineId={machine}
        setMachineId={setMachineId}
        onlyMissing={onlyMissing}
        setOnlyMissing={setOnlyMissing}
        minMinutes={minText}
        setMinMinutes={setMinText}
        defaultMinutes={episodes.data && minMinutes === null ? episodes.data.filters.min_minutes : null}
      />
      {notice && (
        <output className="block rounded-lg bg-emerald-500/15 px-3 py-2 text-sm text-emerald-200" data-testid="notice">
          {notice}
        </output>
      )}
      <QueryState query={episodes} skeleton={<Skeleton rows={6} />} intervalMs={REFRESH_MS}>
        {(data) => (
          <div className="space-y-3">
            <Counter summary={data.summary} />
            {data.episodes.length === 0 ? (
              onlyMissing ? (
                <EmptyState
                  title={t.downtime.emptyMissing}
                  hint={fill(t.downtime.emptyMissingHint, { min: minimum })}
                />
              ) : (
                <EmptyState title={t.downtime.empty} hint={fill(t.downtime.emptyHint, { min: minimum })} />
              )
            ) : (
              <>
                {phone ? (
                  <EpisodeCards
                    episodes={data.episodes}
                    selected={selected}
                    toggle={toggle}
                    timeZone={timeZone}
                    withDay={data.period?.step !== "hour"}
                  />
                ) : (
                  <div className="overflow-x-auto rounded-xl border border-slate-800 bg-slate-900">
                    <EpisodeTable
                      episodes={data.episodes}
                      selected={selected}
                      toggle={toggle}
                      timeZone={timeZone}
                      withDay={data.period?.step !== "hour"}
                    />
                  </div>
                )}
                {data.truncated && (
                  <p className="text-sm text-slate-400">
                    {fill(t.downtime.truncated, { n: String(data.episodes.length) })}
                  </p>
                )}
              </>
            )}
          </div>
        )}
      </QueryState>
      {listed.length > 0 && (
        <div
          className="fixed inset-x-0 bottom-0 z-30 flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-slate-800 bg-slate-950/95 px-3 py-2 md:sticky md:flex-nowrap md:rounded-xl md:border"
          data-testid="action-bar"
        >
          <label className="flex min-h-11 cursor-pointer items-center gap-2 whitespace-nowrap text-sm">
            <input
              ref={selectAll}
              type="checkbox"
              className="h-5 w-5 accent-sky-500"
              checked={all}
              onChange={toggleAll}
            />
            {t.downtime.selectAll}
          </label>
          <span className="tabular whitespace-nowrap text-sm text-slate-400">
            {fill(t.downtime.selected, { n: String(chosen.length) })}
          </span>
          {/* a phone: the button takes a row of its own, full width, under the thumb */}
          <button
            className="min-h-11 w-full rounded-lg px-4 font-semibold hover:brightness-110 disabled:opacity-50 md:ml-auto md:w-auto"
            style={actionStyle}
            disabled={chosen.length === 0 || siteId === null}
            onClick={() => {
              setNotice("");
              setDialog(true);
            }}
          >
            {t.downtime.setReason}
          </button>
        </div>
      )}
      {dialog && siteId !== null && (
        <ReasonDialog reasonsOf={{ site_id: siteId }} stops={chosen} onClose={() => setDialog(false)} onSaved={saved} />
      )}
    </div>
  );
}
