import { useEffect, useMemo, useState } from "react";
import { SkeletonLines } from "../../components/Skeleton";
import type { BrainApi } from "./api";
import { GraphView } from "./GraphView";
import { neighborhood } from "./graphLayout";
import type { GraphData, Hit } from "./types";
import { parentOf } from "./treeRows";
import styles from "./Home.module.css";

/** Same short age the Mac shows on a recent note: "agora", "5 min", "3 h", "3 d". */
export function noteAge(modifiedSeconds: number, nowMs = Date.now()): string {
  const seconds = Math.max(0, nowMs / 1000 - modifiedSeconds);
  if (seconds < 60) return "agora";
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)} h`;
  return `${Math.floor(seconds / 86_400)} d`;
}

export const countLabel = (n: number): string => (n === 1 ? "1 nota" : `${n} notas`);

/** The Mac's caption under the graph skeleton: the number of notes being read once it is known. */
export const scanningCaption = (count: number): string => (count > 0 ? `Lendo notas… ${count}` : "Lendo notas…");

type Props = {
  api: BrainApi;
  graph: boolean;
  query: string;
  version: string;
  onOpen: (path: string) => void;
  /** The open note, which the local graph centres on. */
  active?: string | null;
  /** A click on a link-without-note node. */
  onGhost?: (name: string) => void;
  /** How many notes the brain has, shown while the graph is being read. */
  noteCount?: number;
};

const GHOSTS_KEY = "wisp.brain.graph.ghosts";

const SEARCH_DEBOUNCE_MS = 250;

export function Home({ api, graph, query, version, onOpen, active = null, onGhost, noteCount = 0 }: Props) {
  const [data, setData] = useState<GraphData | null>(null);
  const [hits, setHits] = useState<Hit[] | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [ghosts, setGhosts] = useState(() => localStorage.getItem(GHOSTS_KEY) === "1");
  const [local, setLocal] = useState(false);
  const [latest, setLatest] = useState<string | null>(null);

  useEffect(() => {
    if (!graph) return;
    let alive = true;
    setFailed(null);
    api
      .graph(ghosts)
      .then((g) => alive && setData(g))
      .catch(() => alive && setFailed("Não consegui ler as notas."));
    return () => {
      alive = false;
    };
  }, [api, graph, version, ghosts]);

  // The local graph needs a note to centre on: the open one, or else the most recently changed.
  useEffect(() => {
    if (!local || active) return;
    let alive = true;
    api
      .recent()
      .then((items) => alive && setLatest(items[0]?.path ?? null))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [api, local, active]);

  const center = active ?? latest;
  const cut = useMemo(() => (local && data && center && data.nodes.some((n) => n.id === center) ? { data: neighborhood(data, center), center } : null), [local, data, center]);

  useEffect(() => {
    if (graph) return;
    let alive = true;
    setFailed(null);
    const text = query.trim();
    const timer = setTimeout(
      () => {
        const request = text ? api.search(text) : api.recent().then((items) => items.map((i) => ({ path: i.path, title: i.title, snippet: "", age: noteAge(i.modified) })));
        request
          .then((items) => alive && setHits(items))
          .catch(() => alive && setFailed("Não consegui buscar no brain."));
      },
      text ? SEARCH_DEBOUNCE_MS : 0,
    );
    return () => {
      alive = false;
      clearTimeout(timer);
    };
  }, [api, graph, query, version]);

  if (failed) return <p className={styles.message}>{failed}</p>;
  if (graph) {
    if (!data)
      return (
        <div className={styles.scanning}>
          <SkeletonLines count={6} />
          <span className={styles.scanningCaption}>{scanningCaption(noteCount)}</span>
        </div>
      );
    if (data.nodes.length === 0) return <p className={styles.message}>Nenhuma nota</p>;
    return (
      <GraphView
        data={cut?.data ?? data}
        query={query}
        onOpen={onOpen}
        onGhost={onGhost}
        ghosts={ghosts}
        onGhosts={() => {
          const next = !ghosts;
          localStorage.setItem(GHOSTS_KEY, next ? "1" : "0");
          setGhosts(next);
        }}
        local={cut !== null}
        localTitle={cut ? data.nodes.find((n) => n.id === cut.center)?.title : null}
        onLocal={() => setLocal(!local)}
        persist={cut === null}
      />
    );
  }
  if (!hits) return <SkeletonLines count={6} />;
  return (
    <div className={styles.list}>
      <span className={styles.caption}>{query.trim() ? countLabel(hits.length) : "Recentes"}</span>
      {hits.length === 0 && <p className={styles.message}>{query.trim() ? `Nenhuma nota com “${query.trim()}”` : "Nenhuma nota"}</p>}
      {hits.map((hit) => (
        <button key={hit.path} type="button" className={styles.hit} onClick={() => onOpen(hit.path)}>
          <span className={styles.hitHead}>
            <span className={styles.hitTitle}>{hit.title}</span>
            {hit.age && <span className={styles.hitAge}>{hit.age}</span>}
          </span>
          <span className={styles.hitPath}>{parentOf(hit.path)}</span>
          {hit.snippet && <span className={styles.snippet}>{hit.snippet}</span>}
        </button>
      ))}
    </div>
  );
}
