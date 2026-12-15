import { useEffect, useState } from "react";
import type { FileInfo } from "../../api/types";
import { useContextMenu } from "../../components/ContextMenu";
import { openTarget, revealPath } from "../../shell/bridge";
import { FileIcon } from "../../shell/icons";
import { formatBytes } from "../../state/attachments";
import type { LoadImage } from "./AttachmentViews";
import styles from "./FileCards.module.css";

export type LoadInfo = (path: string, reply: boolean) => Promise<FileInfo>;

const FILE_LINK = /file:\/\/[^\s)>"'\]]+/g;
const MAX_CARDS = 10;

/** The local paths a reply links with file:///, in order and without repeats. */
export function filePaths(text: string): string[] {
  const out: string[] = [];
  for (const token of text.match(FILE_LINK) ?? []) {
    let path: string;
    try {
      path = decodeURIComponent(new URL(token).pathname);
    } catch {
      continue;
    }
    if (/^\/[A-Za-z]:/.test(path)) path = path.slice(1);
    if (!out.includes(path)) out.push(path);
    if (out.length === MAX_CARDS) break;
  }
  return out;
}

const ignore = () => undefined;

/** A card per file the reply cites, shown only for the ones that exist here and the bot would also let out. */
export function FileCards({ text, loadImage, loadInfo }: { text: string; loadImage: LoadImage; loadInfo: LoadInfo }) {
  const paths = filePaths(text);
  if (paths.length === 0) return null;
  return (
    <div className={styles.cards}>
      {paths.map((path) => (
        <FileCard key={path} path={path} loadImage={loadImage} loadInfo={loadInfo} />
      ))}
    </div>
  );
}

function FileCard({ path, loadImage, loadInfo }: { path: string; loadImage: LoadImage; loadInfo: LoadInfo }) {
  const [info, setInfo] = useState<FileInfo | null>(null);
  const [thumb, setThumb] = useState<string | null>(null);
  const open = () => void openTarget(path).catch(ignore);
  const { onContextMenu, menu } = useContextMenu(() => [
    { label: "Abrir", onSelect: open },
    { label: "Mostrar no Explorer", onSelect: () => void revealPath(path).catch(ignore) },
  ]);

  useEffect(() => {
    let live = true;
    loadInfo(path, true).then((found) => {
      if (!live) return;
      setInfo(found);
      if (found.exists && found.image) loadImage(path).then((u) => live && setThumb(u), ignore);
    }, ignore);
    return () => {
      live = false;
    };
  }, [path, loadImage, loadInfo]);

  if (!info?.exists) return null;
  return (
    <>
      <div
        className={styles.card}
        role="button"
        tabIndex={0}
        title="Abrir"
        onClick={open}
        onContextMenu={onContextMenu}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            open();
          }
        }}
      >
        {thumb ? (
          <img className={styles.thumb} src={thumb} alt="" />
        ) : (
          <span className={styles.icon}>
            <FileIcon size={20} />
          </span>
        )}
        <span className={styles.label}>
          <span className={styles.name}>{info.name}</span>
          <span className={styles.size}>{info.size === null ? "" : formatBytes(info.size)}</span>
        </span>
      </div>
      {menu}
    </>
  );
}
