import { useState } from "react";
import { WaveformIcon } from "../../shell/icons";
import { LiveView } from "./LiveView";
import { MeetingDetail } from "./MeetingDetail";
import { MeetingList } from "./MeetingList";
import { ModelCard } from "./ModelCard";
import { PermissionCards } from "./PermissionCards";
import { PrepCard } from "./PrepCard";
import { RecorderBar } from "./RecorderBar";
import { SettingsPanel } from "./SettingsPanel";
import { WebhookCard } from "./WebhookCard";
import { useMeetings } from "./useMeetings";
import styles from "./Meetings.module.css";

export function MeetingsTab() {
  const m = useMeetings();
  const [settingsOpen, setSettingsOpen] = useState(false);
  const { state } = m;

  if (!state) {
    return (
      <div className={styles.tab}>
        <div className={styles.empty}>{m.toast ? m.toast.text : "Carregando…"}</div>
      </div>
    );
  }

  const busy = state.phase !== "idle";
  const offers = Object.values(state.webhook_offers).filter((o) => o.id !== m.selected);
  const language = m.settings?.values.language;

  const live = (
    <LiveView
      state={state}
      lines={m.lines}
      brainSearch={m.settings?.brain_search ?? false}
      onBookmark={() => void m.bookmark()}
      onToggle={(changes) => void m.setCopilot(changes)}
      onDismissNudge={(id) => void m.dismissNudge(id)}
      onCheck={(id, done) => void m.toggleCheck(id, done)}
      onOpenHit={(path) => m.openBrainPath(path)}
    />
  );

  // A meeting picked from the list shows even while recording; "Gravando agora" brings the live view back.
  let right;
  if (settingsOpen && !busy) {
    right = <SettingsPanel m={m} onBack={() => setSettingsOpen(false)} />;
  } else if (m.selected) {
    right = <MeetingDetail m={m} />;
  } else if (busy) {
    right = live;
  } else {
    right = (
      <div className={styles.idle}>
        <WaveformIcon size={28} />
        <p className={styles.idleText}>Escolha uma reunião na lista ou grave uma nova. O que for dito aparece aqui em tempo real.</p>
        <button type="button" className={styles.primary} onClick={() => void m.start()}>
          Começar a gravar
        </button>
        {m.settings && (
          <select
            className={styles.select}
            aria-label="Idioma da reunião"
            title="Idioma falado na reunião. Depois da chamada, o Whisper revisa a transcrição nesse idioma."
            value={language}
            onChange={(e) => void m.putSettings({ language: e.target.value })}
          >
            {m.settings.languages.map((l) => (
              <option key={l.id} value={l.id}>
                {l.label}
              </option>
            ))}
          </select>
        )}
        <PrepCard
          prep={state.copilot.prep}
          events={m.todayEvents}
          busy={m.prep.busy}
          message={m.prep.message}
          onLoadEvents={() => void m.loadEvents()}
          onPrepare={m.prepare}
          onCancel={() => void m.cancelPrep()}
          onCheck={(id, done) => void m.toggleCheck(id, done)}
        />
      </div>
    );
  }

  return (
    <div className={styles.tab}>
      <nav className={styles.column} aria-label="Reuniões">
        <RecorderBar
          state={state}
          onStart={() => void m.start()}
          onStop={() => void m.stop()}
          onPause={() => void m.pause()}
          onResume={() => void m.resume()}
          onSources={(sources) => void m.setSources(sources)}
        />
        <MeetingList
          rows={m.rows}
          selected={m.selected}
          recordingId={state.meeting}
          live={busy}
          processing={state.processing}
          onSelect={(id) => {
            setSettingsOpen(false);
            m.select(id);
          }}
          onLive={() => m.select(null)}
          onSettings={() => setSettingsOpen(!settingsOpen)}
          settingsOpen={settingsOpen}
        />
      </nav>
      <section className={styles.pane}>
        <PermissionCards cards={state.cards} onOpen={(action) => void m.openPermission(action)} />
        {state.message && (
          <div className={state.message.tone === "error" ? styles.errorBox : styles.hintBox} role={state.message.tone === "error" ? "alert" : "status"}>
            <span>{state.message.text}</span>
            <button type="button" className={styles.x} onClick={() => void m.dismissMessage()} aria-label="Dispensar">
              ×
            </button>
          </div>
        )}
        {m.toast && (
          <div className={m.toast.tone === "error" ? styles.errorBox : styles.hintBox} role="alert">
            <span>{m.toast.text}</span>
            <button type="button" className={styles.x} onClick={m.dismissToast} aria-label="Dispensar">
              ×
            </button>
          </div>
        )}
        {!settingsOpen && (
          <ModelCard
            models={m.models.items.filter((item) => item.role === "live")}
            attribution={m.models.attribution}
            onDownload={(id) => void m.downloadModel(id)}
            onCancel={(id) => void m.cancelModel(id)}
          />
        )}
        {offers.map((offer) => (
          <WebhookCard key={offer.id} offer={offer} onAllow={() => void m.allowWebhook(offer.id)} onDismiss={() => void m.dismissWebhook(offer.id)} />
        ))}
        <div className={styles.content}>{right}</div>
      </section>
    </div>
  );
}
