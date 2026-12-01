import type { ReactNode } from "react";
import { Link } from "react-router-dom";
import { type Live, type Machine, type Overview, query } from "../../api/client";
import { textOn } from "../../shared/contrast";
import { count, duration, number, percent, percentChange, percentValue, plural, points } from "../../shared/format";
import { fill, t } from "../../shared/i18n";
import { STATE_COLORS, stateLabel, stateStyle } from "../../shared/states";
import { ChangePp } from "./ChangePp";

/** Problems first: the order of the machine buttons and of the bar of states. */
export const PROBLEM_ORDER = ["ALARM", "STOP", "OFFLINE", "SETUP", "IDLE", "RUN"];
/** Stops that need a reason: the operator is asked for it on STOP and ALARM. */
const NEED_REASON = ["STOP", "ALARM"];

export function Panel({
  title,
  aside,
  hint,
  children,
  testId,
}: {
  title: string;
  aside?: ReactNode;
  hint?: string;
  children: ReactNode;
  testId?: string;
}) {
  return (
    <section className="rounded-xl border border-slate-800 bg-slate-900 p-4" data-testid={testId}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <h2 className="text-base font-semibold">{title}</h2>
        {aside}
      </div>
      {hint && <p className="text-xs text-slate-400">{hint}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** An empty list said in one line: no big empty card. */
function EmptyLine({ title, text, hint }: { title: string; text: string; hint?: string }) {
  return (
    <section
      className="flex flex-wrap items-baseline gap-x-2 rounded-xl border border-slate-800 bg-slate-900 px-4 py-3"
      title={hint}
    >
      <h2 className="text-base font-semibold">{title}</h2>
      <span className="text-sm text-slate-400">— {text}</span>
    </section>
  );
}

/** Change of a count to the previous period: "▲ +8,4 % к прошлому периоду". */
function RelativeChange({ change, comparable }: { change: number | null; comparable: boolean }) {
  if (change === null || !comparable) return <span className="text-xs text-slate-500">{t.overview.noCompare}</span>;
  return (
    <span className={`tabular text-sm font-semibold ${change >= 0 ? "text-emerald-400" : "text-red-400"}`}>
      {change >= 0 ? "▲ " : "▼ "}
      {percentChange(change)} <span className="font-normal text-slate-400">{t.overview.vsPrevious}</span>
    </span>
  );
}

/** Output: the number of parts large; good, scrap and the share of good parts as numbers. */
export function OutputCard({ output, comparable }: { output: Overview["output"]; comparable: boolean }) {
  const share = output.total > 0 ? output.good / output.total : null;
  const cell = (label: string, value: string, tone = "") => (
    <div>
      <dt className="text-xs text-slate-400">{label}</dt>
      <dd className={`tabular text-lg font-semibold ${tone}`}>{value}</dd>
    </div>
  );
  return (
    <Panel title={t.overview.output} testId="output">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <span className="tabular text-4xl font-bold">{number(output.total)}</span>
        <span className="text-slate-400">{plural(output.total, t.words.parts)}</span>
      </div>
      <dl className="mt-2 grid grid-cols-3 gap-2">
        {cell(t.overview.good, number(output.good))}
        {cell(t.overview.scrap, number(output.scrap), output.scrap > 0 ? "text-red-300" : "")}
        {cell(t.overview.goodShare, percent(share, 1))}
      </dl>
      <div className="mt-2">
        <RelativeChange change={output.change} comparable={comparable} />
      </div>
    </Panel>
  );
}

/** Machines now: one bar of their states, counts of the states that have machines, problem machines first. */
export function MachinesNowCard({
  machines,
  live,
  onPick,
}: {
  machines: Machine[];
  live: Record<number, Live>;
  onPick: (id: number) => void;
}) {
  const stateOf = (m: Machine) => live[m.id]?.state ?? m.live?.state ?? "OFFLINE";
  const rank = (state: string) => {
    const i = PROBLEM_ORDER.indexOf(state);
    return i < 0 ? PROBLEM_ORDER.length : i;
  };
  const counts = PROBLEM_ORDER.map((state) => ({
    state,
    n: machines.filter((m) => stateOf(m) === state).length,
  })).filter((c) => c.n > 0);
  const sorted = [...machines].sort(
    (a, b) => rank(stateOf(a)) - rank(stateOf(b)) || a.name.localeCompare(b.name, "ru", { numeric: true }),
  );
  return (
    <Panel
      title={t.overview.machinesNow}
      aside={<span className="text-sm text-slate-400">{count(machines.length, t.words.machines)}</span>}
      testId="machines-now"
    >
      {machines.length > 0 && (
        <div className="flex h-3 overflow-hidden rounded bg-slate-800" aria-hidden="true">
          {counts.map((c) => (
            <div
              key={c.state}
              title={`${stateLabel(c.state)}: ${c.n}`}
              style={{ flexGrow: c.n, backgroundColor: STATE_COLORS[c.state] }}
            />
          ))}
        </div>
      )}
      <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm" data-testid="state-counts">
        {counts.map((c) => (
          <span key={c.state} className="flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rounded-sm" style={{ backgroundColor: STATE_COLORS[c.state] }} />
            {stateLabel(c.state)}
            <span className="tabular font-semibold">{number(c.n)}</span>
          </span>
        ))}
      </div>
      <div className="mt-3 flex flex-wrap gap-1.5">
        {sorted.map((m) => (
          <button
            key={m.id}
            onClick={() => onPick(m.id)}
            className="rounded-md px-2 py-1 text-xs font-semibold"
            style={stateStyle(stateOf(m))}
            title={stateLabel(stateOf(m))}
            data-state={stateOf(m)}
          >
            {m.name}
          </button>
        ))}
      </div>
    </Panel>
  );
}

const ACTION = "#0369a1"; // the main action (sky-700), its text by contrast
const action = { backgroundColor: ACTION, color: textOn(ACTION) };

/**
 * «Разметить 3 простоя»: the page «Простои» on what was counted here — the period, the site and area (and the
 * machine of a side panel), only the stops still missing a reason.
 */
export function ReviewLink({ to, stops, className = "" }: { to: string; stops: number; className?: string }) {
  return (
    <Link
      to={to}
      className={`inline-flex min-h-11 items-center rounded-lg px-3 text-sm font-semibold hover:brightness-110 ${className}`}
      style={action}
      data-testid="review-link"
    >
      {fill(t.overview.review, { stops: count(stops, t.words.downtimes) })}
    </Link>
  );
}

/** The address of the page «Простои» for what the overview counted (``machine``: one machine). */
export function reviewPath(period: string, siteId: number, areaId: number | null, machine?: number): string {
  return `/downtime${query({ period, site: siteId, area: areaId, machine, missing: 1 })}`;
}

/** "короткие простои 6 мин", "наладка 4 мин": the rest of the time without a reason, by state. */
const otherLabel = (state: string) => t.overview.shortStops[state] ?? stateLabel(state).toLowerCase();

/**
 * Downtime by reason; the stops nobody gave a reason come first, as a row of their own: the stops of the page
 * «Простои» with its default filters (ADR 0016) — the same number there and here, with the threshold said;
 * the ones with a reason on a part of them apart. ``review``: the link to the page, for those who may give reasons.
 */
export function DowntimeCard({ downtime, review }: { downtime: Overview["downtime"]; review?: string | null }) {
  const { unexplained } = downtime;
  const stops = unexplained.episodes;
  const none = stops.unexplained;
  const partial = stops.partial;
  const threshold = t.overview.fromLength.replace("{min}", duration(stops.min_duration_s));
  // by state only when there are both: one state would repeat the row
  const byState = NEED_REASON.filter((s) => (none.by_state[s]?.count ?? 0) > 0);
  const others = Object.entries(unexplained.other_by_state).filter(([, v]) => v >= 60);
  const partly = (partial.count === 1 ? t.overview.partlyOne : t.overview.partly)
    .replace("{n}", number(partial.count))
    .replace("{time}", duration(partial.unexplained_s));
  const rows = [
    ...downtime.reasons.map((r) => ({
      key: `r${r.reason_id}`,
      label: r.name,
      seconds: r.duration_s,
      count: r.count,
      color: r.color ?? "#64748b",
    })),
    ...(downtime.other_reasons_s > 0
      ? [
          {
            key: "other",
            label: t.overview.otherReasons,
            seconds: downtime.other_reasons_s,
            count: null,
            color: "#475569",
          },
        ]
      : []),
  ];
  const max = Math.max(...rows.map((r) => r.seconds), 1);
  if (rows.length === 0 && none.count === 0 && partial.count === 0 && !others.length)
    return <EmptyLine title={t.overview.downtime} text={t.overview.noDowntime} />;
  return (
    <Panel title={t.overview.downtime} testId="downtime">
      <div
        className={`rounded-lg border px-3 py-2 ${none.count > 0 || partial.count > 0 ? "border-amber-500/50 bg-amber-500/10" : "border-slate-700"}`}
        data-testid="without-reason"
      >
        <div className="flex flex-wrap items-baseline justify-between gap-x-3">
          <span className="font-semibold">{t.overview.withoutReason}</span>
          <span className="tabular font-semibold">
            {count(none.count, t.words.downtimes)} {threshold} · {duration(none.duration_s)}
          </span>
        </div>
        {byState.length > 1 && (
          <div className="mt-0.5 text-xs text-slate-300">
            {byState.map((s) => `${stateLabel(s)} ${duration(none.by_state[s].duration_s)}`).join(" · ")}
          </div>
        )}
        {partial.count > 0 && (
          <div className="mt-0.5 text-xs text-amber-200" data-testid="partly">
            {partly}
          </div>
        )}
        {review && none.count + partial.count > 0 && (
          <ReviewLink to={review} stops={none.count + partial.count} className="mt-2" />
        )}
      </div>
      {rows.length > 0 && (
        <ul className="mt-3 space-y-2">
          {rows.map((r) => (
            <li key={r.key}>
              <div className="flex justify-between gap-2 text-sm">
                <span className="truncate">{r.label}</span>
                <span className="tabular shrink-0 text-slate-300">
                  {duration(r.seconds)}
                  {r.count ? <span className="text-slate-500"> · {count(r.count, t.words.downtimes)}</span> : null}
                </span>
              </div>
              <div
                className="mt-1 h-1.5 rounded"
                style={{ width: `${Math.max((r.seconds / max) * 100, 1)}%`, backgroundColor: r.color }}
              />
            </li>
          ))}
        </ul>
      )}
      {others.length > 0 && (
        <p className="mt-3 text-xs text-slate-400">
          {t.overview.alsoWithoutReason}: {others.map(([s, v]) => `${otherLabel(s)} ${duration(v)}`).join(" · ")}
        </p>
      )}
    </Panel>
  );
}

export function BelowUsualCard({ data, onPick }: { data: Overview; onPick: (id: number) => void }) {
  const hint = t.overview.belowUsualHint.replace("{pp}", points(data.settings.utilization_drop_pp / 100, 0));
  if (!data.below_usual.length)
    return <EmptyLine title={t.overview.belowUsual} text={t.overview.belowUsualEmpty} hint={hint} />;
  return (
    <Panel title={t.overview.belowUsual} hint={hint} testId="below-usual">
      <ul className="divide-y divide-slate-800">
        {data.below_usual.map((row) => (
          <li key={row.machine_id}>
            <button
              className="flex w-full items-baseline justify-between gap-3 py-2 text-left hover:bg-slate-800/50"
              onClick={() => onPick(row.machine_id)}
            >
              <span className="min-w-0">
                <span className="block truncate font-medium">{row.name}</span>
                <span className="tabular text-sm text-slate-400">
                  {percent(row.utilization)} · {t.overview.usual.toLowerCase()} {percent(row.usual)}
                </span>
              </span>
              <ChangePp change={row.change} />
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function SlowCyclesCard({ data, onPick }: { data: Overview; onPick: (id: number) => void }) {
  const hint = t.overview.slowCyclesHint.replace("{pct}", percentValue(data.settings.slow_cycle_pct));
  if (!data.slow_cycles.length)
    return <EmptyLine title={t.overview.slowCycles} text={t.overview.slowCyclesEmpty} hint={hint} />;
  return (
    <Panel title={t.overview.slowCycles} hint={hint} testId="slow-cycles">
      <ul className="divide-y divide-slate-800">
        {data.slow_cycles.map((row) => (
          <li key={`${row.machine_id}:${row.program}`}>
            <button
              className="block w-full py-2 text-left hover:bg-slate-800/50"
              onClick={() => onPick(row.machine_id)}
            >
              <span className="flex items-baseline justify-between gap-2">
                <span className="truncate font-medium">
                  {row.name} · <span className="text-slate-300">{row.program ?? "—"}</span>
                </span>
                <span className="tabular shrink-0 text-sm font-semibold text-red-400">
                  +{duration(row.diff_s, true)} ({percentChange(row.diff_pct / 100)})
                </span>
              </span>
              <span className="tabular block text-sm text-slate-400">
                {t.overview.fact} {duration(row.median_s, true)} · {t.overview.norm} {duration(row.norm_s, true)}{" "}
                {t.overview.perPart} · {count(row.cycles, t.words.cycles)}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  );
}
