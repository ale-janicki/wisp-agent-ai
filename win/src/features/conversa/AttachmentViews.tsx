import { useEffect, useState, type KeyboardEvent } from "react";
import { useContextMenu } from "../../components/ContextMenu";
import { openTarget, revealPath } from "../../shell/bridge";
import { AlertIcon, CloseIcon, FileIcon, ImageIcon } from "../../shell/icons";
import { displayName, formatBytes, isImage, type AttachmentItem, type ParsedAttachments } from "../../state/attachments";
import type { StagedFile } from "../../api/types";
import styles from "./AttachmentViews.module.css";

export type LoadImage = (path: string) => Promise<string>;

export function AttachmentStack({ attachments, loadImage }: { attachments: ParsedAttachments; loadImage: LoadImage }) {
  return (
    <div className={styles.stack}>
      {attachments.items.map((item, i) => (
        <AttachmentTile key={i} item={item} loadImage={loadImage} />
      ))}
    </div>
  );
}

function AttachmentTile({ item, loadImage }: { item: AttachmentItem; loadImage: LoadImage }) {
  if (item.kind === "failed") return <Chip title={item.label} detail="não baixou" warn />;
  if (isImage(item.name)) return <ImageTile path={item.path} name={displayName(item.name)} loadImage={loadImage} />;
  return <Chip title={displayName(item.name)} detail={formatBytes(item.bytes)} path={item.path} />;
}

const ignore = () => undefined;

/** A sent file opens on click; the right-click menu reveals it in Explorer, as the Mac does in Finder. */
function useFileActions(path: string | undefined) {
  const open = () => {
    if (path) void openTarget(path).catch(ignore);
  };
  const menu = useContextMenu(() => [
    { label: "Abrir", onSelect: open },
    { label: "Mostrar no Explorer", onSelect: () => void revealPath(path ?? "").catch(ignore) },
  ]);
  return { open, menu };
}

const onEnterOrSpace = (act: () => void) => (e: KeyboardEvent<HTMLElement>) => {
  if (e.key === "Enter" || e.key === " ") {
    e.preventDefault();
    act();
  }
};

function ImageTile({ path, name, loadImage }: { path: string; name: string; loadImage: LoadImage }) {
  const [url, setUrl] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  const { open, menu } = useFileActions(path);

  useEffect(() => {
    let live = true;
    loadImage(path).then(
      (u) => live && setUrl(u),
      () => live && setMissing(true),
    );
    return () => {
      live = false;
    };
  }, [path, loadImage]);

  if (url) {
    return (
      <>
        <img
          className={`${styles.image} ${styles.clickable}`}
          src={url}
          alt={name}
          title="Abrir"
          onClick={open}
          onContextMenu={menu.onContextMenu}
        />
        {menu.menu}
      </>
    );
  }
  return (
    <div className={styles.placeholder} role="img" aria-label={name}>
      {missing ? "foto no outro computador" : "…"}
    </div>
  );
}

function Chip({ title, detail, warn = false, path }: { title: string; detail: string; warn?: boolean; path?: string }) {
  const { open, menu } = useFileActions(path);
  const props =
    path === undefined
      ? {}
      : { role: "button", tabIndex: 0, title: "Abrir", onClick: open, onKeyDown: onEnterOrSpace(open), onContextMenu: menu.onContextMenu };
  return (
    <>
      <div className={`${styles.chip} ${path === undefined ? "" : styles.clickable}`} {...props}>
        <span className={`${styles.icon} ${warn ? styles.warn : ""}`} aria-hidden>
          {warn ? <AlertIcon size={14} /> : <FileIcon size={14} />}
        </span>
        <span className={styles.text}>
          <span className={styles.name}>{title}</span>
          <span className={styles.detail}>{detail}</span>
        </span>
      </div>
      {menu.menu}
    </>
  );
}

export function PendingAttachments({ files, onRemove }: { files: StagedFile[]; onRemove: (path: string) => void }) {
  return (
    <div className={styles.pending}>
      {files.map((f) => (
        <div className={styles.tile} key={f.path}>
          <span className={styles.tileIcon} aria-hidden>
            {f.image ? <ImageIcon size={14} /> : <FileIcon size={14} />}
          </span>
          <span className={styles.tileName}>{displayName(f.name)}</span>
          <button type="button" className={styles.remove} onClick={() => onRemove(f.path)} title="Remover" aria-label={`Remover ${displayName(f.name)}`}>
            <CloseIcon size={12} />
          </button>
        </div>
      ))}
    </div>
  );
}
