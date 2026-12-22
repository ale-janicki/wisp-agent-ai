import { useEffect, useMemo, useState, type ReactNode } from "react";
import { createFeatureApi } from "../api/feature";
import type { Persona } from "../api/types";
import { DEFAULT_FEATURE, features } from "../features/registry";
import { Onboarding } from "../features/conversa/Onboarding";
import { useRecording } from "../PillSurface";
import { Sidebar } from "./Sidebar";
import { GearIcon } from "./icons";
import { TabSettingsPage, hasHeaderGear, hasTabSettings } from "./TabSettingsPage";
import { conversationCount, useTabSources } from "./useTabSources";
import { ShellContext, type ShellValue } from "./context";
import { useSelectedFeature } from "./useSelectedFeature";
import styles from "./PanelShell.module.css";

type Props = {
  value: Omit<ShellValue, "navigate" | "persona" | "openTabSettings">;
  windowed: boolean;
  onToggleWindow: () => void;
  status: { label: string; tone: "ok" | "busy" | "error" };
  /** The agent's status line of the last reply, shown after the status label. */
  statusLine?: string | null;
  persona?: Pick<Persona, "name" | "avatar">;
  /** False when the brain folder is missing: the Brain tab is then not offered. */
  brainAvailable?: boolean;
  /** Asks to switch tab (a notice was opened); each request has its own seq. */
  request?: { id: string; seq: number };
  onTab?: (id: string) => void;
  /** A card floating over the content, under the top edge (a notice while the panel is open). */
  floating?: ReactNode;
  /** The user acted inside the panel (so a panel opened by hover stays open). */
  onEngage?: () => void;
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  registry?: typeof features;
};

export function PanelShell({ value, windowed, onToggleWindow, status, statusLine, persona, brainAvailable = true, request, onTab, floating, onEngage, onMouseEnter, onMouseLeave, registry: all = features }: Props) {
  const [selected, select] = useSelectedFeature();
  const [railHovered, setRailHovered] = useState(false);
  const [tabSettings, setTabSettings] = useState(false);
  const sources = useTabSources(value.info, value.fetchImpl);
  const recording = useRecording(value.bus, value.info, value.fetchImpl);
  const registry = useMemo(
    () => all.filter((f) => !(f.id === "tasks" && sources.tasksConfigured === false) && !(f.id === "brain" && !brainAvailable)),
    [all, sources.tasksConfigured, brainAvailable],
  );
  const counts: Record<string, number | null> = { conversa: conversationCount(value.session.state.conversations, value.session.state.telegram), tasks: sources.tasks, agenda: sources.agenda };

  useEffect(() => {
    let live = true;
    createFeatureApi(value.info, "settings", value.fetchImpl)
      .get<{ setup_finished?: boolean }>("/state")
      .then((state) => {
        if (live && state.setup_finished === false) select("settings");
      })
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [value.info, value.fetchImpl, select]);
  // A tab the profile does not offer (no tasks file, no brain folder) falls back to Início.
  const current = registry.find((f) => f.id === selected) ?? registry.find((f) => f.id === DEFAULT_FEATURE) ?? registry[0]!;
  useEffect(() => {
    onTab?.(current.id);
    setTabSettings(false);
  }, [current.id, onTab]);
  useEffect(() => {
    if (request) select(registry.some((f) => f.id === request.id) ? request.id : DEFAULT_FEATURE);
  }, [request, registry, select]);
  const rail = current.hasListColumn === true;
  const expanded = rail && railHovered;

  const onSelect = (id: string) => {
    const next = registry.find((f) => f.id === id);
    if (!next) return;
    if (!(rail && next.hasListColumn)) setRailHovered(false);
    select(id);
  };

  const { newConversation } = value.session;
  const hasConversa = registry.some((f) => f.id === "conversa");
  useEffect(() => {
    if (!hasConversa) return;
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "n") return;
      if (e.target instanceof Element && e.target.closest("[data-terminal]") !== null) return;
      e.preventDefault();
      newConversation();
      select("conversa");
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [hasConversa, newConversation, select]);

  const Content = current.Component;
  // A profile the sidecar cannot read replaces the whole panel, like the Mac: nothing else works until it is fixed.
  const readiness = value.session.state.readiness;
  if (readiness?.state === "profileInvalid") {
    return (
      <div className={styles.panel} data-windowed={windowed} data-testid="panel">
        <main className={styles.content} aria-label="Perfil inválido">
          <Onboarding readiness={readiness} onSettings={() => {}} onRecheck={() => void value.session.recheck()} />
        </main>
      </div>
    );
  }
  return (
    <ShellContext.Provider value={{ ...value, navigate: onSelect, persona, openTabSettings: () => setTabSettings(true) }}>
      <div
        className={styles.panel}
        data-windowed={windowed}
        data-testid="panel"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
        onPointerDownCapture={onEngage}
        onFocusCapture={onEngage}
      >
        <div className={styles.slot} data-rail={rail}>
          <div
            className={styles.side}
            data-rail={rail}
            data-expanded={expanded}
            onMouseEnter={() => rail && setRailHovered(true)}
            onMouseLeave={() => setRailHovered(false)}
          >
            <Sidebar
              features={registry}
              selected={current.id}
              onSelect={onSelect}
              compact={rail && !expanded}
              windowed={windowed}
              onToggleWindow={onToggleWindow}
              status={status}
              statusLine={statusLine}
              persona={persona}
              counts={counts}
              recording={recording}
            />
          </div>
        </div>
        <main className={styles.content} aria-label={current.label}>
          {tabSettings && hasTabSettings(current.id) ? (
            <TabSettingsPage
              tabId={current.id}
              title={current.label}
              onBack={() => setTabSettings(false)}
              onAll={() => onSelect("settings")}
              onSetup={() => onSelect("settings")}
            />
          ) : (
            <>
              <Content key={current.id} />
              {hasTabSettings(current.id) && !hasHeaderGear(current.id) && (
                <button type="button" className={styles.gear} title={`Ajustes de ${current.label}`} aria-label={`Ajustes de ${current.label}`} onClick={() => setTabSettings(true)}>
                  <GearIcon size={14} />
                </button>
              )}
            </>
          )}
        </main>
        {floating && <div className={styles.floating}>{floating}</div>}
      </div>
    </ShellContext.Provider>
  );
}

