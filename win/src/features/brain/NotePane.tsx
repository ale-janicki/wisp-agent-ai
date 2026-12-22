import { useCallback, useEffect, useRef, useState } from "react";
import { ApiError } from "../../api/client";
import { SkeletonLines } from "../../components/Skeleton";
import { MoreIcon, SidebarIcon, StarFilledIcon, StarIcon } from "../../shell/icons";
import type { BrainApi } from "./api";
import { Editor } from "./Editor";
import { Insights, type SidePanelKind } from "./Insights";
import { Properties } from "./Properties";
import { Reader, type Focus } from "./Reader";
import type { TreeAction } from "./Tree";
import { useNoteDoc } from "./useNoteDoc";
import type { NoteSummary } from "./types";
import styles from "./NotePane.module.css";

type Props = {
  api: BrainApi;
  path: string;
  focus: Focus;
  editing: boolean;
  notes: NoteSummary[];
  tags: Record<string, number>;
  version: string;
  bookmarked: boolean;
  /** The side panel shown beside the note (null = closed); owned by the tab so it stays across notes, like the Mac's model. */
  sidePanel: SidePanelKind | null;
  onSidePanel: (panel: SidePanelKind | null) => void;
  onEditing: (value: boolean) => void;
  onLink: (name: string, heading: string, from: string, newTab: boolean) => void;
  onTag: (tag: string) => void;
  onOpenDrawing: (name: string, from: string) => void;
  onOpenAt: (path: string, line: number) => void;
  onGone: (path: string) => void;
  onRename: () => void;
  onDelete: () => void;
  onBookmark: () => void;
  onAsk: (text: string) => void;
  onExternal: (url: string) => void;
  onOpenFile: (name: string, from: string) => void;
  onReveal: (path: string) => void;
  onNotice: (message: string) => void;
  onCreate: (action: TreeAction) => void;
  /** Tells the tab strip whether this note has edits not on disk yet. */
  onDirty: (dirty: boolean) => void;
};

const FRONTMATTER = /^---[ \t]*\r?\n(?:[\s\S]*?\r?\n)?---[ \t]*(?:\r?\n|$)/;
export const hasFrontmatter = (text: string): boolean => FRONTMATTER.test(text);
const folderOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf("/")));

export function NotePane(props: Props) {
  const { api, path, focus, editing, notes, tags, version, bookmarked, sidePanel, onSidePanel, onEditing, onLink, onTag, onOpenDrawing, onOpenAt, onGone } = props;
  const doc = useNoteDoc(api, path, onGone);
  const [menu, setMenu] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [templates, setTemplates] = useState<{ path: string; title: string }[]>([]);
  const [insertion, setInsertion] = useState<{ key: number; text: string } | null>(null);
  const [jump, setJump] = useState<Focus>(null);

  useEffect(() => {
    setJump(null);
  }, [focus, path]);

  useEffect(() => {
    if (!menu) return;
    let alive = true;
    api
      .templates()
      .then((found) => alive && setTemplates(found.items))
      .catch(() => alive && setTemplates([]));
    return () => {
      alive = false;
    };
  }, [api, menu]);

  const insertTemplate = async (template: string) => {
    setNotice(null);
    try {
      const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
      const text = await api.template(template, title);
      onEditing(true);
      setInsertion({ key: Date.now(), text });
    } catch {
      setNotice("Não consegui inserir o modelo.");
    }
  };

  const addProperties = async () => {
    setNotice(null);
    try {
      await doc.save();
      doc.replace((await api.setProperty(path, "tags", [])).text);
    } catch {
      setNotice("Não consegui adicionar as propriedades.");
    }
  };

  const { dirty } = doc;
  const onDirty = useRef(props.onDirty);
  onDirty.current = props.onDirty;
  useEffect(() => {
    onDirty.current(dirty);
    return () => onDirty.current(false);
  }, [dirty]);

  const toggleTask = useCallback(
    async (line: number) => {
      setNotice(null);
      try {
        await doc.save();
        const expected = doc.text.split("\n")[line] ?? "";
        doc.replace((await api.toggleTask(path, line, expected)).text);
      } catch (e) {
        setNotice(e instanceof ApiError && e.status === 409 ? "A nota mudou; atualizei a tela e não marquei nada." : "Não consegui marcar a tarefa.");
      }
    },
    [api, path, doc],
  );

  // Ctrl+S saves now instead of waiting for the autosave.
  const { save } = doc;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== "s") return;
      e.preventDefault();
      void save();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save]);

  if (doc.loading) return <SkeletonLines count={6} />;
  if (doc.error) return <p className={styles.message}>{doc.error}</p>;

  const title = path.slice(path.lastIndexOf("/") + 1).replace(/\.md$/i, "");
  const readOnly = doc.readOnly !== null || doc.banner !== null;
  const reading = !editing || doc.readOnly !== null;

  return (
    <div className={styles.pane}>
      <header className={styles.head}>
        <h3 className={styles.title} title={path}>
          {title}
        </h3>
        <span className={styles.actions}>
          {doc.dirty && <span className={styles.dirty}>Salvando…</span>}
          <button type="button" onClick={() => onEditing(!editing)} disabled={doc.readOnly !== null} title="Alternar entre ler e editar (Ctrl+E)">
            {reading ? "Editar (Ctrl+E)" : "Ler (Ctrl+E)"}
          </button>
          <button
            type="button"
            className={styles.star}
            aria-label={bookmarked ? "Remover dos favoritos" : "Favoritar"}
            aria-pressed={bookmarked}
            title={bookmarked ? "Remover dos favoritos" : "Favoritar"}
            onClick={props.onBookmark}
          >
            {bookmarked ? <StarFilledIcon size={16} /> : <StarIcon size={16} />}
          </button>
          <button
            type="button"
            className={styles.star}
            aria-label="Backlinks, links, tópicos e tags"
            aria-pressed={sidePanel !== null}
            title="Backlinks, links, tópicos e tags"
            onClick={() => onSidePanel(sidePanel === null ? "backlinks" : null)}
          >
            <SidebarIcon size={16} />
          </button>
          <span className={styles.menuHost}>
            <button type="button" aria-label="Mais ações" aria-expanded={menu} onClick={() => setMenu(!menu)}>
              <MoreIcon size={16} />
            </button>
            {menu && (
              <ul className={styles.menu} role="menu" onClick={() => setMenu(false)}>
                <li>
                  <button type="button" role="menuitem" onClick={props.onRename}>
                    Renomear ou mover…
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" onClick={props.onBookmark}>
                    {bookmarked ? "Remover dos favoritos" : "Favoritar"}
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" onClick={() => props.onAsk(doc.text)}>
                    Perguntar ao Wisp sobre esta nota…
                  </button>
                </li>
                {!readOnly &&
                  templates.map((template) => (
                    <li key={template.path}>
                      <button type="button" role="menuitem" onClick={() => void insertTemplate(template.path)}>
                        Inserir modelo: {template.title}
                      </button>
                    </li>
                  ))}
                <li>
                  <button type="button" role="menuitem" onClick={() => props.onCreate({ kind: "new-note", folder: folderOf(path) })}>
                    Nova nota
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" onClick={() => props.onCreate({ kind: "new-drawing", folder: folderOf(path) })}>
                    Novo desenho
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" onClick={() => props.onCreate({ kind: "new-canvas", folder: folderOf(path) })}>
                    Novo canvas
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" onClick={() => props.onCreate({ kind: "new-folder", folder: "" })}>
                    Nova pasta
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" disabled={readOnly || hasFrontmatter(doc.text)} onClick={() => void addProperties()}>
                    Adicionar propriedades à nota
                  </button>
                </li>
                <li>
                  <button type="button" role="menuitem" onClick={props.onDelete}>
                    Mover para o Lixo
                  </button>
                </li>
              </ul>
            )}
          </span>
        </span>
      </header>
      {doc.readOnly && <p className={styles.warn}>Somente leitura: {doc.readOnly}</p>}
      {notice && <p className={styles.warn}>{notice}</p>}
      {doc.saveError && <p className={styles.warn}>{doc.saveError}</p>}
      {doc.markers && (
        <div className={styles.banner} role="alert">
          <span>Resolver conflitos: o texto tem marcadores de mesclagem e não será salvo até você removê-los.</span>
          <button type="button" onClick={doc.saveAnyway}>
            Salvar mesmo assim
          </button>
        </div>
      )}
      {doc.banner?.kind === "conflict" && (
        <div className={styles.banner} role="alert">
          <span>Esta nota mudou no disco (git, outro editor ou o agente) e você tem edições aqui.</span>
          <button type="button" onClick={() => void doc.resolve("merge")}>
            {doc.banner.markers ? "Mesclar com marcadores" : "Mesclar"}
          </button>
          <button type="button" onClick={() => void doc.resolve("disk")}>
            Usar a do disco
          </button>
          <button type="button" onClick={() => void doc.resolve("mine")}>
            Manter a minha
          </button>
          <small>O texto descartado fica guardado em brain-recuperado, ao lado da pasta do Wisp.</small>
        </div>
      )}
      {doc.banner?.kind === "deleted" && (
        <div className={styles.banner} role="alert">
          <span>Esta nota foi apagada ou movida fora do Wisp, e você tem texto que ainda não foi salvo.</span>
          <button type="button" onClick={() => void doc.resolve("mine")}>
            Recriar com meu texto
          </button>
        </div>
      )}
      <div className={styles.body}>
      <div className={styles.scroll}>
        {reading && (
          <Properties
            api={api}
            path={path}
            disabled={readOnly}
            version={`${version}:${doc.revision}`}
            beforeEdit={doc.save}
            onText={doc.replace}
          />
        )}
        {reading ? (
          <Reader
            api={api}
            path={path}
            text={doc.text}
            focus={jump ?? focus}
            onLink={onLink}
            onTag={onTag}
            onOpenDrawing={onOpenDrawing}
            onExternal={props.onExternal}
            onOpenFile={props.onOpenFile}
            onReveal={props.onReveal}
            onNotice={props.onNotice}
            onToggle={readOnly ? undefined : (line) => void toggleTask(line)}
          />
        ) : (
          <Editor text={doc.text} readOnly={readOnly} notes={notes} tags={tags} focusLine={(jump ?? focus)?.line} insertion={insertion} onChange={doc.edit} />
        )}
      </div>
      {sidePanel && (
        <Insights
          api={api}
          path={path}
          text={doc.text}
          tags={tags}
          version={version}
          panel={sidePanel}
          onPanel={onSidePanel}
          onLink={onLink}
          onOpenAt={onOpenAt}
          onLine={(line) => setJump({ line })}
          onTag={onTag}
        />
      )}
      </div>
    </div>
  );
}
