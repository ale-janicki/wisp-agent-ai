import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useFeatureEvents } from "../../shell/context";
import { onQuitFlush } from "../../shell/quitFlush";
import { keepCopy } from "./recovery";
import type { BrainApi } from "./api";
import type { CanvasData } from "./types";

export const CANVAS_SAVE_MS = 600;

/** A canvas file: loaded once, saved 600 ms after the last edit with the disk hash as the guard, reloaded when it changes outside and nothing is pending. */
export function useCanvasDoc(api: BrainApi, path: string) {
  const [canvas, setCanvas] = useState<CanvasData | null>(null);
  const [readOnly, setReadOnly] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [external, setExternal] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const hash = useRef("");
  const pending = useRef<CanvasData | null>(null);
  const readOnlyRef = useRef<string | null>(null);
  const writing = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  const load = useCallback(async () => {
    if (!path) return;
    try {
      const doc = await api.drawing(path);
      if (doc.kind !== "canvas") return;
      hash.current = doc.hash;
      readOnlyRef.current = doc.read_only;
      pending.current = null;
      setCanvas(doc.canvas);
      setReadOnly(doc.read_only);
      setExternal(false);
      setError(null);
    } catch (e) {
      setError(e instanceof ApiError && e.status === 422 ? `Não consegui desenhar ${path}` : `Não consegui ler ${path}.`);
    }
  }, [api, path]);

  useEffect(() => {
    void load();
  }, [load]);

  /**
   * Writes what is pending. Writes run one after another, each reading the hash the previous one produced, so two saves never race into a
   * false "changed outside". `keepAfter` (closing, quitting) leaves the text in brain-recuperado, or the local recovered folder, when the
   * disk refuses it; it rejects when not even that worked, so the quit flush can report it.
   */
  const write = useCallback(
    (force = false, keepAfter = false): Promise<void> => {
      clearTimeout(timer.current);
      writing.current++;
      const run = chain.current.then(async () => {
        const data = pending.current;
        if (!data || readOnlyRef.current) return;
        try {
          const saved = await api.saveCanvas(path, data, hash.current, force);
          hash.current = saved.hash;
          if (pending.current === data) pending.current = null;
          setExternal(false);
          setNote("Salvo");
        } catch (e) {
          if (e instanceof ApiError && e.status === 409) setExternal(true);
          else setNote(`Não consegui salvar suas edições de ${path}`);
          if (keepAfter && (await keepCopy(api, path, JSON.stringify(data))) === "lost") {
            setNote("Não consegui salvar nem guardar uma cópia do canvas.");
            throw new Error(`${path}: edição não salva e sem cópia`);
          }
        }
      });
      chain.current = run.catch(() => undefined).finally(() => void writing.current--);
      return run;
    },
    [api, path],
  );

  const change = useCallback(
    (next: CanvasData) => {
      if (readOnlyRef.current) return;
      pending.current = next;
      setCanvas(next);
      clearTimeout(timer.current);
      timer.current = setTimeout(() => void write(), CANVAS_SAVE_MS);
    },
    [write],
  );

  useEffect(() => onQuitFlush(() => write(false, true)), [write]);
  useEffect(
    () => () => {
      void write(false, true).catch(() => undefined);
    },
    [write],
  );

  useFeatureEvents("brain", (event) => {
    const paths = event.paths;
    if (event.type !== "changed" || !Array.isArray(paths) || !paths.includes(path) || canvas === null || writing.current > 0) return;
    api
      .drawing(path)
      .then((doc) => {
        if (doc.hash === hash.current) return;
        if (pending.current) setExternal(true);
        else void load();
      })
      .catch(() => undefined);
  });

  return { canvas, readOnly, error, external, note, change, reload: load, keepMine: () => write(true) };
}
