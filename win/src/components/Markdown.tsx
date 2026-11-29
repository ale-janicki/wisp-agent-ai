import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import { openTarget } from "../shell/bridge";
import styles from "./Markdown.module.css";

const WEB = /^https?:\/\//i;
const DRIVE = /^[A-Za-z]:(?:[\\/]|%5C|%2F)/i;

/** Web links and local files are clickable; every other scheme (javascript:, data:, ...) is dropped. */
export function linkTarget(href: string | undefined): string | null {
  const value = href?.trim();
  if (!value) return null;
  if (WEB.test(value) || value.toLowerCase().startsWith("file:///")) return value;
  if (!DRIVE.test(value)) return null;
  // The markdown parser percent-encodes the backslashes and spaces of a Windows path.
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

export function Markdown({ text }: { text: string }) {
  return (
    <div className={styles.md}>
      <ReactMarkdown
        remarkPlugins={[remarkGfm]}
        urlTransform={(url) => linkTarget(url) ?? ""}
        components={{
          a: ({ href, children }) => {
            const target = linkTarget(href);
            return (
              <a
                href={target ?? undefined}
                title={href}
                onClick={(e) => {
                  e.preventDefault();
                  if (target) void openTarget(target).catch(() => {});
                }}
              >
                {children}
              </a>
            );
          },
        }}
      >
        {text}
      </ReactMarkdown>
    </div>
  );
}
