import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { useFeatureEvents } from "../../shell/context";
import { onQuitFlush } from "../../shell/quitFlush";
import { keepCopy } from "./recovery";
import type { BrainApi } from "./api";
import type { NoteDoc } from "./types";

export const AUTOSAVE_MS = 800;
/** `markers`: the 3-way merge of this conflict cannot be clean, so "Mesclar" would leave conflict markers in the text. */
export type Banner = { kind: "conflict" | "deleted"; disk: string; markers?: boolean } | null;
export type Choice = "merge" | "disk" | "mine";

const MINE_MARKER = "<<<<<<< minhas edições";
const THEIRS_MARKER = ">>>>>>> no disco";
export const hasMergeMarkers = (text: string): boolean => {
  const lines = text.split("\n").map((l) => l.replace(/\r$/, ""));
  return lines.includes(MINE_MARKER) && lines.includes(THEIRS_MARKER);
};

const describe = (e: unknown) => (e instanceof ApiError ? `erro ${e.status}` : e instanceof Error ? e.message : String(e));

export function useNoteDoc(api: BrainApi, path: string, onGone: (path: string) => void) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [readOnly, setReadOnly] = useState<string | null>(null);
  const [text, setTextState] = useState("");
  const [base, setBaseState] = useState("");
  const [banner, setBannerState] = useState<Banner>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [revision, setRevision] = useState(0);
  const textRef = useRef("");
  const baseRef = useRef("");
  const bannerRef = useRef<Banner>(null);
  const readOnlyRef = useRef<string | null>(null);
  const allowMarkers = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const gone = useRef(onGone);
  gone.current = onGone;

  const setBase = (value: string) => {
    baseRef.current = value;
    setBaseState(value);
    setRevision((n) => n + 1);
  };
  const setText = (value: string) => {
    textRef.current = value;
    setTextState(value);
  };
  const setBanner = (value: Banner) => {
    bannerRef.current = value;
    setBannerState(value);
  };

  const fetchNote = useCallback(async (): Promise<NoteDoc | null> => {
    const doc = await api.note(path);
    return doc.kind === "note" ? doc : null;
  }, [api, path]);

  const save = useCallback(async () => {
    clearTimeout(timer.current);
    if (readOnlyRef.current || bannerRef.current || textRef.current === baseRef.current) return;
    if (hasMergeMarkers(textRef.current) && !allowMarkers.current) return;
    const sent = textRef.current;
    try {
      await api.save(path, sent, baseRef.current);
      setBase(sent);
      setSaveError(null);
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) return setBanner({ kind: "deleted", disk: "" });
      if (e instanceof ApiError && e.status === 409) return void (await settle());
      setSaveError(`Não consegui salvar: ${describe(e)}`);
    }
  }, [api, path]);

  const settle = useCallback(async () => {
    try {
      const disk = await fetchNote();
      if (!disk) return;
      if (disk.text === textRef.current) return setBase(disk.text);
      if (textRef.current === baseRef.current) {
        setText(disk.text);
        return setBase(disk.text);
      }
      if (disk.text === baseRef.current) return;
      const mine = textRef.current;
      const base = baseRef.current;
      const preview = await api.merge(base, mine, disk.text).catch(() => null);
      // The text moved while the merge was being computed: the next event or save settles it.
      if (textRef.current !== mine || baseRef.current !== base) return;
      setBanner({ kind: "conflict", disk: disk.text, markers: preview?.kind === "conflict" });
    } catch (e) {
      if (e instanceof ApiError && e.status === 404) {
        if (textRef.current !== baseRef.current) setBanner({ kind: "deleted", disk: "" });
        else gone.current(path);
      }
    }
  }, [api, fetchNote, path]);

  /**
   * A tab leaving while the disk moved on (git, the agent, another editor): when the 3-way merge is clean, the merged text is written
   * against the hash just read, so nothing newer on disk is overwritten; anything else is left for the recovery copy.
   */
  const mergeIntoDisk = useCallback(async (): Promise<boolean> => {
    if (hasMergeMarkers(textRef.current) && !allowMarkers.current) return false;
    try {
      const mine = textRef.current;
      const base = baseRef.current;
      const disk = await fetchNote();
      if (!disk || disk.read_only) return false;
      if (disk.text === base) return false;
      const merged = await api.merge(base, mine, disk.text);
      if (merged.kind === "unchanged") return disk.text === mine;
      if (merged.kind !== "merged") return false;
      await api.save(path, merged.text, disk.text);
      // A tab that is still alive (quit flush) now matches the disk: no spurious conflict banner on the next save.
      if (textRef.current === mine) {
        setText(merged.text);
        setBase(merged.text);
      } else {
        setBase(merged.text);
      }
      return true;
    } catch {
      return false;
    }
  }, [api, fetchNote, path]);

  /** Saves; whatever still cannot reach the disk (conflict, deleted note, error, merge markers) goes to brain-recuperado so closing never loses text. */
  const flush = useCallback(async () => {
    await save();
    if (readOnlyRef.current || textRef.current === baseRef.current) return;
    if (await mergeIntoDisk()) return;
    const kept = await keepCopy(api, path, textRef.current);
    if (kept === "lost") {
      setSaveError("Não consegui salvar nem guardar uma cópia desta nota. O texto continua nesta tela; copie-o antes de sair.");
      throw new Error(`${path}: edição não salva e sem cópia`);
    }
  }, [api, path, save, mergeIntoDisk]);

  const saveAnyway = useCallback(() => {
    allowMarkers.current = true;
    void save();
  }, [save]);

  const edit = useCallback(
    (value: string) => {
      setText(value);
      if (!hasMergeMarkers(value)) allowMarkers.current = false;
      clearTimeout(timer.current);
      if (!readOnlyRef.current && !bannerRef.current) timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
    },
    [save],
  );

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setError(null);
    setBanner(null);
    setSaveError(null);
    (async () => {
      try {
        const doc = await fetchNote();
        if (!alive || !doc) return;
        readOnlyRef.current = doc.read_only;
        setReadOnly(doc.read_only);
        setText(doc.text);
        setBase(doc.text);
      } catch (e) {
        if (alive) setError(e instanceof ApiError && e.status === 404 ? "Nota não encontrada" : `Não consegui ler ${path}: ${describe(e)}`);
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
      clearTimeout(timer.current);
      void flush().catch(() => undefined);
    };
  }, [fetchNote, path, flush]);

  useEffect(() => onQuitFlush(() => flush()), [flush]);

  useFeatureEvents("brain", (event) => {
    const paths = event.paths;
    if (event.type === "changed" && Array.isArray(paths) && paths.includes(path) && !loading) void settle();
  });

  const resolve = useCallback(
    async (choice: Choice) => {
      const current = bannerRef.current;
      if (!current) return;
      const mine = textRef.current;
      try {
        if (current.kind === "deleted") {
          await api.create(path, mine);
          setBanner(null);
          return setBase(mine);
        }
        if (choice === "merge") {
          const merged = await api.merge(baseRef.current, mine, current.disk);
          setBase(current.disk);
          if (merged.kind !== "unchanged") setText(merged.text);
          setBanner(null);
          timer.current = setTimeout(() => void save(), AUTOSAVE_MS);
        } else if (choice === "disk") {
          await api.recover(path, mine);
          setText(current.disk);
          setBase(current.disk);
          setBanner(null);
        } else {
          await api.recover(path, current.disk);
          await api.save(path, mine, undefined, true);
          setBase(mine);
          setBanner(null);
        }
      } catch (e) {
        setSaveError(`Não consegui resolver: ${describe(e)}`);
      }
    },
    [api, path, save],
  );

  const replace = useCallback((value: string) => {
    setText(value);
    setBase(value);
  }, []);

  const markers = hasMergeMarkers(text) && !allowMarkers.current;
  return { loading, error, readOnly, text, base, revision, dirty: text !== base, banner, saveError, markers, edit, save, saveAnyway, resolve, replace };
}
