import type { TaskItem } from "../tasks/filter";

export type Profile = { user: string | null; first_name: string | null; persona: string; language: string };

export type LimitRow =
  | { kind: "session" | "week"; state: "used"; percent: number; resets_at: number | null; severity: "normal" | "warning" | "critical" }
  | { kind: "session" | "week"; state: "renewed" };

export type Usage = {
  limits: { captured_at: number; rows: LimitRow[] } | null;
  tokens: { today: number; week: number } | null;
};

/** The Notificações tile's source: `configured` is whether the profile has a tasks file (null until Tarefas answers); `urgent` is null while loading. */
export type AlertsState = { configured: boolean | null; urgent: TaskItem[] | null; failed: string | null };
