import { useQuery } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { api, type BackupRun, type SystemState as State } from "../../api/client";
import { t } from "../../shared/i18n";
import { formatMoment } from "../repairs/common";

const s = t.system;

/** 75 -> "75 с", 400 -> "7 мин", 9000 -> "2.5 ч". */
export function duration(seconds: number): string {
  if (seconds < 120) return `${seconds.toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ${s.sec}`;
  if (seconds < 7200) return `${Math.round(seconds / 60)} ${s.min}`;
  return `${(seconds / 3600).toLocaleString("ru-RU", { maximumFractionDigits: 1 })} ${s.h}`;
}

function ago(iso: string | null, now: string): string {
  if (!iso) return "—";
  const seconds = Math.max(0, (Date.parse(now) - Date.parse(iso)) / 1000);
  return s.ago.replace("{t}", duration(Math.round(seconds)));
}

/** Text in red when something is wrong: the same judgement as the notifications. */
function Flag({ bad, children }: { bad: boolean; children: ReactNode }) {
  return <span className={bad ? "font-semibold text-red-400" : undefined}>{children}</span>;
}

function Metric({ label, bad, value, hint }: { label: string; bad: boolean; value: string; hint: string }) {
  return (
    <div className="rounded-lg bg-slate-800 p-3">
      <div className="text-sm text-slate-400">{label}</div>
      <div className={`tabular text-xl font-semibold ${bad ? "text-red-400" : ""}`}>{value}</div>
      <div className="text-xs text-slate-400">{hint}</div>
    </div>
  );
}

function backupText(run: BackupRun | null, now: string): string {
  if (!run) return s.backupNone;
  return `${run.ok ? s.backupOk : s.backupFailed}, ${ago(run.finished_at, now)}`;
}

/** The block "Состояние системы" of the service page: collectors, delivery, the worker, backups. */
export function SystemStatePanel() {
  const { data } = useQuery({
    queryKey: ["system-state"],
    queryFn: () => api<State>("/system/state"),
    refetchInterval: 15_000,
  });
  if (!data) return null;
  const { now, worker, thresholds: limits } = data;
  const backup = data.backups.backup;
  const staleBackup =
    backup !== null &&
    (!data.backups.last_good_backup ||
      Date.parse(now) - Date.parse(data.backups.last_good_backup.finished_at) > limits.backup_stale_hours * 3600_000);
  return (
    <section className="rounded-xl bg-slate-900 p-4" aria-labelledby="system-state">
      <h2 id="system-state" className="text-lg font-semibold">
        {s.title}
      </h2>
      <p className="mb-3 text-sm text-slate-400">{s.hint}</p>
      <div className="mb-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Metric
          label={s.ingest}
          bad={data.collectors.some((c) => c.late)}
          value={data.ingest.lag_s === null ? s.noData : duration(data.ingest.lag_s)}
          hint={s.ingestHint.replace("{s}", String(limits.ingest_lag_s))}
        />
        <Metric
          label={s.worker}
          bad={worker.slow}
          value={worker.tick_s === null ? "—" : duration(worker.tick_s)}
          hint={
            worker.last_tick_at
              ? `${ago(worker.last_tick_at, now)} · ${s.workerHint
                  .replace("{s}", String(limits.worker_tick_s))
                  .replace("{n}", String(worker.machines ?? 0))}`
              : s.workerNever
          }
        />
        <Metric
          label={s.queue}
          bad={worker.queue_late}
          value={worker.queue_machines === 0 ? s.queueEmpty : String(worker.queue_machines)}
          hint={
            worker.queue_wait_s === null
              ? ""
              : s.queueWait
                  .replace("{n}", String(worker.queue_machines))
                  .replace("{wait}", duration(Math.round(worker.queue_wait_s)))
          }
        />
        <Metric
          label={s.backup}
          bad={Boolean(backup && !backup.ok) || staleBackup}
          value={backupText(backup, now)}
          hint={`${s.restoreCheck}: ${backupText(data.backups.restore_check, now)}`}
        />
      </div>
      <h3 className="mb-1 font-semibold">{s.collectors}</h3>
      {data.collectors.length === 0 && <p className="text-slate-400">{s.noCollectors}</p>}
      {data.collectors.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="text-left text-slate-400">
              <tr>
                <th className="px-2 py-1">{s.collector}</th>
                <th className="px-2 py-1">{s.where}</th>
                <th className="px-2 py-1">{s.version}</th>
                <th className="px-2 py-1">{s.heartbeat}</th>
                <th className="px-2 py-1 text-right">{s.buffer}</th>
                <th className="px-2 py-1 text-right">{s.lag}</th>
              </tr>
            </thead>
            <tbody>
              {data.collectors.map((c) => (
                <tr key={c.id} className="tabular border-t border-slate-800" data-collector={c.id}>
                  <td className="px-2 py-2 font-medium">{c.name}</td>
                  <td className="px-2 py-2 text-slate-300">
                    {c.org_name} · {c.site_name}
                  </td>
                  <td className="px-2 py-2">
                    <Flag bad={c.outdated}>{c.version ?? "—"}</Flag>
                    {c.outdated && (
                      <span className="ml-1 text-xs text-red-400">
                        ({s.outdated.replace("{min}", limits.collector_min_version)})
                      </span>
                    )}
                  </td>
                  <td className="px-2 py-2" title={formatMoment(c.last_heartbeat)}>
                    <Flag bad={!c.online && c.last_heartbeat !== null}>
                      {c.online ? s.online : s.offline}, {ago(c.last_heartbeat, now)}
                    </Flag>
                  </td>
                  <td className="px-2 py-2 text-right">
                    <Flag bad={c.buffer_high}>{c.buffer_size ?? "—"}</Flag>
                  </td>
                  <td className="px-2 py-2 text-right">
                    <Flag bad={c.late}>{c.lag_s === null ? (c.online ? s.noData : "—") : duration(c.lag_s)}</Flag>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
