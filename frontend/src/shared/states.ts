import { t } from "./i18n";

// Single palette for every screen (CLAUDE.md).
export const STATE_COLORS: Record<string, string> = {
  RUN: "#22c55e",
  IDLE: "#eab308",
  STOP: "#ef4444",
  ALARM: "#a855f7",
  SETUP: "#3b82f6",
  OFFLINE: "#6b7280",
};
export const STATE_ORDER = ["RUN", "IDLE", "STOP", "ALARM", "SETUP", "OFFLINE"];

export const stateColor = (state?: string | null) => STATE_COLORS[state ?? "OFFLINE"] ?? STATE_COLORS.OFFLINE;
export const stateLabel = (state?: string | null) => t.state[state ?? "OFFLINE"] ?? state ?? "";

export const formatTime = (iso: string | number | Date) =>
  new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
