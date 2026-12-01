/**
 * What a block shows while its data is not there: a skeleton while loading, "нет данных" with a hint what to
 * do, an error with «Повторить», and a mark when the data shown is stale (older than two refresh intervals).
 * One look for every page instead of a bare "Загрузка…".
 */
import type { UseQueryResult } from "@tanstack/react-query";
import type { ReactNode } from "react";
import { ApiError } from "../api/client";
import { t } from "./i18n";
import { useNow } from "./useLive";

/** A grey placeholder of the shape of what is coming. */
export function SkeletonBlock({ className = "h-4 w-full" }: { className?: string }) {
  return <div className={`animate-pulse rounded bg-slate-800 ${className}`} />;
}

/** Lines of a list or a table. */
export function Skeleton({ rows = 3, className = "" }: { rows?: number; className?: string }) {
  return (
    <div className={`space-y-2 ${className}`} aria-busy="true" data-testid="skeleton">
      <span className="sr-only">{t.load.loading}</span>
      {Array.from({ length: rows }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have nothing but their place
        <SkeletonBlock key={i} className={`h-4 ${i === rows - 1 ? "w-2/3" : "w-full"}`} />
      ))}
    </div>
  );
}

/** Cards of a grid: ``count`` blocks of ``height``. */
export function SkeletonCards({
  count,
  className = "h-32",
  grid = "grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4",
}: {
  count: number;
  className?: string;
  grid?: string;
}) {
  return (
    <div className={grid} aria-busy="true" data-testid="skeleton">
      <span className="sr-only">{t.load.loading}</span>
      {Array.from({ length: count }, (_, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: placeholders have nothing but their place
        <SkeletonBlock key={i} className={`rounded-xl ${className}`} />
      ))}
    </div>
  );
}

/** While a page itself (its code) is loading. */
export function PageSkeleton() {
  return (
    <div className="space-y-4 p-3 md:p-4">
      <SkeletonBlock className="h-9 w-72 max-w-full rounded-lg" />
      <SkeletonCards count={4} />
      <SkeletonCards count={3} className="h-48" grid="grid grid-cols-1 gap-4 lg:grid-cols-3" />
    </div>
  );
}

/** Nothing to show, and what can be done about it. */
export function EmptyState({
  title = t.load.empty,
  hint,
  large = false,
}: {
  title?: string;
  hint?: string;
  large?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border border-dashed border-slate-700 text-center ${large ? "p-10" : "p-4"}`}
      data-testid="empty"
    >
      <p className={`font-semibold text-slate-300 ${large ? "text-3xl" : ""}`}>{title}</p>
      {hint && <p className={`mt-1 text-slate-400 ${large ? "text-xl" : "text-sm"}`}>{hint}</p>}
    </div>
  );
}

/** What went wrong, in words a user understands. */
export function describeError(error: unknown): string {
  if (error instanceof ApiError) {
    if (error.status === 403 || error.status === 404) return t.load.noAccess;
    if (error.status >= 500) return t.load.serverError.replace("{status}", String(error.status));
    return error.message || t.load.serverError.replace("{status}", String(error.status));
  }
  return t.load.offline; // fetch failed: no network or no server
}

/** The data did not come: the reason and «Повторить». */
export function ErrorState({
  error,
  onRetry,
  retrying = false,
  large = false,
}: {
  error: unknown;
  onRetry: () => void;
  retrying?: boolean;
  large?: boolean;
}) {
  return (
    <div
      className={`rounded-lg border border-red-500/40 bg-red-500/10 ${large ? "p-8 text-center" : "p-4"}`}
      data-testid="error"
    >
      <p className={`font-semibold text-red-200 ${large ? "text-3xl" : ""}`}>{t.load.error}</p>
      <p className={`mt-1 text-slate-300 ${large ? "text-xl" : "text-sm"}`}>{describeError(error)}</p>
      <button
        className={`mt-3 rounded-lg bg-slate-700 font-semibold text-white hover:bg-slate-600 disabled:opacity-60 ${large ? "px-8 py-4 text-2xl" : "px-4 py-2"}`}
        onClick={onRetry}
        disabled={retrying}
      >
        {retrying ? t.load.retrying : t.load.retry}
      </button>
    </div>
  );
}

/** The time of the last update and whether it is older than two refresh intervals. */
export function useStale(updatedAt: number, intervalMs: number | null | undefined): boolean {
  const now = useNow(10_000);
  return Boolean(intervalMs && updatedAt > 0 && now - updatedAt > 2 * intervalMs);
}

/** "15:14": the time of an update, as the browser's clock says it. */
export const timeOfDay = (moment: number) =>
  new Date(moment).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });

/** "данные устарели · обновлено 15:14" when the last update is older than two refresh intervals. */
export function StaleBadge({
  updatedAt,
  intervalMs,
  withTime = true,
}: {
  updatedAt: number;
  intervalMs: number;
  /** false where the time of the update is already beside it */
  withTime?: boolean;
}) {
  const stale = useStale(updatedAt, intervalMs);
  if (!stale) return null;
  return (
    <span
      className="inline-flex items-center gap-1 rounded bg-amber-500/15 px-2 py-0.5 text-xs font-semibold text-amber-300"
      data-testid="stale"
      title={t.load.staleHint}
    >
      {t.load.stale}
      {withTime && ` · ${t.load.updated} ${timeOfDay(updatedAt)}`}
    </span>
  );
}

/**
 * One query, every state: the skeleton until the first data, an error with «Повторить» (``refetch``) when there
 * is no data to show, "нет данных" with a hint, else the content; with ``intervalMs`` a stale mark above it.
 */
export function QueryState<T>({
  query,
  skeleton,
  isEmpty,
  empty,
  intervalMs,
  large = false,
  children,
}: {
  query: UseQueryResult<T>;
  skeleton?: ReactNode;
  isEmpty?: (data: T) => boolean;
  empty?: { title?: string; hint?: string };
  intervalMs?: number;
  large?: boolean;
  children: (data: T) => ReactNode;
}) {
  if (query.data === undefined) {
    if (query.isError)
      return (
        <ErrorState error={query.error} onRetry={() => query.refetch()} retrying={query.isFetching} large={large} />
      );
    // a query that waits for a choice (disabled) has nothing to load
    if (query.fetchStatus === "idle") return <EmptyState title={empty?.title} hint={empty?.hint} large={large} />;
    return <>{skeleton ?? <Skeleton />}</>;
  }
  if (isEmpty?.(query.data)) return <EmptyState title={empty?.title} hint={empty?.hint} large={large} />;
  return (
    <>
      {intervalMs ? (
        <div className="empty:hidden">
          <StaleBadge updatedAt={query.dataUpdatedAt} intervalMs={intervalMs} />
        </div>
      ) : null}
      {children(query.data)}
    </>
  );
}
