import { useMutation, useQuery } from "@tanstack/react-query";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { api, type Reason } from "../api/client";
import { count } from "./format";
import { fill, t } from "./i18n";
import { describeError, QueryState, Skeleton } from "./QueryState";

/** A span of one machine to give a reason: a stop of the page «Простои» or of a timeline. */
export interface StopSpan {
  machine_id: number;
  start_ts: string;
  end_ts: string | null; // null: the stop goes on — the reason lasts until the machine runs again
}

/** Focus stays inside the dialog: Tab from the last element goes to the first and back. */
function trapFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key !== "Tab") return;
  const focusable = Array.from(
    event.currentTarget.querySelectorAll<HTMLElement>("button:not([disabled]), input, textarea, select"),
  );
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

/**
 * The tree of reasons of the operator screen: a group, then a reason — the reason is given at once to every
 * chosen stop. The comment, if any, is written before.
 */
export function ReasonDialog({
  reasonsOf,
  stops,
  onClose,
  onSaved,
}: {
  /** whose reference of reasons: a site (many machines of it) or one machine */
  reasonsOf: { site_id: number } | { machine_id: number };
  stops: StopSpan[];
  onClose: () => void;
  onSaved: (n: number) => void;
}) {
  const [kind, id] = "site_id" in reasonsOf ? ["site_id", reasonsOf.site_id] : ["machine_id", reasonsOf.machine_id];
  const reasons = useQuery({
    queryKey: ["reasons", kind, id],
    queryFn: () => api<Reason[]>(`/reasons?${kind}=${id}`),
  });
  const [group, setGroup] = useState<Reason | null>(null);
  const [comment, setComment] = useState("");
  const panel = useRef<HTMLDivElement>(null);
  const save = useMutation({
    mutationFn: (reasonId: number) =>
      api<{ count: number }>("/downtime/annotations", {
        method: "POST",
        body: {
          episodes: stops.map((e) => ({ machine_id: e.machine_id, start_ts: e.start_ts, end_ts: e.end_ts })),
          reason_id: reasonId,
          comment: comment.trim() || null,
        },
      }),
    onSuccess: (result) => onSaved(result.count),
  });

  // the dialog takes the focus and gives it back when it closes
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => before?.focus();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new list of buttons (groups or reasons) gets the focus
  useEffect(() => {
    panel.current?.querySelector<HTMLElement>("[data-choice]")?.focus();
  }, [group, reasons.data]);

  const choices = group ? (group.children ?? []) : (reasons.data ?? []);
  const title = fill(t.downtime.dialogTitle, { stops: count(stops.length, t.words.downtimesOf) });
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center md:items-center">
      <div className="absolute inset-0 bg-black/60" onClick={onClose} aria-hidden="true" />
      <div
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-labelledby="reason-dialog-title"
        className="relative flex max-h-[90vh] w-full max-w-2xl flex-col gap-3 overflow-y-auto rounded-t-2xl border border-slate-700 bg-slate-900 p-4 shadow-2xl md:rounded-2xl"
        onKeyDown={(event) => {
          if (event.key === "Escape") {
            event.stopPropagation(); // closes the dialog only, not the panel or the card under it
            onClose();
          }
          trapFocus(event);
        }}
      >
        <div className="flex items-start justify-between gap-3">
          <h2 id="reason-dialog-title" className="text-lg font-semibold">
            {title}
            {group && <span className="block text-sm font-normal text-slate-400">{group.name}</span>}
          </h2>
          <button
            className="min-h-11 rounded-lg px-3 text-2xl leading-none text-slate-400 hover:bg-slate-800"
            onClick={onClose}
            aria-label={t.downtime.close}
          >
            ×
          </button>
        </div>
        <label className="flex flex-col gap-1 text-sm text-slate-300">
          {t.downtime.comment}
          <input
            className="min-h-11 rounded-lg border border-slate-700 bg-slate-950 px-3 text-base text-white"
            value={comment}
            maxLength={500}
            onChange={(event) => setComment(event.target.value)}
          />
        </label>
        <QueryState
          query={reasons}
          skeleton={<Skeleton rows={4} />}
          isEmpty={(data) => data.length === 0}
          empty={{ title: t.downtime.noReasons, hint: t.downtime.noReasonsHint }}
        >
          {() => (
            <fieldset disabled={save.isPending} className="min-w-0">
              <legend className="mb-2 text-sm font-semibold text-slate-300">
                {group ? t.downtime.reasons : t.downtime.groups}
              </legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2" data-testid="reason-choices">
                {choices.map((item) => (
                  <button
                    key={item.id}
                    data-choice
                    className="flex min-h-12 items-center justify-between gap-2 rounded-lg bg-slate-800 px-4 py-2 text-left font-medium hover:bg-slate-700 focus-visible:outline focus-visible:outline-2 focus-visible:outline-sky-400"
                    onClick={() => (group ? save.mutate(item.id) : setGroup(item))}
                  >
                    <span>{item.name}</span>
                    {!group && <span aria-hidden="true">›</span>}
                  </button>
                ))}
              </div>
            </fieldset>
          )}
        </QueryState>
        {save.isError && (
          <p className="rounded-lg bg-red-500/10 px-3 py-2 text-sm text-red-200" role="alert">
            {t.downtime.saveFailed}: {describeError(save.error)}
          </p>
        )}
        {group && (
          <button
            className="min-h-11 self-start rounded-lg bg-slate-800 px-4 font-medium hover:bg-slate-700"
            onClick={() => setGroup(null)}
          >
            {t.downtime.back}
          </button>
        )}
      </div>
    </div>
  );
}
