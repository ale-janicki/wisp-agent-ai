import { useEffect, useMemo, useState } from "react";
import type { BrainApi } from "./api";
import { Backlinks } from "./Backlinks";
import { headings, noteTags, topTags } from "./outline";
import type { Outgoing } from "./types";
import styles from "./Panels.module.css";

/** The Mac's side panel shows one of these at a time; it opens on backlinks. */
export type SidePanelKind = "backlinks" | "outgoing" | "outline" | "tags";

export const SIDE_PANELS: { kind: SidePanelKind; title: string }[] = [
  { kind: "backlinks", title: "Backlinks" },
  { kind: "outgoing", title: "Links" },
  { kind: "outline", title: "Tópicos" },
  { kind: "tags", title: "Tags" },
];

type Props = {
  api: BrainApi;
  path: string;
  text: string;
  tags: Record<string, number>;
  version: string;
  panel: SidePanelKind;
  onPanel: (panel: SidePanelKind) => void;
  onLink: (name: string, heading: string, from: string, newTab: boolean) => void;
  onOpenAt: (path: string, line: number) => void;
  onLine: (line: number) => void;
  onTag: (tag: string) => void;
};

function Links({ api, path, text, version, onLink }: Pick<Props, "api" | "path" | "text" | "version" | "onLink">) {
  const [outgoing, setOutgoing] = useState<Outgoing[] | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .outgoing(path)
      .then((items) => alive && setOutgoing(items))
      .catch(() => alive && setOutgoing([]));
    return () => {
      alive = false;
    };
  }, [api, path, version, text]);
  const links = useMemo(() => {
    const seen = new Set<string>();
    return (outgoing ?? []).filter((o) => {
      const key = `${o.name}#${o.heading}`.toLowerCase();
      return !seen.has(key) && seen.add(key);
    });
  }, [outgoing]);
  return (
    <>
      {outgoing && links.length === 0 && <p className={styles.muted}>Esta nota não aponta para nenhuma.</p>}
      {links.map((o) => (
        <button
          key={`${o.name}#${o.heading}`}
          type="button"
          className={styles.linkTitle}
          title={o.target ?? "Nota que ainda não existe; clique para criar"}
          onClick={(e) => onLink(o.name, o.heading, path, e.ctrlKey || e.metaKey)}
        >
          {o.name}
          {o.heading ? `#${o.heading}` : ""}
          {o.target === null ? " (criar)" : ""}
        </button>
      ))}
    </>
  );
}

function Outline({ text, onLine }: Pick<Props, "text" | "onLine">) {
  const outline = useMemo(() => headings(text), [text]);
  const baseLevel = Math.min(...outline.map((h) => h.level), 6);
  return (
    <>
      {outline.length === 0 && <p className={styles.muted}>Esta nota não tem títulos.</p>}
      {outline.map((h) => (
        <button key={h.line} type="button" className={styles.context} style={{ paddingLeft: (h.level - baseLevel) * 12 }} onClick={() => onLine(h.line)}>
          {h.text}
        </button>
      ))}
    </>
  );
}

function Tags({ text, tags, onTag }: Pick<Props, "text" | "tags" | "onTag">) {
  const own = useMemo(() => noteTags(text), [text]);
  const popular = useMemo(() => topTags(tags), [tags]);
  return (
    <>
      {own.length === 0 && <p className={styles.muted}>Esta nota não tem tags.</p>}
      {own.length > 0 && (
        <div className={styles.chips}>
          {own.map((tag) => (
            <button key={tag} type="button" className={`${styles.chip} ${styles.chipText}`} onClick={() => onTag(tag.toLowerCase())}>
              #{tag}
            </button>
          ))}
        </div>
      )}
      {popular.length > 0 && <p className={styles.muted}>Mais usadas no brain</p>}
      <div className={styles.chips}>
        {popular.map(([tag, count]) => (
          <button key={tag} type="button" className={`${styles.chip} ${styles.chipText}`} onClick={() => onTag(tag)}>
            #{tag} {count}
          </button>
        ))}
      </div>
    </>
  );
}

/** The right-hand panel of a note: a picker for Backlinks / Links / Tópicos / Tags and the chosen list, expanded, like the Mac's. */
export function Insights(props: Props) {
  const { panel, onPanel } = props;
  return (
    <aside className={styles.side} aria-label="Painel da nota">
      <div className={styles.picks} role="group" aria-label="Painel lateral">
        {SIDE_PANELS.map((p) => (
          <button key={p.kind} type="button" className={styles.pick} aria-pressed={p.kind === panel} onClick={() => onPanel(p.kind)}>
            {p.title}
          </button>
        ))}
      </div>
      <section className={styles.sideBody} aria-label={SIDE_PANELS.find((p) => p.kind === panel)?.title}>
        {panel === "backlinks" && <Backlinks api={props.api} path={props.path} version={props.version} onOpen={props.onOpenAt} />}
        {panel === "outgoing" && <Links api={props.api} path={props.path} text={props.text} version={props.version} onLink={props.onLink} />}
        {panel === "outline" && <Outline text={props.text} onLine={props.onLine} />}
        {panel === "tags" && <Tags text={props.text} tags={props.tags} onTag={props.onTag} />}
      </section>
    </aside>
  );
}
