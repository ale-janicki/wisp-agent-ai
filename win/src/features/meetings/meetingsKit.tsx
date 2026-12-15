import { render } from "@testing-library/react";
import { createFeatureBus, type FeatureBus } from "../../api/featureEvents";
import { ShellContext } from "../../shell/context";
import { fakeFetch } from "../../test/fakes";
import { MeetingsTab } from "./MeetingsTab";
import type { Copilot, Detail, MeetingsState, ModelItem, Row } from "./types";

/** Builders and a mount helper for the Reuniões tab tests that need the sidecar's answers spelled out. */
export const info = { port: 4242, token: "tok" };

export const copilot = (over: Partial<Copilot> = {}): Copilot => ({
  assist: false,
  assist_status: null,
  lookup: false,
  lookup_others: false,
  nudges: false,
  items: [],
  hits: [],
  nudge: null,
  metrics: null,
  checklist: [],
  prep: [],
  ...over,
});

export const state = (over: Partial<MeetingsState> = {}): MeetingsState => ({
  phase: "idle",
  meeting: null,
  elapsed: 0,
  paused: false,
  sources: "both",
  source_labels: { both: "Microfone e áudio do computador", mic: "Só microfone", system: "Só áudio do computador" },
  warnings: [],
  cards: [],
  levels: { mic: 0, system: 0 },
  lag: false,
  saving: null,
  message: null,
  live_model_ready: true,
  copilot: copilot(),
  processing: {},
  webhook_offers: {},
  ...over,
});

export const row = (over: Partial<Row> = {}): Row => ({
  id: "m1",
  title: "Plano de lançamento",
  date_text: "01/05 13:30",
  duration_text: "2:05",
  badge: { label: "pronto", tone: "ready" },
  detail: null,
  notice: null,
  has_note: true,
  has_transcript: true,
  ...over,
});

export const detail = (over: Partial<Detail> = {}): Detail => ({
  row: row(),
  meta: {
    status: "noted",
    failure: null,
    notice: null,
    brain_error: null,
    started_at: "2026-05-01T13:30:00Z",
    duration_s: 125,
    title: "Plano de lançamento",
    metrics: null,
    language: "pt",
    note_state: "generated",
    sources: "both",
    webhook_sent_at: null,
  },
  note: "# Plano de lançamento\n\n## Resumo\n\nCombinamos a data.",
  lines: [
    { id: "eu-0", time: "0:01", speaker: "Você", text: "olá a todos", is_partial: false, is_mine: true, is_bookmark: false, is_pause: false },
  ],
  has_audio: true,
  brain: { label: "Salvar no brain", opens_note: false },
  job: null,
  webhook_offer: null,
  ...over,
});

export const models = (installed = true): { items: ModelItem[]; attribution: string } => ({
  items: [
    { id: "small", label: "Whisper small (ao vivo)", license: "MIT", size_bytes: 483546902, role: "live", wanted: true, installed, downloading: false, progress: null, error: null },
  ],
  attribution: "Modelos Whisper da OpenAI (licença MIT).",
});

export const settingsPayload = () => ({
  values: { webhookEnabled: false, webhookSigns: false, limitMinutes: 120, autoSummary: true, language: "pt", postCallEngine: "whisperLargeV3", echoCancel: "automatic", cleanupDays: 0 },
  languages: [
    { id: "pt", label: "Português (BR)" },
    { id: "en", label: "English" },
  ],
  engines: [{ id: "whisperLargeV3", label: "Whisper large-v3 (recomendado)" }],
  echo_modes: [
    { id: "automatic", label: "Automático" },
    { id: "always", label: "Sempre" },
    { id: "never", label: "Nunca" },
  ],
  limit_choices: [30, 60, 120],
  cleanup_choices: [7, 14, 30],
  recordings_path: "C:\\Wisp\\reunioes",
  webhook: { url_set: false, masked_url: null, secret_set: false, enabled: false, signs: false },
  brain_search: true,
});

type Routes = Parameters<typeof fakeFetch>[0];

export function mount(routes: Routes, bus: FeatureBus = createFeatureBus(), navigate: (id: string) => void = () => {}, fetchWrap?: (impl: typeof fetch) => typeof fetch) {
  const fake = fakeFetch({
    "GET /api/meetings/state": () => state(),
    "GET /api/meetings/meetings": () => ({ items: [] }),
    "GET /api/meetings/models": () => models(),
    "GET /api/meetings/settings": () => settingsPayload(),
    ...routes,
  });
  render(
    <ShellContext.Provider
      value={{ info, bus, fetchImpl: fetchWrap ? fetchWrap(fake.impl) : fake.impl, session: null as never, draft: "", setDraft: () => {}, focusComposer: false, navigate }}
    >
      <MeetingsTab />
    </ShellContext.Provider>,
  );
  return { ...fake, bus };
}
