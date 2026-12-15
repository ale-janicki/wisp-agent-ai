import { useCallback, useEffect, useState } from "react";
import { useShell } from "../../shell/context";
import { useOpenExternal } from "../home/external";
import type { BrainApi } from "./api";
import { CanvasView } from "./CanvasView";
import { DrawingFrame, type ExportRequest } from "./DrawingFrame";
import { useCanvasDoc } from "./useCanvasDoc";
import styles from "./NotePane.module.css";

type Props = { api: BrainApi; path: string; onOpenNote: (target: string, from: string) => void };

export function DrawingPane({ api, path, onOpenNote }: Props) {
  const { info } = useShell();
  const isCanvas = path.toLowerCase().endsWith(".canvas");
  const [editing, setEditing] = useState(false);
  const [frameReadOnly, setFrameReadOnly] = useState<string | null>(null);
  const [exportRequest, setExportRequest] = useState<ExportRequest>(null);
  const openExternal = useOpenExternal();
  const open = useCallback((target: string) => onOpenNote(target, path), [onOpenNote, path]);
  const doc = useCanvasDoc(api, isCanvas ? path : "");
  const readOnly = isCanvas ? doc.readOnly : frameReadOnly;
  const resolveNote = useCallback((name: string) => api.resolve(name, path), [api, path]);
  const loadImage = useCallback((file: string) => api.attachment(file).then((found) => `data:${found.mime};base64,${found.data}`), [api]);

  return (
    <div className={styles.pane}>
      <header className={styles.head}>
        <h3 className={styles.title} title={path}>
          {path.slice(path.lastIndexOf("/") + 1)}
        </h3>
        <span className={styles.actions}>
          {!isCanvas && (
            <>
              <button type="button" onClick={() => setExportRequest({ format: "png", key: Date.now() })} title="Salva uma imagem PNG ao lado do desenho">
                Exportar PNG
              </button>
              <button type="button" onClick={() => setExportRequest({ format: "svg", key: Date.now() })} title="Salva um arquivo SVG ao lado do desenho">
                Exportar SVG
              </button>
            </>
          )}
          <button type="button" disabled={readOnly !== null} onClick={() => setEditing(!editing)}>
            {editing ? "Ler" : "Editar"}
          </button>
        </span>
      </header>
      {readOnly && <p className={styles.warn}>Somente leitura: {readOnly}</p>}
      {isCanvas && doc.error && <p className={styles.warn}>{doc.error}</p>}
      {isCanvas && doc.external && (
        <div className={styles.banner} role="alert">
          <span>O canvas mudou fora do Wisp enquanto você editava.</span>
          <button type="button" onClick={() => void doc.reload()}>
            Recarregar do disco
          </button>
          <button type="button" onClick={() => void doc.keepMine()}>
            Manter o meu
          </button>
        </div>
      )}
      {isCanvas ? (
        doc.canvas && (
          <CanvasView data={doc.canvas} editing={editing} onChange={doc.change} onOpenNote={open} onExternal={openExternal} resolveNote={resolveNote} loadImage={loadImage} />
        )
      ) : (
        <DrawingFrame
          api={api}
          info={info}
          path={path}
          editing={editing}
          exportRequest={exportRequest}
          onOpenNote={open}
          onExternal={openExternal}
          onReadOnly={setFrameReadOnly}
        />
      )}
    </div>
  );
}

export function ImagePane({ api, path }: { api: BrainApi; path: string }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    setFailed(false);
    api
      .attachment(path)
      .then((file) => alive && setSrc(`data:${file.mime};base64,${file.data}`))
      .catch(() => alive && setFailed(true));
    return () => {
      alive = false;
    };
  }, [api, path]);
  if (failed) return <p className={styles.message}>Não encontrei {path}</p>;
  return src ? <img src={src} alt={path} style={{ maxWidth: "100%", margin: "auto" }} /> : <p className={styles.message}>…</p>;
}
