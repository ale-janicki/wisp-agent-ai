export type Attendee = { name: string; email: string | null; status: string; organizer: boolean; me: boolean };
export type Meeting = { provider: string; url: string };

export type Frequency = "daily" | "weekly" | "monthly" | "yearly";
export type RecurrenceEnd = { mode: "never" } | { mode: "count"; count: number } | { mode: "until"; until: string };
/** The event's repeat rule as the sidecar reads it: `detail` marks BYDAY and friends, which the form keeps as they are. */
export type Recurrence = { frequency: Frequency; interval: number; end: RecurrenceEnd; detail: boolean; rule_count: number };
/** Which occurrences an edit or a delete reaches (the Mac's RecurrenceScope). */
export type Scope = "thisOnly" | "thisAndFuture" | "all";

export type ApiEvent = {
  id: string;
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  time_zone: string | null;
  location: string | null;
  notes: string | null;
  html_link: string | null;
  meeting: Meeting | null;
  attendees: Attendee[];
  my_status: string | null;
  declined: boolean;
  can_respond: boolean;
  recurring: boolean;
  busy: boolean;
  cancelled: boolean;
  /** Where the event lives. Absent in older payloads, where everything is one writable calendar. */
  provider?: string;
  account?: string | null;
  calendar_id?: string;
  writable?: boolean;
  etag?: string | null;
  url?: string | null;
  /** The first alert as an offset in seconds (negative = before the start); null for none. */
  alarm?: number | null;
  recurrence?: Recurrence | null;
  recurring_event_id?: string | null;
};

export type CalendarInfo = {
  id: string;
  title: string;
  account: string;
  provider: string;
  color: string;
  writable: boolean;
  primary: boolean;
  visible: boolean;
};
export type Account = { id: string; email: string; provider: string; state: "ok" | "reconnect"; message: string | null };

export type Reminder = { id: string; title: string; due: string; list: string | null; account: string };
export type RemindersState = { access: "granted" | "denied" | "unavailable"; items: Reminder[] };

export type ViewMode = "day" | "week" | "month" | "schedule";

export type Prefs = {
  mode: ViewMode;
  hidden_calendars: string[];
  secondary_zones: string[];
  working_days: number[];
  work_start: number;
  work_end: number;
  availability_language: "pt" | "en";
  alert_lead_minutes: number;
  early_alert_minutes: number;
  meeting_alerts: boolean;
  menu_bar_next: boolean;
  show_sidebar: boolean;
  hide_titles_in_alerts: boolean;
};

/** One calendar service as the sidecar reports it. `has_client` only exists where the service needs the user's own app credentials. */
export type ProviderStatus = {
  kind: string;
  label?: string;
  storage?: boolean;
  has_client?: boolean;
  connected: boolean;
  email: string | null;
  connecting?: boolean;
  error: string | null;
};

/** The flags are merged over every provider (connected / connecting when any is); per-service state is in `providers`. */
export type Status = {
  storage: boolean;
  has_client: boolean;
  connected: boolean;
  email: string | null;
  connecting: boolean;
  error: string | null;
  accounts?: Account[];
  providers?: ProviderStatus[];
};

export type Quick = {
  title: string;
  start: string;
  end: string;
  all_day: boolean;
  location: string | null;
  calendar_name: string | null;
  has_date: boolean;
  has_time: boolean;
};

export type Choice = "accepted" | "tentative" | "declined";
