import { useCallback, useEffect, useRef, useState } from "react";
import { baseUrl, ApiError } from "../../api/client";
import type { SidecarInfo } from "../../api/types";
import { useFeatureEvents } from "../../shell/context";
import { onQuitFlush } from "../../shell/quitFlush";
import { keepCopy } from "./recovery";
import type { BrainApi } from "./api";
import styles from "./Drawing.module.css";

export const SAVE_DELAY_MS = 600;
export const READY_TIMEOUT_MS = 8000;
export const MISSING_BUILD = "O Excalidraw não está dentro do app. Rode scripts/build-excalidraw.sh e gere o app de novo.";
/** Like the Mac's close: ask the page for a last save and wait at most this long for it to answer. */
export const CLOSE_WAIT_MS = 3000;
const CLOSE_POLL_MS = 25;

/** What a mounted (non-inline) drawing offers its tab: is something still unsaved, and settle it before the frame goes away. */
type Closer = { busy: () => boolean; settle: () => Promise<string | null> };
const closers = new Map<string, Closer>();

/** True while the open drawing at `path` has edits that are not on disk yet. */
export const drawingBusy = (path: string): boolean => closers.get(path)?.busy() ?? false;

/** Waits for the drawing's pending save before it is closed; resolves to a warning to show when edits could not be saved, else null. */
export const settleDrawing = (path: string): Promise<string | null> => closers.get(path)?.settle() ?? Promise.resolve(null);

async function waitUntil(done: () => boolean, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!done() && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, CLOSE_POLL_MS));
}

type Bridge = { type: string; scene?: string; link?: string; message?: string; format?: string; data?: string };
export type ExportRequest = { format: "png" | "svg"; key: number } | null;
type Props = {
  api: BrainApi;
  info: SidecarInfo;
  path: string;
  editing: boolean;
  exportRequest?: ExportRequest;
  onOpenNote: (target: string) => void;
  onExternal?: (url: string) => void;
  onReadOnly: (reason: string | null) => void;
  /** A drawing shown inside a note: view only, and it never writes the file back. */
  inline?: boolean;
};

/** The drawing follows the app's background: dark unless the page paints a light one. */
export function appIsDark(): boolean {
  const match = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(getComputedStyle(document.body).backgroundColor);
  if (!match) return true;
  const [r, g, b] = [Number(match[1]), Number(match[2]), Number(match[3])];
  return (0.2126 * r + 0.7152 * g + 0.0722 * b) / 255 < 0.5;
}

export function DrawingFrame({ api, info, path, editing, exportRequest, onOpenNote, onExternal, onReadOnly, inline = false }: Props) {
  const frame = useRef<HTMLIFrameElement>(null);
  const origin = baseUrl(info);
  const hash = useRef("");
  const dirty = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const editingRef = useRef(editing);
  const readOnly = useRef<string | null>(null);
  const pendingScene = useRef<string | null>(null);
  const [ready, setReady] = useState(false);
  const [failure, setFailure] = useState<string | null>(null);
  const [external, setExternalState] = useState(false);
  const externalRef = useRef(false);
  const readyRef = useRef(false);
  const [note, setNote] = useState<string | null>(null);
  editingRef.current = editing;
  const setExternal = useCallback((value: boolean) => {
    externalRef.current = value;
    setExternalState(value);
  }, []);

  const send = useCallback(
    (message: Record<string, unknown>) => frame.current?.contentWindow?.postMessage({ wisp: JSON.stringify(message) }, origin),
    [origin],
  );

  const load = useCallback(async () => {
    try {
      const doc = await api.drawing(path);
      if (doc.kind !== "excalidraw") return setFailure(`O Wisp não abre ${path} como desenho.`);
      hash.current = doc.hash;
      readOnly.current = doc.read_only;
      onReadOnly(doc.read_only);
      dirty.current = false;
      send({ type: "load", scene: doc.scene, files: doc.files, viewMode: !editingRef.current || !!doc.read_only, dark: appIsDark(), language: "pt-BR" });
      setExternal(false);
    } catch (e) {
      setFailure(`Não consegui desenhar ${path}${e instanceof ApiError ? ` (erro ${e.status})` : ""}`);
    }
  }, [api, path, send, onReadOnly, setExternal]);

  const write = useCallback(
    async (scene: string, force = false, keepAfter = false) => {
      if (readOnly.current) return;
      try {
        const saved = await api.saveDrawing(path, scene, hash.current, force);
        hash.current = saved.hash;
        dirty.current = false;
        pendingScene.current = null;
        setExternal(false);
        setNote("Salvo");
      } catch (e) {
        if (e instanceof ApiError && e.status === 409) {
          pendingScene.current = scene;
          setExternal(true);
        } else setNote(`Não consegui salvar suas edições de ${path}`);
        if (keepAfter && (await keepCopy(api, path, scene)) === "lost") {
          setNote("Não consegui salvar nem guardar uma cópia do desenho.");
          throw new Error(`${path}: edição não salva e sem cópia`);
        }
      }
    },
    [api, path, setExternal],
  );

  const settle = useCallback(async (): Promise<string | null> => {
    clearTimeout(timer.current);
    if (readOnly.current) return null;
    const name = path.slice(path.lastIndexOf("/") + 1);
    if (dirty.current && readyRef.current) {
      send({ type: "requestSave" });
      await waitUntil(() => !dirty.current || externalRef.current, CLOSE_WAIT_MS);
    }
    const lost = dirty.current && !pendingScene.current && !externalRef.current;
    const scene = pendingScene.current;
    if (scene) {
      try {
        await write(scene, false, true);
      } catch {
        return `Não consegui salvar nem guardar uma cópia das últimas edições de ${name}.`;
      }
      // Still pending after the write: the disk refused it and a copy went to brain-recuperado instead.
      if (pendingScene.current === scene) {
        pendingScene.current = null;
        return externalRef.current
          ? `${name} mudou fora do Wisp. Suas edições foram guardadas em brain-recuperado.`
          : `Não consegui salvar ${name}. Suas edições foram guardadas em brain-recuperado.`;
      }
    }
    return lost ? `Não consegui salvar as últimas edições de ${name}: a página não respondeu a tempo.` : null;
  }, [path, send, write]);

  useEffect(() => {
    if (inline) return;
    const closer: Closer = { busy: () => dirty.current || pendingScene.current !== null, settle };
    closers.set(path, closer);
    return () => {
      if (closers.get(path) === closer) closers.delete(path);
    };
  }, [inline, path, settle]);

  useEffect(
    () =>
      onQuitFlush(async () => {
        clearTimeout(timer.current);
        if (pendingScene.current) await write(pendingScene.current, false, true);
      }),
    [write],
  );

  useEffect(() => {
    const onMessage = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== origin) return;
      const raw = (event.data as { wisp?: unknown } | null)?.wisp;
      if (typeof raw !== "string") return;
      let message: Bridge;
      try {
        message = JSON.parse(raw) as Bridge;
      } catch {
        return;
      }
      switch (message.type) {
        case "ready":
          readyRef.current = true;
          setReady(true);
          void load();
          break;
        case "dirty":
          dirty.current = true;
          break;
        case "changed":
          if (message.scene && editingRef.current && !inline) {
            clearTimeout(timer.current);
            const scene = message.scene;
            pendingScene.current = scene;
            timer.current = setTimeout(() => void write(scene), SAVE_DELAY_MS);
          }
          break;
        case "save":
          if (message.scene && !inline) {
            clearTimeout(timer.current);
            void write(message.scene);
          }
          break;
        case "openLink": {
          const link = message.link ?? "";
          const wiki = /^\[\[([^\]]+)\]\]$/.exec(link.trim());
          if (wiki) onOpenNote((wiki[1] ?? "").split("|")[0] ?? "");
          else if (/^https?:/i.test(link)) (onExternal ?? ((url: string) => window.open(url, "_blank", "noopener")))(link);
          break;
        }
        case "exported":
          if (message.data && (message.format === "png" || message.format === "svg"))
            api
              .exportDrawing(path, message.format, message.data)
              .then((saved) => setNote(`Exportado: ${saved.path}`))
              .catch(() => setNote("Não consegui exportar o desenho."));
          break;
        case "failure":
          setFailure(message.message ?? "erro desconhecido");
          break;
        default:
          break;
      }
    };
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [origin, api, path, load, write, onOpenNote, onExternal, inline]);

  useEffect(() => {
    if (!ready) return;
    send({ type: "setViewMode", viewMode: !editing || !!readOnly.current });
    if (!editing && !inline) send({ type: "requestSave" });
  }, [editing, ready, send, inline]);

  useEffect(() => {
    if (ready && exportRequest) send({ type: "export", format: exportRequest.format });
  }, [exportRequest, ready, send]);

  useEffect(() => {
    if (ready) return;
    const wait = setTimeout(() => setFailure((f) => f ?? MISSING_BUILD), READY_TIMEOUT_MS);
    return () => clearTimeout(wait);
  }, [ready]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      const scene = pendingScene.current;
      // Closing never loses the drawing: a save that is refused (changed on disk, error) leaves a copy in brain-recuperado.
      if (scene && !readOnly.current) void api.saveDrawing(path, scene, hash.current).catch(() => keepCopy(api, path, scene));
    },
    [api, path],
  );

  useFeatureEvents("brain", (event) => {
    const paths = event.paths;
    if (event.type !== "changed" || !Array.isArray(paths) || !paths.includes(path) || !ready) return;
    api
      .drawing(path)
      .then((doc) => {
        if (doc.hash === hash.current) return;
        if (dirty.current || pendingScene.current) setExternal(true);
        else void load();
      })
      .catch(() => undefined);
  });

  return (
    <div className={styles.frameWrap}>
      {failure && <p className={styles.error}>{failure}</p>}
      {external && (
        <div className={styles.banner} role="alert">
          <span>O arquivo mudou fora do Wisp enquanto você editava.</span>
          <button type="button" onClick={() => void load()}>
            Recarregar do disco
          </button>
          <button type="button" onClick={() => pendingScene.current && void write(pendingScene.current, true)}>
            Manter o meu
          </button>
        </div>
      )}
      {note && <span className={styles.note}>{note}</span>}
      <iframe
        ref={frame}
        title={`Desenho ${path}`}
        className={styles.frame}
        src={`${origin}/api/brain/excalidraw/t/${encodeURIComponent(info.token)}/index.html`}
        sandbox="allow-scripts allow-same-origin"
      />
    </div>
  );
}
