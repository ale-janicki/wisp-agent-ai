import { useEffect, useMemo, useRef, useState } from "react";
import type { Block, Message } from "../../api/types";
import { attachmentsOf, summarize } from "../../state/attachments";
import type { Note } from "../../state/chat";
import { Markdown } from "../../components/Markdown";
import { Skeleton } from "../../components/Skeleton";
import { AttachmentStack, type LoadImage } from "./AttachmentViews";
import { FileCards, type LoadInfo } from "./FileCards";
import { ToolsGroup } from "./ToolBlock";
import { buildRows } from "./rows";
import styles from "./Transcript.module.css";

type Props = {
  messages: Message[];
  streaming: string;
  liveTools: Block[];
  notes?: Note[];
  loadImage?: LoadImage;
  loadInfo?: LoadInfo;
  /** The history of the opened conversation is still coming. */
  loading?: boolean;
  /** "Claude pensando…", the tool step or "Respondendo pelo Telegram…" while a turn runs. */
  typing?: string | null;
  failure?: { reason: string; onRetry: () => void } | null;
};

const noImage: LoadImage = () => Promise.reject(new Error("no image loader"));
const noInfo: LoadInfo = () => Promise.reject(new Error("no file info loader"));

/** The typing line shows the seconds once the wait passes 5 s. */
export function typingLabel(text: string, elapsed: number): string {
  return elapsed >= 5 ? `${text} ${Math.floor(elapsed)} s` : text;
}

export function Transcript({
  messages,
  streaming,
  liveTools,
  notes = [],
  loadImage = noImage,
  loadInfo = noInfo,
  loading = false,
  typing = null,
  failure = null,
}: Props) {
  const rows = useMemo(() => buildRows(messages, liveTools, notes), [messages, liveTools, notes]);
  const end = useRef<HTMLDivElement>(null);
  const toolCount = rows.reduce((n, r) => n + (r.kind === "tools" ? r.entries.length : 0), 0);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, streaming, toolCount, notes.length, loading, typing, failure]);

  return (
    <div className={styles.transcript} role="log">
      {loading && <HistorySkeleton />}
      {rows.map((row) => {
        if (row.kind === "tools") return <ToolsGroup key={row.key} entries={row.entries} />;
        if (row.kind === "note") {
          return (
            <div key={row.key} className={styles.note}>
              {row.text}
            </div>
          );
        }
        if (row.kind === "text") {
          return (
            <div key={row.key} className={styles.assistant}>
              <Markdown text={row.text} />
              <FileCards text={row.text} loadImage={loadImage} loadInfo={loadInfo} />
            </div>
          );
        }
        return <UserRow key={row.key} message={row.message} loadImage={loadImage} loadInfo={loadInfo} />;
      })}
      {streaming && (
        <div className={styles.assistant}>
          <Markdown text={streaming} />
        </div>
      )}
      {typing && <TypingRow text={typing} />}
      {failure && (
        <div className={styles.failure} role="alert">
          <span className={styles.failureDot} aria-hidden />
          <span className={styles.failureReason}>{failure.reason}</span>
          <button type="button" className={styles.retry} onClick={failure.onRetry}>
            Retomar
          </button>
        </div>
      )}
      <div ref={end} />
    </div>
  );
}

function TypingRow({ text }: { text: string }) {
  const [elapsed, setElapsed] = useState(0);
  useEffect(() => {
    const started = Date.now();
    const timer = setInterval(() => setElapsed((Date.now() - started) / 1000), 1000);
    return () => clearInterval(timer);
  }, []);
  return (
    <div className={styles.typing} role="status">
      <span className={styles.dots} aria-hidden>
        <i />
        <i />
        <i />
      </span>
      <span className={styles.typingText}>{typingLabel(text, elapsed)}</span>
    </div>
  );
}

function HistorySkeleton() {
  return (
    <div className={styles.skeleton} aria-hidden>
      <div className={styles.skeletonRight}>
        <Skeleton width={180} height={34} radius={14} />
      </div>
      <Skeleton width={260} height={52} radius={14} />
      <div className={styles.skeletonRight}>
        <Skeleton width={140} height={34} radius={14} />
      </div>
    </div>
  );
}

function UserRow({ message, loadImage, loadInfo }: { message: Message; loadImage: LoadImage; loadInfo: LoadInfo }) {
  const text = message.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
  if (!text) return null;
  const attached = attachmentsOf(text);
  if (!attached) return <div className={styles.user}>{text}</div>;
  if (attached.items.length === 0) return <div className={styles.user}>{summarize(attached)}</div>;
  return (
    <div className={styles.attached}>
      <AttachmentStack attachments={attached} loadImage={loadImage} loadInfo={loadInfo} />
      {attached.caption && <div className={styles.user}>{attached.caption}</div>}
    </div>
  );
}
