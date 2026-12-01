import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type CSSProperties, useState } from "react";
import { ApiError, api, type DowntimeEpisode, query } from "../api/client";
import { textOn } from "./contrast";
import { duration } from "./format";
import { fill, t } from "./i18n";
import { describeError, ErrorState, Skeleton } from "./QueryState";
import { ReasonDialog } from "./ReasonDialog";
import { useMe } from "./session";
import { stateLabel, stateStyle } from "./states";

// The card of a stop tapped on a timeline (production, the side panel of the overview, the page of a machine):
// the episode of that moment by the server's one grouping (STOP with the IDLE it grew from), its reason and who
// gave it; for those who give reasons after the fact (menu.downtime, ADR 0016) — «Указать причину» / «Изменить»
// / «Снять». «Снять» takes the reason off this stop only, not off what the same reason covered next to it.

const formats = new Map<string, Intl.DateTimeFormat>();
/** "01.12, 10:48" in the zone of the site (the browser's when not given). */
function moment(iso: string, timeZone?: string): string {
  const key = timeZone ?? "";
  let format = formats.get(key);
  if (!format) {
    format = new Intl.DateTimeFormat("ru-RU", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
      timeZone,
    });
    formats.set(key, format);
  }
  return format.format(new Date(iso));
}

const BUTTON = "#334155"; // neutral actions (slate-700), the text by contrast
const button = { backgroundColor: BUTTON, color: textOn(BUTTON) };

/** Everything that shows reasons is read again after a change: timelines, the Pareto, the overview, the page. */
export const REASON_QUERIES = [
  "episode",
  "downtime",
  "overview",
  "pareto",
  "timeline",
  "panel-pareto",
  "panel-timeline",
  "passport-timeline",
];

function Row({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex gap-2">
      <dt className="w-28 shrink-0 text-slate-400">{label}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

export function EpisodePopup({
  machineId,
  at,
  timeZone,
  onClose,
  className = "",
  style,
}: {
  machineId: number;
  /** a moment of the tapped segment, ms */
  at: number;
  timeZone?: string;
  onClose: () => void;
  className?: string;
  style?: CSSProperties;
}) {
  const { data: me } = useMe();
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState(false);
  const params = query({ machine_id: machineId, at: new Date(at).toISOString() });
  const card = useQuery({
    queryKey: ["episode", params],
    queryFn: () => api<DowntimeEpisode>(`/downtime/episode${params}`),
    retry: (failures, error) => !(error instanceof ApiError && error.status === 404) && failures < 1,
  });
  const refresh = () => {
    for (const key of REASON_QUERIES) queryClient.invalidateQueries({ queryKey: [key] });
  };
  const remove = useMutation({
    mutationFn: (episode: DowntimeEpisode) =>
      api(
        `/downtime/annotations${query({ machine_id: episode.machine_id, from: episode.start_ts, to: episode.end_ts })}`,
        { method: "DELETE" },
      ),
    onSuccess: refresh,
  });
  const canGive = Boolean(me?.menu.downtime);
  const episode = card.data;
  const running = card.error instanceof ApiError && card.error.status === 404;

  return (
    <section
      className={`z-30 w-80 max-w-full rounded-xl border border-slate-700 bg-slate-900 p-3 text-sm shadow-2xl ${className}`}
      style={style}
      aria-label={t.episode.title}
      data-testid="episode-card"
      onKeyDown={(event) => {
        if (event.key === "Escape") {
          event.stopPropagation(); // the card closes, not the panel it lies on
          onClose();
        }
      }}
    >
      <div className="mb-2 flex items-start justify-between gap-2">
        {episode ? (
          <span className="rounded px-2 py-0.5 text-xs font-semibold" style={stateStyle(episode.state)}>
            {stateLabel(episode.state)}
          </span>
        ) : (
          <span className="font-semibold">{t.episode.title}</span>
        )}
        <button
          className="-m-1 min-h-11 min-w-11 rounded-lg text-xl leading-none text-slate-400 hover:bg-slate-800"
          onClick={onClose}
          aria-label={t.episode.close}
        >
          ×
        </button>
      </div>
      {running ? (
        <p className="text-slate-300">{t.episode.running}</p>
      ) : card.isError ? (
        <ErrorState error={card.error} onRetry={() => card.refetch()} retrying={card.isFetching} />
      ) : !episode ? (
        <Skeleton rows={3} />
      ) : (
        <>
          <dl className="space-y-1">
            <Row label={t.episode.start}>
              <span className="tabular">{moment(episode.start_ts, timeZone)}</span>
            </Row>
            <Row label={t.episode.length}>
              <span className="tabular">
                {duration(episode.duration_s)}
                {episode.open && <span className="text-slate-400"> · {t.episode.going}</span>}
              </span>
            </Row>
            <Row label={t.episode.reason}>
              {episode.status === "none" || !episode.reason ? (
                <span className="font-semibold text-amber-300" data-testid="episode-reason">
                  {t.episode.none}
                </span>
              ) : (
                <span className="block" data-testid="episode-reason">
                  <span className="font-semibold">{episode.reason.name}</span>
                  {episode.status === "partial" && (
                    <span className="block text-amber-300">
                      {fill(t.episode.partial, { time: duration(episode.unexplained_s) })}
                    </span>
                  )}
                  {episode.annotated_by && episode.annotated_at && (
                    <span className="block text-xs text-slate-400">
                      {fill(t.episode.by, {
                        who: episode.annotated_by,
                        when: moment(episode.annotated_at, timeZone),
                      })}
                      {episode.comment ? ` · ${episode.comment}` : ""}
                    </span>
                  )}
                </span>
              )}
            </Row>
          </dl>
          {canGive && (
            <div className="mt-3 flex flex-wrap gap-2">
              <button
                className="min-h-11 rounded-lg px-4 font-semibold hover:brightness-125"
                style={button}
                onClick={() => setDialog(true)}
              >
                {episode.status === "none" ? t.episode.give : t.episode.change}
              </button>
              {episode.status !== "none" && (
                <button
                  className="min-h-11 rounded-lg px-4 font-semibold hover:brightness-125 disabled:opacity-60"
                  style={button}
                  disabled={remove.isPending}
                  onClick={() => remove.mutate(episode)}
                >
                  {remove.isPending ? t.episode.removing : t.episode.remove}
                </button>
              )}
            </div>
          )}
          {remove.isError && (
            <p className="mt-2 rounded-lg bg-red-500/10 px-3 py-2 text-red-200" role="alert">
              {t.episode.removeFailed}: {describeError(remove.error)}
            </p>
          )}
        </>
      )}
      {dialog && episode && (
        <ReasonDialog
          reasonsOf={{ machine_id: episode.machine_id }}
          stops={[episode]}
          onClose={() => setDialog(false)}
          onSaved={() => {
            setDialog(false);
            refresh();
          }}
        />
      )}
    </section>
  );
}
