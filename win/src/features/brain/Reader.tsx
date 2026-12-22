import { Children, createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { ChevronDownIcon, ChevronRightIcon } from "../../shell/icons";
import type { BrainApi } from "./api";
import { useShell } from "../../shell/context";
import { DrawingFrame } from "./DrawingFrame";
import { calloutIcon, headingSection, outsideLink, parseHref, prepare, refusedLinkMessage } from "./markdown";
import type { Outgoing } from "./types";
import styles from "./Reader.module.css";

export type Focus = { line?: number; heading?: string } | null;

type Props = {
  api: BrainApi;
  path: string;
  text: string;
  depth?: number;
  focus?: Focus;
  onLink: (name: string, heading: string, from: string, newTab: boolean) => void;
  onTag: (tag: string) => void;
  onOpenDrawing: (name: string, from: string) => void;
  onToggle?: (line: number) => void;
  /** Web links go through the app's opener; without one (tests) the browser handles them. */
  onExternal?: (url: string) => void;
  /** Opens an embedded attachment (pdf, zip...) in its default app. */
  onOpenFile?: (name: string, from: string) => void;
  /** A `file:` link: shows that local path in Explorer (never runs it). */
  onReveal?: (path: string) => void;
  /** A link the Mac would refuse: says why on screen. */
  onNotice?: (message: string) => void;
};

const MAX_EMBED_DEPTH = 3;

function AttachmentImage({ api, name, from, width }: { api: BrainApi; name: string; from: string; width?: number }) {
  const [src, setSrc] = useState<string | null>(null);
  const [missing, setMissing] = useState(false);
  useEffect(() => {
    let alive = true;
    api
      .attachment(name, from)
      .then((file) => alive && setSrc(`data:${file.mime};base64,${file.data}`))
      .catch(() => alive && setMissing(true));
    return () => {
      alive = false;
    };
  }, [api, name, from]);
  if (missing) return <span className={styles.missing}>Não encontrei {name}</span>;
  return src ? <img src={src} alt={name} style={width ? { width } : undefined} className={styles.image} /> : <span className={styles.missing}>…</span>;
}

/** A drawing embedded in a note (`![[x.excalidraw]]`): shown right there, view only, with a button to open it. */
function DrawingEmbed({ api, name, from, props }: { api: BrainApi; name: string; from: string; props: Props }) {
  const { info } = useShell();
  const [found, setFound] = useState<string | "missing" | null>(null);
  useEffect(() => {
    let alive = true;
    api
      .attachmentInfo(name, from)
      .then((file) => alive && setFound(file.path))
      .catch(() => alive && setFound("missing"));
    return () => {
      alive = false;
    };
  }, [api, name, from]);
  if (found === "missing") return <span className={styles.missing}>Não encontrei {name}</span>;
  const canvas = name.toLowerCase().endsWith(".canvas");
  return (
    <span className={styles.drawingEmbed}>
      {found && !canvas && (
        <span className={styles.drawingBox}>
          <DrawingFrame
            inline
            api={api}
            info={info}
            path={found}
            editing={false}
            onOpenNote={(target) => props.onLink(target.split("#")[0] ?? "", target.split("#").slice(1).join("#"), from, false)}
            onExternal={props.onExternal}
            onReadOnly={noop}
          />
        </span>
      )}
      <button type="button" className={styles.embedOpen} onClick={() => props.onOpenDrawing(name, from)}>
        Abrir {name}
      </button>
    </span>
  );
}
const noop = () => undefined;

function Embed({ api, target, from, depth, props }: { api: BrainApi; target: string; from: string; depth: number; props: Props }) {
  const [open, setOpen] = useState(true);
  const [state, setState] = useState<{ path: string; text: string } | "missing" | null>(null);
  const name = target.split("#")[0] ?? "";
  const heading = target.split("#").slice(1).join("#");
  useEffect(() => {
    if (!open || depth >= MAX_EMBED_DEPTH) return;
    let alive = true;
    (async () => {
      try {
        const path = await api.resolve(name, from);
        if (!path) return alive && setState("missing");
        const doc = await api.note(path);
        if (doc.kind !== "note") return alive && setState("missing");
        const text = heading ? headingSection(doc.text, heading) : doc.text;
        if (alive) setState(text ? { path, text } : "missing");
      } catch {
        if (alive) setState("missing");
      }
    })();
    return () => {
      alive = false;
    };
  }, [api, name, heading, from, open, depth]);
  if (depth >= MAX_EMBED_DEPTH) return <span className={styles.missing}>Limite de notas dentro de notas.</span>;
  return (
    <span className={styles.embed}>
      <button type="button" className={styles.embedHead} onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />} {target}
      </button>
      {state && state !== "missing" && (
        <button type="button" className={styles.embedOpen} onClick={() => props.onLink(name, heading, from, false)}>
          Abrir a nota
        </button>
      )}
      {open && state === "missing" && <span className={styles.missing}>Não encontrei {name}</span>}
      {open && state && state !== "missing" && (
        <Reader {...props} path={state.path} text={state.text} depth={depth + 1} onToggle={undefined} focus={null} />
      )}
    </span>
  );
}

type Positioned = { position?: { start: { line: number } } };
type HastNode = { type?: string; tagName?: string; properties?: { href?: unknown }; children?: HastNode[] };

/** The `[!kind]` marker `prepare` leaves as the first link of the quote's first paragraph. */
function calloutOf(node: HastNode | undefined): { kind: string; fold: string } | null {
  const paragraph = node?.children?.find((c) => c.type === "element");
  const first = paragraph?.tagName === "p" ? paragraph.children?.[0] : undefined;
  const href = first?.tagName === "a" ? first.properties?.href : undefined;
  if (typeof href !== "string" || !href.startsWith("wisp-callout:")) return null;
  const value = decodeURIComponent(href.slice("wisp-callout:".length));
  return { kind: value.replace(/[+-]$/, ""), fold: /[+-]$/.test(value) ? value.slice(-1) : "" };
}

type HastChild = HastNode & { value?: string; position?: { start: { line: number } } };

/**
 * Splits the first paragraph of a callout at its first line break, so the title line is a block of its own and a foldable callout can hide
 * everything under it. (`prepare` keeps one markdown line per source line, so the title and the first body line arrive in one paragraph.)
 */
export function splitCalloutTitles() {
  const walk = (node: HastChild) => {
    const kids = node.children as HastChild[] | undefined;
    if (!kids) return;
    kids.forEach(walk);
    if (node.tagName !== "blockquote" || calloutOf(node) === null) return;
    const at = kids.findIndex((c) => c.type === "element");
    const paragraph = kids[at];
    const parts = paragraph?.children as HastChild[] | undefined;
    const cut = parts?.findIndex((c) => c.tagName === "br") ?? -1;
    if (!paragraph || !parts || cut < 0) return;
    let rest = parts.slice(cut + 1);
    if (rest[0]?.type === "text" && /^\s*$/.test(rest[0].value ?? "")) rest = rest.slice(1);
    paragraph.children = parts.slice(0, cut);
    if (rest.length === 0) return;
    const start = paragraph.position?.start;
    kids.splice(at + 1, 0, { type: "element", tagName: "p", properties: {}, children: rest, ...(start ? { position: { start: { line: start.line + 1 } } } : {}) });
  };
  return walk;
}

/** A callout box; with a `+` or `-` after the kind the title folds the body (`-` starts folded), as on the Mac. */
function Callout({ kind, fold, line, children }: { kind: string; fold: string; line?: number; children?: ReactNode }) {
  const [folded, setFolded] = useState(fold === "-");
  const [title, ...body] = Children.toArray(children).filter((c) => c !== "\n");
  const foldable = fold !== "";
  return (
    <blockquote className={styles.callout} data-callout={kind.toLowerCase()} data-line={line}>
      {foldable ? (
        <div className={styles.calloutHead} role="button" tabIndex={0} aria-expanded={!folded} onClick={() => setFolded(!folded)} onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && setFolded(!folded)}>
          {title}
          {folded ? <ChevronRightIcon size={12} /> : <ChevronDownIcon size={12} />}
        </div>
      ) : (
        title
      )}
      {!folded && body}
    </blockquote>
  );
}

const LineContext = createContext<number | undefined>(undefined);
const UnresolvedContext = createContext<ReadonlySet<string>>(new Set());

function Wikilink({ name, heading, value, from, onLink, children }: {
  name: string;
  heading: string;
  value: string;
  from: string;
  onLink: Props["onLink"];
  children?: ReactNode;
}) {
  const missing = useContext(UnresolvedContext).has(name.toLowerCase());
  return (
    <a
      href="#"
      className={missing ? styles.unresolved : styles.link}
      title={missing ? "Nota que ainda não existe; clique para criar" : value}
      onClick={(e) => {
        e.preventDefault();
        onLink(name, heading, from, e.ctrlKey || e.metaKey);
      }}
    >
      {children}
    </a>
  );
}

function TaskBox({ checked, onToggle }: { checked: boolean; onToggle?: (line: number) => void }) {
  const line = useContext(LineContext);
  return (
    <input
      type="checkbox"
      checked={checked}
      disabled={!onToggle || line === undefined}
      onChange={() => line !== undefined && onToggle?.(line - 1)}
    />
  );
}

export function Reader(props: Props) {
  const { api, path, text, depth = 0, focus } = props;
  const [outgoing, setOutgoing] = useState<Outgoing[]>([]);
  const root = useRef<HTMLDivElement>(null);
  const latest = useRef(props);
  latest.current = props;
  const prepared = useMemo(() => prepare(text), [text]);

  useEffect(() => {
    if (depth > 0) return;
    let alive = true;
    api
      .outgoing(path)
      .then((items) => alive && setOutgoing(items))
      .catch(() => alive && setOutgoing([]));
    return () => {
      alive = false;
    };
  }, [api, path, text, depth]);

  const unresolved = useMemo(() => new Set(outgoing.filter((o) => o.target === null).map((o) => o.name.toLowerCase())), [outgoing]);

  useEffect(() => {
    const host = root.current;
    if (!host || !focus) return;
    if (focus.heading) {
      const wanted = focus.heading.trim().toLowerCase();
      const found = [...host.querySelectorAll("h1,h2,h3,h4,h5,h6")].find((h) => h.textContent?.trim().toLowerCase() === wanted);
      found?.scrollIntoView?.({ block: "start" });
    } else if (focus.line !== undefined) {
      const wanted = focus.line + 1;
      const blocks = [...host.querySelectorAll<HTMLElement>("[data-line]")];
      const found = blocks.find((b) => Number(b.dataset.line) >= wanted) ?? blocks[blocks.length - 1];
      found?.scrollIntoView?.({ block: "center" });
    }
  }, [focus, prepared]);

  const components = useMemo((): Components => {
    const lined =
      (Tag: "p" | "h1" | "h2" | "h3" | "h4" | "h5" | "h6" | "blockquote") =>
      ({ node, children }: { node?: Positioned; children?: ReactNode }) => <Tag data-line={node?.position?.start.line}>{children}</Tag>;
    return {
      p: lined("p"),
      h1: lined("h1"),
      h2: lined("h2"),
      h3: lined("h3"),
      h4: lined("h4"),
      h5: lined("h5"),
      h6: lined("h6"),
      blockquote: ({ node, children }: { node?: Positioned & HastNode; children?: ReactNode }) => {
        const callout = calloutOf(node);
        return callout ? (
          <Callout kind={callout.kind} fold={callout.fold} line={node?.position?.start.line}>
            {children}
          </Callout>
        ) : (
          <blockquote data-line={node?.position?.start.line}>{children}</blockquote>
        );
      },
      li: ({ node, children }: { node?: Positioned; children?: ReactNode }) => (
        <LineContext.Provider value={node?.position?.start.line}>
          <li data-line={node?.position?.start.line}>{children}</li>
        </LineContext.Provider>
      ),
      input: ({ checked, type }) =>
        type === "checkbox" ? <TaskBox checked={!!checked} onToggle={latest.current.onToggle} /> : <input type={type} readOnly />,
      img: ({ src, alt }) => {
        const href = parseHref(typeof src === "string" ? src : undefined);
        if (href?.kind === "file") return <AttachmentImage api={api} name={href.value} from={path} width={href.width} />;
        const web = parseHref(typeof src === "string" ? src : undefined);
        if (web?.kind === "web")
          return (
            <a
              href={web.value}
              target="_blank"
              rel="noreferrer noopener"
              className={styles.link}
              onClick={(e) => {
                if (!latest.current.onExternal) return;
                e.preventDefault();
                latest.current.onExternal(web.value);
              }}
            >
              ▣ {alt || web.value}
            </a>
          );
        return <span className={styles.missing}>{alt}</span>;
      },
      a: ({ href, children }) => {
        const target = parseHref(href);
        if (!target) {
          if (!href || href.startsWith("#")) return <span>{children}</span>;
          // Never an href: a `file:` link is revealed in Explorer (not opened), any other scheme is refused with the Mac's warning.
          const verdict = outsideLink(href);
          return (
            <a
              role="link"
              tabIndex={0}
              className={styles.link}
              title={verdict.kind === "reveal" ? "Mostrar no Explorer" : undefined}
              onClick={() => (verdict.kind === "reveal" ? latest.current.onReveal?.(verdict.path) : latest.current.onNotice?.(refusedLinkMessage(verdict.scheme)))}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.click();
              }}
            >
              {children}
            </a>
          );
        }
        if (target.kind === "callout")
          return (
            <span className={styles.calloutTitle}>
              <span aria-hidden="true">{calloutIcon(target.value.replace(/[+-]$/, ""))}</span> {children}
            </span>
          );
        if (target.kind === "mark") return <mark className={styles.mark}>{children}</mark>;
        if (target.kind === "attach")
          return (
            <button type="button" className={styles.tag} title="Abrir no app padrão" onClick={() => latest.current.onOpenFile?.(target.value, path)}>
              Abrir {children}
            </button>
          );
        if (target.kind === "note") {
          const [name = "", ...rest] = target.value.split("#");
          return (
            <Wikilink name={name} heading={rest.join("#")} value={target.value} from={path} onLink={(...args) => latest.current.onLink(...args)}>
              {children}
            </Wikilink>
          );
        }
        if (target.kind === "tag")
          return (
            <button type="button" className={styles.tag} onClick={() => latest.current.onTag(target.value)}>
              {children}
            </button>
          );
        if (target.kind === "draw") return <DrawingEmbed api={api} name={target.value} from={path} props={latest.current} />;
        if (target.kind === "embed") return <Embed api={api} target={target.value} from={path} depth={depth} props={latest.current} />;
        if (target.kind === "web")
          return (
            <a
              href={target.value}
              target="_blank"
              rel="noreferrer noopener"
              className={styles.link}
              onClick={(e) => {
                if (!latest.current.onExternal) return;
                e.preventDefault();
                latest.current.onExternal(target.value);
              }}
            >
              {children}
            </a>
          );
        return <span>{children}</span>;
      },
    };
  }, [api, path, depth]);

  return (
    <div ref={root} className={styles.reader} data-depth={depth}>
      <UnresolvedContext.Provider value={unresolved}>
        <ReactMarkdown remarkPlugins={REMARK} rehypePlugins={REHYPE} urlTransform={keepUrl} components={components}>
          {prepared}
        </ReactMarkdown>
      </UnresolvedContext.Provider>
    </div>
  );
}

const REMARK = [remarkGfm];
const REHYPE = [splitCalloutTitles];
const keepUrl = (url: string) => url;
