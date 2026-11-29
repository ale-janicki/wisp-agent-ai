import { useEffect, useMemo, useRef } from "react";
import type { Block, Message } from "../../api/types";
import { attachmentsOf, summarize } from "../../state/attachments";
import { Markdown } from "../../components/Markdown";
import { AttachmentStack, type LoadImage } from "./AttachmentViews";
import { ToolsGroup } from "./ToolBlock";
import { buildRows } from "./rows";
import styles from "./Transcript.module.css";

type Props = {
  messages: Message[];
  streaming: string;
  liveTools: Block[];
  notes?: string[];
  loadImage?: LoadImage;
};

const noImage: LoadImage = () => Promise.reject(new Error("no image loader"));

export function Transcript({ messages, streaming, liveTools, notes = [], loadImage = noImage }: Props) {
  const rows = useMemo(() => buildRows(messages, liveTools), [messages, liveTools]);
  const end = useRef<HTMLDivElement>(null);
  const toolCount = rows.reduce((n, r) => n + (r.kind === "tools" ? r.entries.length : 0), 0);

  useEffect(() => {
    end.current?.scrollIntoView?.({ block: "end" });
  }, [messages.length, streaming, toolCount, notes.length]);

  return (
    <div className={styles.transcript} role="log">
      {rows.map((row) => {
        if (row.kind === "tools") return <ToolsGroup key={row.key} entries={row.entries} />;
        if (row.kind === "text") {
          return (
            <div key={row.key} className={styles.assistant}>
              <Markdown text={row.text} />
            </div>
          );
        }
        return <UserRow key={row.key} message={row.message} loadImage={loadImage} />;
      })}
      {streaming && (
        <div className={styles.assistant}>
          <Markdown text={streaming} />
        </div>
      )}
      {notes.map((note, i) => (
        <div key={i} className={styles.note}>
          {note}
        </div>
      ))}
      <div ref={end} />
    </div>
  );
}

function UserRow({ message, loadImage }: { message: Message; loadImage: LoadImage }) {
  const text = message.blocks.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("\n");
  if (!text) return null;
  const attached = attachmentsOf(text);
  if (!attached) return <div className={styles.user}>{text}</div>;
  if (attached.items.length === 0) return <div className={styles.user}>{summarize(attached)}</div>;
  return (
    <div className={styles.attached}>
      <AttachmentStack attachments={attached} loadImage={loadImage} />
      {attached.caption && <div className={styles.user}>{attached.caption}</div>}
    </div>
  );
}
