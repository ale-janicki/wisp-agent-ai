import { useEffect, useState } from "react";
import { createFeatureApi } from "../api/feature";
import { features, featureById } from "../features/registry";
import { Sidebar } from "./Sidebar";
import { ShellContext, type ShellValue } from "./context";
import { useSelectedFeature } from "./useSelectedFeature";
import styles from "./PanelShell.module.css";

type Props = {
  value: Omit<ShellValue, "navigate">;
  windowed: boolean;
  onToggleWindow: () => void;
  status: { label: string; tone: "ok" | "busy" | "error" };
  onMouseEnter?: () => void;
  onMouseLeave?: () => void;
  registry?: typeof features;
};

export function PanelShell({ value, windowed, onToggleWindow, status, onMouseEnter, onMouseLeave, registry = features }: Props) {
  const [selected, select] = useSelectedFeature();
  const [railHovered, setRailHovered] = useState(false);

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
  const current = registry.find((f) => f.id === selected) ?? featureById(selected) ?? registry[0]!;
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
  return (
    <ShellContext.Provider value={{ ...value, navigate: onSelect }}>
      <div
        className={styles.panel}
        data-windowed={windowed}
        data-testid="panel"
        onMouseEnter={onMouseEnter}
        onMouseLeave={onMouseLeave}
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
            />
          </div>
        </div>
        <main className={styles.content} aria-label={current.label}>
          <Content key={current.id} />
        </main>
      </div>
    </ShellContext.Provider>
  );
}

