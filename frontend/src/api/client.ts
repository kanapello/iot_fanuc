// Thin typed wrapper over the REST API.

const TOKEN_KEY = "mm_token";

// Kiosks and TV dashboards are opened as <page>?token=<device token>. The token is kept in localStorage
// and taken out of the address bar at once, so it is not left in the history or shown on the screen.
const pageUrl = new URL(window.location.href);
const urlToken = pageUrl.searchParams.get("token");
if (urlToken) {
  localStorage.setItem(TOKEN_KEY, urlToken);
  pageUrl.searchParams.delete("token");
  window.history.replaceState(window.history.state, "", `${pageUrl.pathname}${pageUrl.search}${pageUrl.hash}`);
}

export const getToken = () => localStorage.getItem(TOKEN_KEY);
export const setToken = (token: string | null) =>
  token ? localStorage.setItem(TOKEN_KEY, token) : localStorage.removeItem(TOKEN_KEY);

/** The sign-in page that comes back here afterwards: the path with its query (a link from Telegram
 * such as /alarms?machine=3&at=... keeps the machine and the episode). A ?token= of a kiosk is not
 * in the address any more: it is taken out when the page loads. LoginPage accepts only a path of this site. */
export const loginUrl = () => `/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`;

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(`/api/v1${path}`, {
    method: options.method ?? "GET",
    headers: {
      ...(options.body !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(getToken() ? { Authorization: `Bearer ${getToken()}` } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  if (response.status === 401 && !path.startsWith("/auth/login")) {
    setToken(null);
    if (window.location.pathname !== "/login") window.location.assign(loginUrl());
  }
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    const message = typeof detail?.detail === "string" ? detail.detail : response.statusText;
    throw new ApiError(response.status, message);
  }
  return response.status === 204 ? (undefined as T) : ((await response.json()) as T);
}

export const query = (params: Record<string, string | number | (string | number)[] | undefined | null>) => {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === "") continue;
    for (const item of Array.isArray(value) ? value : [value]) search.append(key, String(item));
  }
  return `?${search.toString()}`;
};

export interface AreaNode {
  id: number;
  site_id: number;
  name: string;
}

export interface SiteNode {
  id: number;
  org_id: number;
  code: string;
  name: string;
  timezone: string;
  areas: AreaNode[];
}

export interface Me {
  name: string;
  kind: "user" | "device";
  superadmin: boolean;
  roles: string[];
  menu: {
    dashboard: boolean;
    analytics: boolean;
    downtime: boolean;
    references: boolean;
    structure: boolean;
    users: boolean;
    service: boolean;
    alarms: boolean;
    repairs: boolean;
    repairs_manage: boolean;
    system: boolean;
  };
  kiosk: { machine_id: number | null; area_id: number | null } | null;
  organizations: { id: number; code: string; name: string }[];
  sites: SiteNode[];
}

/** GET /system/state: the installation itself, for the service and the superadmin (ADR 0015). */
export interface SystemCollector {
  id: string;
  name: string;
  org_name: string;
  site_name: string;
  version: string | null;
  outdated: boolean;
  last_heartbeat: string | null;
  online: boolean;
  buffer_size: number | null;
  machines: number;
  last_data_at: string | null;
  lag_s: number | null;
  late: boolean;
  buffer_high: boolean;
}

export interface BackupRun {
  ok: boolean;
  finished_at: string;
  message: string;
}

export interface SystemState {
  now: string;
  collectors: SystemCollector[];
  ingest: { lag_s: number | null; last_data_at: string | null };
  worker: {
    last_tick_at: string | null;
    tick_s: number | null;
    machines: number | null;
    queue_machines: number;
    queue_oldest_at: string | null;
    queue_wait_s: number | null;
    slow: boolean;
    queue_late: boolean;
  };
  backups: { backup: BackupRun | null; restore_check: BackupRun | null; last_good_backup: BackupRun | null };
  thresholds: {
    ingest_lag_s: number;
    ingest_minutes: number;
    buffer_messages: number;
    buffer_minutes: number;
    worker_tick_s: number;
    worker_minutes: number;
    dirty_minutes: number;
    collector_min_version: string;
    backup_stale_hours: number;
  };
}

export interface ShiftLive {
  name: string;
  start: string;
  end: string;
  total_parts: number;
  good_parts: number;
  scrap_parts: number;
  plan_now: number | null;
  plan_shift: number | null;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  oee: number | null;
}

export interface Live {
  machine_id: number;
  code: string;
  name: string;
  org_id: number;
  site_id: number;
  site_name: string;
  area_id: number | null;
  area_name: string | null;
  state: string;
  since: string | null;
  downtime_since: string | null;
  reason: { id: number; name: string; color: string; category: string } | null;
  setup_active: boolean;
  program: string | null;
  mode: string | null;
  spindle_load: number | null;
  part_count: number | null;
  last_ts: string | null;
  shift: ShiftLive | null;
  last_cycle: LastCycle | null;
}

export interface LastCycle {
  end: string;
  program: string | null;
  parts: number;
  kind: "normal" | "setup" | "incomplete";
  duration_s: number; // from the previous part to this one
  machine_s: number; // RUN
  gap_s: number;
  norm_s: number | null; // the norm for this cycle (norm per part x parts)
}

export interface Machine {
  id: number;
  code: string;
  name: string;
  org_id: number;
  org_name: string;
  site_id: number;
  site_name: string;
  timezone: string;
  area_id: number | null;
  area_name: string | null;
  controller_type: string | null;
  live: Live | null;
}

export interface Reason {
  id: number;
  parent_id: number | null;
  code: string;
  name: string;
  category: string;
  color: string;
  uses?: number; // with machine_id: stops of this machine in the last 7 days with this reason
  children?: Reason[];
}

/** A reason given to a stop (GET /downtime/episodes): how long of the stop it covers. */
export interface EpisodeReason {
  id: number;
  name: string;
  group_name: string | null;
  category: string;
  color: string | null;
  seconds: number;
}

/** A stop that needs a reason: STOP with the IDLE it grew from, or ALARM (ADR 0016). */
export interface DowntimeEpisode {
  machine_id: number;
  machine_name: string;
  area_id: number | null;
  area_name: string | null;
  state: string;
  start_ts: string;
  end_ts: string | null; // null: still going on
  open: boolean;
  duration_s: number;
  status: "none" | "partial" | "full";
  unexplained_s: number;
  reason: EpisodeReason | null; // the main (longest) one
  reasons: EpisodeReason[];
  annotated_by: string | null;
  annotated_at: string | null;
  comment: string | null;
}

/** Stops of at least ``min_duration_s``: without a reason (count, hours, by state); partial ones apart. */
export interface DowntimeSummary {
  min_duration_s: number;
  unexplained: { count: number; duration_s: number; by_state: Record<string, { count: number; duration_s: number }> };
  partial: { count: number; unexplained_s: number };
  annotated: { count: number };
}

export interface DowntimeEpisodes {
  from: string;
  to: string;
  now: string;
  filters: { min_minutes: number; unexplained_only: boolean };
  period: { key: OverviewPeriod; shift_name: string | null; timezone: string; step: "hour" | "day" } | null;
  summary: DowntimeSummary;
  episodes: DowntimeEpisode[]; // newest first, at most 500
  truncated: boolean;
}

export interface OeeRow {
  machine_id: number | null;
  period_start: string;
  period_end: string;
  label: string;
  planned_time_s: number;
  run_time_s: number;
  total_parts: number;
  good_parts: number;
  scrap_parts: number;
  no_standard: boolean;
  availability: number | null;
  performance: number | null;
  quality: number | null;
  oee: number | null;
}

export interface Interval {
  machine_id: number;
  state: string;
  start_ts: string;
  end_ts: string;
  program: string | null;
}

export interface ParetoRow {
  reason_id: number | null;
  state: string | null;
  name: string | null;
  group_name: string | null;
  category: string | null;
  color: string | null;
  duration_s: number;
  count: number;
}

export interface Shift {
  name: string;
  start: string;
  end: string;
}

export interface Area {
  id: number;
  name: string;
}

/** Upload a file (multipart). */
export async function upload<T>(path: string, file: File): Promise<T> {
  const form = new FormData();
  form.append("file", file);
  const response = await fetch(`/api/v1${path}`, {
    method: "POST",
    headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
    body: form,
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => null);
    throw new ApiError(response.status, typeof detail?.detail === "string" ? detail.detail : response.statusText);
  }
  return (await response.json()) as T;
}

/** Download a protected file: the browser cannot send the token with a plain link. */
export async function download(path: string, filename: string): Promise<void> {
  const response = await fetch(`/api/v1${path}`, {
    headers: getToken() ? { Authorization: `Bearer ${getToken()}` } : {},
  });
  if (!response.ok) throw new ApiError(response.status, response.statusText);
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

export interface CatalogParameter {
  code: string;
  unit: string;
  group: "iso230_4" | "diagnostics";
  per_axis: boolean;
  directions: (string | null)[];
}

export interface Catalog {
  planes: string[];
  plane_axes: Record<string, string[]>;
  arcs: number[];
  parameters: CatalogParameter[];
}

export interface BallbarResult {
  parameter: string;
  axis: string | null;
  direction: string | null;
  value: number;
  unit: string;
}

export interface BallbarTest {
  id: number;
  machine_id: number;
  performed_at: string;
  engineer: string;
  plane: string;
  radius_mm: number;
  feed_mm_min: number;
  arc_deg: number;
  air_temp_c: number | null;
  machine_temp_c: number | null;
  template: string | null;
  notes: string | null;
  voided_at: string | null;
  void_reason: string | null;
  results_count?: number;
  files?: number | BallbarFile[];
  has_traces?: boolean;
  results?: BallbarResult[];
  traces?: { direction: string; points: number; source: string }[];
}

export interface BallbarFile {
  id: number;
  kind: string;
  filename: string;
  size_bytes: number;
  sha256: string;
  uploaded_by_name: string;
  uploaded_at: string;
}

export interface TrendGroup {
  key: string;
  template: string | null;
  plane: string;
  radius_mm: number;
  feed_mm_min: number;
  arc_deg: number;
  tests: number;
  last: string;
}

export interface TrendEvent {
  kind: "collision" | "repair";
  ts: string;
  text: string | null;
}

export interface Trend {
  unit: string;
  points: { test_id: number; performed_at: string; value: number }[];
  events: TrendEvent[];
}

export interface ArchiveRow {
  machine_id: number;
  machine_name: string;
  org_name: string;
  site_name: string;
  area_name: string | null;
  last_test_at: string | null;
  days_since: number | null;
  tests: number;
}

export interface Repair {
  id: number;
  completed_at: string;
  description: string;
  engineer: string;
  voided_at: string | null;
  void_reason: string | null;
}

export interface CollisionMark {
  id: number;
  ts: string;
  comment: string | null;
  operator: string | null;
  voided_at: string | null;
  void_reason: string | null;
}

interface MachinePlace {
  machine_id: number;
  machine_name: string;
  org_name: string;
  site_name: string;
  area_name: string | null;
}

export interface AlarmEpisode extends MachinePlace {
  code: string | null;
  message: string | null;
  category: string | null;
  start_ts: string;
  end_ts: string | null;
  active: boolean;
  duration_s: number;
  request_id: number | null;
}

export interface AlarmFrequency extends MachinePlace {
  count: number;
  per_day: number | null;
  duration_s: number;
  active: number;
  codes: { code: string | null; message: string | null; count: number; duration_s: number }[];
}

export interface TelemetrySample {
  ts: string;
  connected: boolean;
  mode: string | null;
  run: string | null;
  program: string | null;
  alarm: boolean | null;
  emergency: boolean | null;
  feed_actual: number | null;
  spindle_speed: number | null;
  spindle_load: number | null;
}

export interface AlarmContext {
  machine_id: number;
  from: string;
  to: string;
  telemetry: TelemetrySample[];
  events: { ts: string; type: string; code: string | null; message: string | null }[];
}

export type RequestStatus = "new" | "accepted" | "in_progress" | "done";

export interface RequestHistory {
  ts: string; // the moment stated for the action
  recorded_at: string; // when it was entered into the system
  backdated: boolean; // a step entered more than 30 minutes after its stated moment
  action: string;
  executor_id: number | null;
  user_name: string;
  comment: string | null;
}

export interface RepairRequest extends MachinePlace {
  id: number;
  status: RequestStatus;
  description: string;
  alarm_ts: string | null;
  alarm_code: string | null;
  alarm_message: string | null;
  failure_ts: string;
  created_by_name: string;
  created_at: string;
  executor_id: number | null;
  executor_name: string | null;
  accepted_at: string | null;
  started_at: string | null;
  completed_at: string | null;
  accepted_recorded_at: string | null;
  started_recorded_at: string | null;
  completed_recorded_at: string | null;
  backdated: string[]; // steps entered more than 30 minutes after their stated moment
  work_done: string | null;
  voided_at: string | null;
  void_reason: string | null;
  reaction_s: number | null;
  restored_at: string | null;
  restoration_s: number | null;
  history?: RequestHistory[];
}

export interface MaintenancePlan extends MachinePlace {
  id: number;
  name: string;
  interval_run_hours: number;
  counted_from: string;
  notes: string | null;
  is_active: boolean;
  last_done_at: string | null;
  run_hours: number;
  remaining_hours: number;
  used_share: number;
  status: "ok" | "soon" | "due";
  run_hours_per_day: number;
  forecast_at: string | null;
}

export interface MaintenanceRecord {
  id: number;
  performed_at: string;
  engineer: string;
  comment: string | null;
  voided_at: string | null;
  void_reason: string | null;
}

export interface CycleSummary {
  cycles: number;
  machine_median_s: number | null;
  load_median_s: number | null;
  cycle_median_s: number | null;
  interrupt_share: number | null;
}

export interface CycleStats extends CycleSummary {
  machine_id: number;
  machine_name: string;
  program: string | null;
  total: number;
  setup: number;
  incomplete: number;
  parts: number;
  threshold_s: number;
  threshold_auto: boolean;
  pauses: number;
  pause_s: number;
  norm_per_part_s: number | null;
  machine_per_part_median_s: number | null;
  vs_norm: number | null;
  machine_hist: { from: number; to: number; count: number }[];
  load_hist: { from: number; to: number; count: number }[];
  by_shift: (CycleSummary & { name: string; start: string; end: string })[];
  by_day: (CycleSummary & { day: string })[];
}

export interface TelegramStatus {
  name: string;
  configured: boolean; // the server has a bot
  bot: string | null;
  linked: boolean;
  username: string | null;
  linked_at: string | null;
}

export interface NotificationType {
  type: string;
  enabled: boolean;
}

export type OverviewPeriod = "shift" | "today" | "yesterday" | "7d" | "30d";
export type OverviewMetric = "utilization" | "oee" | "performance" | "availability";

export interface OverviewCard {
  value: number | null;
  previous: number | null; // the same elapsed part of the previous period; null = no data to compare
  change: number | null; // value - previous (fractions; shown in percentage points)
  series: (number | null)[]; // per bucket; null = no value (future, outside shifts)
  previous_series: (number | null)[];
  usual_series: (number | null)[];
}

export interface Compared {
  value: number | null;
  previous: number | null;
}

export interface OverviewMachine {
  machine_id: number;
  name: string;
  area_id: number | null;
  area_name: string | null;
  passport_code: string | null;
  utilization: Compared & { usual: number | null };
  oee: Compared;
  parts: Compared;
  downtime_s: Compared;
  alarms: Compared;
  // its stops of the period still missing a reason, as the page «Простои» counts them
  stops_without_reason: { count: number; duration_s: number; partial_count: number };
}

export interface Overview {
  period: {
    key: OverviewPeriod;
    step: "hour" | "day";
    from: string;
    to: string;
    now: string;
    previous_from: string;
    previous_to: string;
    comparable: boolean;
    shift_name: string | null;
    timezone: string;
    site_id: number;
  };
  buckets: { from: string; to: string; label: string }[];
  cards: Record<OverviewMetric, OverviewCard>;
  output: {
    total: number;
    good: number;
    scrap: number;
    previous: { total: number; good: number; scrap: number } | null;
    change: number | null;
  };
  downtime: {
    reasons: {
      reason_id: number;
      name: string;
      group_name: string | null;
      color: string | null;
      duration_s: number;
      count: number;
    }[];
    other_reasons_s: number;
    unexplained: {
      total_s: number; // the Pareto's time without a reason, by state
      by_state: Record<string, number>;
      // "N stops without a reason": the episodes of the page «Простои» with its default filters (ADR 0016)
      episodes: DowntimeSummary;
      // the rest of the time without a reason: shorter stops, pauses, setup, no connection
      other_by_state: Record<string, number>;
    };
  };
  below_usual: { machine_id: number; name: string; utilization: number; usual: number; change: number }[];
  slow_cycles: {
    machine_id: number;
    name: string;
    program: string | null;
    cycles: number;
    median_s: number;
    norm_s: number;
    diff_s: number;
    diff_pct: number;
  }[];
  machines: OverviewMachine[];
  settings: { utilization_drop_pp: number; slow_cycle_pct: number };
}
