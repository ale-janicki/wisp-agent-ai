import { useEffect, useMemo, useState, type ReactNode } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "../../shell/icons";
import type { BrainApi } from "./api";
import { headings, noteTags, topTags } from "./outline";
import type { Outgoing } from "./types";
import styles from "./Panels.module.css";

type Props = {
  api: BrainApi;
  path: string;
  text: string;
  tags: Record<string, number>;
  version: string;
  onLink: (name: string, heading: string, from: string, newTab: boolean) => void;
  onLine: (line: number) => void;
  onTag: (tag: string) => void;
};

function Section({ title, count, open, onToggle, children }: { title: string; count?: number; open: boolean; onToggle: () => void; children: ReactNode }) {
  return (
    <section className={styles.panel} aria-label={title}>
      <header className={styles.head}>
        <button type="button" className={styles.toggle} onClick={onToggle} aria-expanded={open}>
          {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />} {title}
          {count !== undefined ? ` (${count})` : ""}
        </button>
      </header>
      {open && <div className={styles.body}>{children}</div>}
    </section>
  );
}

/** The rest of the Mac's side panel next to Backlinks: links leaving the note (a missing target is created on click), the outline, and its tags beside the most used ones. */
export function Insights({ api, path, text, tags, version, onLink, onLine, onTag }: Props) {
  const [open, setOpen] = useState<Record<string, boolean>>({});
  const [outgoing, setOutgoing] = useState<Outgoing[] | null>(null);
  const toggle = (key: string) => setOpen((c) => ({ ...c, [key]: !c[key] }));

  useEffect(() => {
    if (!open.links) return;
    let alive = true;
    api
      .outgoing(path)
      .then((items) => alive && setOutgoing(items))
      .catch(() => alive && setOutgoing([]));
    return () => {
      alive = false;
    };
  }, [api, path, version, open.links, text]);

  const outline = useMemo(() => headings(text), [text]);
  const own = useMemo(() => noteTags(text), [text]);
  const popular = useMemo(() => topTags(tags), [tags]);
  const links = useMemo(() => {
    const seen = new Set<string>();
    return (outgoing ?? []).filter((o) => {
      const key = `${o.name}#${o.heading}`.toLowerCase();
      return !seen.has(key) && seen.add(key);
    });
  }, [outgoing]);
  const baseLevel = Math.min(...outline.map((h) => h.level), 6);

  return (
    <>
      <Section title="Links" count={outgoing ? links.length : undefined} open={!!open.links} onToggle={() => toggle("links")}>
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
      </Section>
      <Section title="Tópicos" count={outline.length} open={!!open.topics} onToggle={() => toggle("topics")}>
        {outline.length === 0 && <p className={styles.muted}>Esta nota não tem títulos.</p>}
        {outline.map((h) => (
          <button key={h.line} type="button" className={styles.context} style={{ paddingLeft: (h.level - baseLevel) * 12 }} onClick={() => onLine(h.line)}>
            {h.text}
          </button>
        ))}
      </Section>
      <Section title="Tags" count={own.length} open={!!open.tags} onToggle={() => toggle("tags")}>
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
      </Section>
    </>
  );
}
