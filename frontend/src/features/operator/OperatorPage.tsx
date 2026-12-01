import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useEffect, useState } from "react";
import { useParams } from "react-router-dom";
import { api, type LastCycle, type Machine, type Reason } from "../../api/client";
import { SHOPFLOOR, textOn } from "../../shared/contrast";
import { duration, number, percent } from "../../shared/format";
import { t } from "../../shared/i18n";
import { PartsVsPlan } from "../../shared/PartsVsPlan";
import { StateDuration } from "../../shared/StateDuration";
import { stateLabel, stateStyle } from "../../shared/states";
import { useLive, useNow } from "../../shared/useLive";

// Touch targets for gloves: every button is at least 64 px high.
const bigButton =
  "min-h-[72px] rounded-2xl px-3 py-4 text-lg font-bold active:scale-[0.98] disabled:opacity-50 sm:px-6 sm:text-2xl";

/** A button of a fixed colour with its text chosen by contrast (shared/contrast.ts). */
const filled = (background: string) => ({ backgroundColor: background, color: textOn(background) });

function Metric({
  label,
  value,
  hint,
  wide = false,
}: {
  label: string;
  value: ReactNode;
  hint?: string;
  wide?: boolean;
}) {
  return (
    <div className={`min-w-0 rounded-2xl bg-slate-800 p-4 sm:p-5 ${wide ? "col-span-2 xl:col-span-1" : ""}`}>
      <div className="text-base font-semibold uppercase text-slate-400 sm:text-xl">{label}</div>
      <div className="tabular mt-1 break-words text-3xl font-bold sm:text-5xl">{value}</div>
      {hint && <div className="tabular mt-1 text-lg text-slate-300 sm:text-2xl">{hint}</div>}
    </div>
  );
}

/** "4 мин 32 с / 4 мин": the last cycle (part to part) and its norm; the hint tells the machining time. */
function lastCycleMetric(cycle: LastCycle | null): { value: string; hint?: string } {
  if (!cycle) return { value: "—" };
  const norm = duration(cycle.norm_s, true);
  const kind = cycle.kind === "normal" ? "" : ` · ${t.operator.cycleKinds[cycle.kind]}`;
  return {
    value: `${duration(cycle.duration_s, true)} / ${norm}`,
    hint: `${t.operator.machining} ${duration(cycle.machine_s, true)}${kind}`,
  };
}

/** The most used first; a stable sort, so without data the order of the reference stays. */
const byUse = <T extends { uses?: number }>(items: T[]): T[] =>
  [...items].sort((a, b) => (b.uses ?? 0) - (a.uses ?? 0));
const FREQUENT = 3; // one row: the picker and the buttons below it stay on the screen of a tablet
const UNDO_MS = 10_000; // how long «Отменить» stays after a reason is chosen

/** Reason buttons are neutral: their colour would mean nothing. Large text for gloves and distance. */
function ReasonButton({ label, onClick, group = false }: { label: string; onClick: () => void; group?: boolean }) {
  return (
    <button
      className={`${bigButton} flex min-h-[88px] items-center justify-between gap-3 text-left text-2xl sm:text-3xl`}
      style={filled(SHOPFLOOR.neutral)}
      onClick={onClick}
      data-reason-group={group || undefined}
    >
      <span>{label}</span>
      {group && <span aria-hidden="true">›</span>}
    </button>
  );
}

/**
 * Two taps at most: a group, then its reason. The reasons this machine got most often in the last 7 days come
 * first — one tap, above the groups; inside a group too. Without such data — the order of the reference.
 */
function ReasonPicker({
  reasons,
  onPick,
  onClose,
}: {
  reasons: Reason[];
  onPick: (id: number) => void;
  onClose?: () => void;
}) {
  const [group, setGroup] = useState<Reason | null>(null);
  const frequent = byUse(reasons.flatMap((g) => g.children ?? []))
    .filter((r) => (r.uses ?? 0) > 0)
    .slice(0, FREQUENT);
  const grid = "grid grid-cols-1 gap-3 sm:grid-cols-2 md:grid-cols-3 sm:gap-4";
  return (
    <div className="rounded-3xl bg-slate-800 p-5">
      <div className="mb-3 flex items-center justify-between gap-4">
        <h2 className="text-3xl font-bold sm:text-4xl">{group ? group.name : t.operator.reasonTitle}</h2>
        {(group || onClose) && (
          <button
            className={bigButton}
            style={filled(SHOPFLOOR.neutral)}
            onClick={() => (group ? setGroup(null) : onClose?.())}
          >
            {group ? t.common.back : t.common.cancel}
          </button>
        )}
      </div>
      {group ? (
        <div className={grid}>
          {byUse(group.children ?? []).map((item) => (
            <ReasonButton key={item.id} label={item.name} onClick={() => onPick(item.id)} />
          ))}
        </div>
      ) : (
        <>
          {frequent.length > 0 && (
            <section className="mb-2" data-testid="frequent-reasons">
              <h3 className="mb-2 text-lg font-semibold text-slate-300 sm:text-xl">{t.operator.frequent}</h3>
              <div className={grid}>
                {frequent.map((item) => (
                  <ReasonButton key={item.id} label={item.name} onClick={() => onPick(item.id)} />
                ))}
              </div>
              <h3 className="mt-3 text-lg font-semibold text-slate-300 sm:text-xl">{t.operator.allReasons}</h3>
            </section>
          )}
          <div className={grid}>
            {byUse(reasons).map((item) => (
              <ReasonButton key={item.id} label={item.name} group onClick={() => setGroup(item)} />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function ScrapPanel({ machineId, program, onDone }: { machineId: number; program: string | null; onDone: () => void }) {
  const [qty, setQty] = useState(1);
  const [busy, setBusy] = useState(false);
  const { data: reasons } = useQuery({
    queryKey: ["scrap-reasons", machineId],
    queryFn: () => api<{ id: number; name: string }[]>(`/scrap-reasons?machine_id=${machineId}`),
  });
  const save = async (reasonId: number) => {
    setBusy(true);
    try {
      await api("/scrap", { method: "POST", body: { machine_id: machineId, qty, reason_id: reasonId, program } });
      onDone();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-3xl bg-slate-800 p-6">
      <div className="mb-4 flex items-center justify-between gap-4">
        <h2 className="text-3xl font-bold">{t.operator.scrapTitle}</h2>
        <button className={`${bigButton} bg-slate-600`} onClick={onDone}>
          {t.common.cancel}
        </button>
      </div>
      <div className="mb-5 flex flex-wrap items-center gap-4">
        <span className="text-2xl text-slate-300">{t.operator.scrapQty}</span>
        <button className={`${bigButton} w-24 bg-slate-600`} onClick={() => setQty((q) => Math.max(1, q - 1))}>
          −
        </button>
        <span className="tabular w-24 text-center text-6xl font-bold">{qty}</span>
        <button className={`${bigButton} w-24 bg-slate-600`} onClick={() => setQty((q) => q + 1)}>
          +
        </button>
        <button className={`${bigButton} bg-slate-600`} onClick={() => setQty((q) => q + 5)}>
          +5
        </button>
      </div>
      <div className="mb-2 text-2xl text-slate-300">{t.operator.scrapReason}</div>
      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {(reasons ?? []).map((reason) => (
          <button
            key={reason.id}
            disabled={busy}
            className={`${bigButton} min-h-[96px] text-left text-2xl sm:text-3xl`}
            style={filled(SHOPFLOOR.scrap)}
            onClick={() => save(reason.id)}
          >
            {reason.name}
          </button>
        ))}
      </div>
    </div>
  );
}

export function OperatorPage() {
  const machineId = Number(useParams().machineId);
  const { data: machine, isError } = useQuery({
    queryKey: ["machine", machineId],
    queryFn: () => api<Machine>(`/machines/${machineId}`),
  });
  const { data: reasons } = useQuery({
    queryKey: ["reasons", machineId],
    queryFn: () => api<Reason[]>(`/reasons?machine_id=${machineId}`),
  });
  const { machines, connected } = useLive();
  const now = useNow();
  const [panel, setPanel] = useState<"none" | "reason" | "scrap" | "collision">("none");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  // the reason just chosen: «Причина: … · Отменить» for UNDO_MS, then it stays
  const [undo, setUndo] = useState<{ id: number; name: string } | null>(null);
  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(null), UNDO_MS);
    return () => window.clearTimeout(timer);
  }, [undo]);

  const live = machines[machineId] ?? machine?.live ?? null;
  if (isError) return <p className="p-8 text-3xl">{t.operator.notFound}</p>;
  if (!machine || !live) return <p className="p-8 text-3xl text-slate-400">{t.common.loading}</p>;

  const state = live.state;
  const seconds = live.since ? (now - Date.parse(live.since)) / 1000 : 0;
  const isDown = state !== "RUN";
  // The reason is requested automatically once the stop is long enough to become STOP (or on alarm).
  const needsReason = (state === "STOP" || state === "ALARM") && !live.reason;
  const shift = live.shift;

  const pickReason = async (reasonId: number) => {
    try {
      const created = await api<{ id: number }>("/annotations", {
        method: "POST",
        body: { machine_id: machineId, start_ts: live.downtime_since ?? live.since, reason_id: reasonId },
      });
      const all = (reasons ?? []).flatMap((group) => [group, ...(group.children ?? [])]);
      setUndo({ id: created.id, name: all.find((r) => r.id === reasonId)?.name ?? "" });
      setNotice("");
      setPanel("none");
    } catch {
      // e.g. the stop has just ended and a new one began: the server takes the reason of the current stop only
      setNotice(t.operator.reasonFailed);
    }
  };
  // «Отменить»: the reason just chosen is deleted, the screen asks for a reason again
  const cancelReason = async () => {
    if (!undo) return;
    setBusy(true);
    try {
      await api(`/annotations/${undo.id}`, { method: "DELETE" });
      setUndo(null);
      setNotice(t.operator.reasonUndone);
    } catch {
      setNotice(t.operator.undoFailed);
    } finally {
      setBusy(false);
    }
  };
  const markCollision = async () => {
    setBusy(true);
    try {
      await api(`/machines/${machineId}/collisions`, { method: "POST", body: {} });
      setNotice(t.geometry.collisionSaved);
      setPanel("none");
    } finally {
      setBusy(false);
    }
  };
  const toggleSetup = async () => {
    setBusy(true);
    try {
      await api(`/machines/${machineId}/setup`, { method: "POST", body: { active: !live.setup_active } });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-full flex-col gap-3 p-3 sm:gap-5 sm:p-5">
      {!connected && (
        <div className="rounded-xl bg-amber-500 px-4 py-3 text-xl font-semibold text-black">
          {t.common.connectionLost}
        </div>
      )}
      <header className="flex items-baseline justify-between gap-4">
        <h1 className="text-2xl font-bold sm:text-4xl">{machine.name}</h1>
        <span className="text-lg text-slate-400 sm:text-2xl">{shift ? `${t.operator.shift}: ${shift.name}` : ""}</span>
      </header>

      <section className="rounded-3xl p-5 sm:p-8" style={stateStyle(state)}>
        <div className="flex flex-wrap items-baseline justify-between gap-x-4">
          <div className="text-5xl font-extrabold uppercase tracking-wide sm:text-7xl">{stateLabel(state)}</div>
          <StateDuration
            state={state}
            seconds={live.since ? seconds : null}
            wordsClass="text-2xl font-semibold sm:text-4xl"
            valueClass="text-5xl font-bold sm:text-7xl"
          />
        </div>
        {isDown && live.reason && (
          <div className="mt-3 text-2xl font-semibold sm:text-3xl">
            {t.operator.reasonSet}: {live.reason.name}
          </div>
        )}
      </section>

      {notice && <div className="rounded-xl bg-purple-800 px-5 py-3 text-2xl font-semibold">{notice}</div>}
      {undo && (
        <output
          className="flex flex-wrap items-center justify-between gap-3 rounded-2xl px-5 py-3"
          style={filled(SHOPFLOOR.neutralDark)}
          data-testid="reason-undo"
        >
          <span className="text-2xl font-semibold sm:text-3xl">
            {t.operator.reasonSet}: {undo.name}
          </span>
          <button className={bigButton} style={filled(SHOPFLOOR.neutral)} disabled={busy} onClick={cancelReason}>
            {t.operator.undo}
          </button>
        </output>
      )}
      {panel === "scrap" ? (
        <ScrapPanel machineId={machineId} program={live.program} onDone={() => setPanel("none")} />
      ) : panel === "collision" ? (
        <section className="space-y-5 rounded-3xl bg-slate-800 p-6">
          <h2 className="text-3xl font-bold">{t.geometry.confirmCollision}</h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <button
              className={`${bigButton} min-h-[96px]`}
              style={filled(SHOPFLOOR.collision)}
              disabled={busy}
              onClick={markCollision}
            >
              {t.geometry.collisionYes}
            </button>
            <button
              className={`${bigButton} min-h-[96px]`}
              style={filled(SHOPFLOOR.neutral)}
              onClick={() => setPanel("none")}
            >
              {t.common.cancel}
            </button>
          </div>
        </section>
      ) : (needsReason && !undo) || panel === "reason" ? (
        <ReasonPicker
          reasons={reasons ?? []}
          onPick={pickReason}
          onClose={needsReason ? undefined : () => setPanel("none")}
        />
      ) : (
        <section className="grid grid-cols-2 gap-3 sm:gap-5 xl:grid-cols-4">
          <Metric label={t.operator.program} value={live.program ?? "—"} />
          <Metric
            label={t.operator.parts}
            value={
              <PartsVsPlan
                stacked
                good={shift?.good_parts}
                plan={shift?.plan_now}
                planClass="mt-1 text-2xl font-semibold sm:text-4xl"
              />
            }
          />
          <Metric label={t.operator.planShift} value={number(shift?.plan_shift)} />
          <Metric label={t.operator.oee} value={percent(shift?.oee)} />
          <Metric label={t.operator.lastCycle} wide {...lastCycleMetric(live.last_cycle)} />
        </section>
      )}

      <footer className="mt-auto grid grid-cols-2 gap-3 sm:gap-5 xl:grid-cols-4">
        <button
          className={bigButton}
          style={filled(SHOPFLOOR.neutral)}
          disabled={!isDown}
          onClick={() => setPanel(panel === "reason" ? "none" : "reason")}
        >
          {live.reason ? t.operator.changeReason : t.operator.setReason}
        </button>
        <button
          className={bigButton}
          style={filled(SHOPFLOOR.scrap)}
          onClick={() => setPanel(panel === "scrap" ? "none" : "scrap")}
        >
          {t.operator.scrap}
          {shift && shift.scrap_parts > 0 ? ` (${number(shift.scrap_parts)})` : ""}
        </button>
        <button
          className={bigButton}
          style={live.setup_active ? stateStyle("SETUP") : filled(SHOPFLOOR.neutral)}
          disabled={busy}
          onClick={toggleSetup}
        >
          {live.setup_active ? t.operator.setupOff : t.operator.setupOn}
        </button>
        <button
          className={bigButton}
          style={filled(SHOPFLOOR.collision)}
          onClick={() => setPanel(panel === "collision" ? "none" : "collision")}
        >
          {t.geometry.collision}
        </button>
      </footer>
    </div>
  );
}
