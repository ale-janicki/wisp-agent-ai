import type { ProviderStatus, Status } from "./types";

export type ProviderKind = "google" | "icloud" | "microsoft";

export const PROVIDER_NAMES: Record<string, string> = { google: "Google", icloud: "iCloud", microsoft: "Microsoft" };
/** Where a user answers an invitation Wisp cannot answer for them, worded to follow "responda". */
export const CALENDAR_APPS: Record<string, string> = { google: "pelo Google Agenda", icloud: "pelo Calendário do iCloud", microsoft: "pelo Outlook" };
/** What to do when a service's reminders are refused. */
export const REMINDER_REMEDIES: Record<string, string> = {
  google: "Google: reconecte a conta e ligue a API Google Tasks no seu projeto.",
  icloud: "iCloud: digite a senha de app de novo.",
  microsoft: "Microsoft: dê a permissão Tasks.ReadWrite ao app do Azure e reconecte a conta.",
};

export const providerName = (kind: string | undefined): string => PROVIDER_NAMES[kind ?? "google"] ?? kind ?? "";

/** One line per connected service: reminders are only refused when no service could give them. */
export const reminderRemedies = (accounts: { provider: string }[]): string[] =>
  [...new Set(accounts.map((a) => a.provider))].map((kind) => REMINDER_REMEDIES[kind] ?? `${providerName(kind)}: reconecte a conta.`);

/** A service's own status. An older sidecar reports only the merged flags, which then belong to Google. */
export function providerStatus(status: Status, kind: ProviderKind): ProviderStatus {
  const found = status.providers?.find((p) => p.kind === kind);
  if (found) return found;
  if (kind === "google") {
    return { kind, storage: status.storage, has_client: status.has_client, connected: status.connected, email: status.email, connecting: status.connecting, error: status.error };
  }
  return { kind, storage: status.storage, has_client: false, connected: false, email: null, connecting: false, error: null };
}

/** The service whose browser login is waiting, if any. */
export const connectingProvider = (status: Status): string | undefined => status.providers?.find((p) => p.connecting)?.kind;
