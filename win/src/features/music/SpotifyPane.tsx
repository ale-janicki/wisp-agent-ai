import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useContextMenu } from "../../components/ContextMenu";
import { useFeatureEvents } from "../../shell/context";
import { TabCard } from "../../shell/TabCard";
import { ChevronLeftIcon, LinkIcon, MusicIcon, PlayIcon, SpinnerIcon } from "../../shell/icons";
import { copyText, useOpenExternal } from "../home/external";
import { useRichApi } from "../home/richApi";
import { count, duration } from "./format";
import type { Playlist, Results, SpotifyTrack, Status } from "./types";
import styles from "./MusicTab.module.css";

const REDIRECT_URI = "http://127.0.0.1:43821/callback";
const DASHBOARD = "https://developer.spotify.com/dashboard";
const SEARCH_DEBOUNCE = 300;
const NOTICE_OK_MS = 4000;
const NOTICE_ERROR_MS = 8000;
/** The playlists are kept this long between visits to the tab (the Mac's 5-minute cache). */
export const PLAYLIST_CACHE_MS = 5 * 60_000;

let playlistCache: { items: Playlist[]; at: number } | null = null;
export const resetPlaylistCache = () => {
  playlistCache = null;
};

type Load<T> = { state: "idle" } | { state: "loading" } | { state: "loaded"; value: T } | { state: "failed"; message: string };
type Notice = { text: string; error: boolean };

const messageOf = (error: unknown, fallback: string) => (error instanceof Error && error.message ? error.message : fallback);

export function SpotifyPane() {
  const api = useRichApi("music");
  const [status, setStatus] = useState<Status | null>(null);
  const [playlists, setPlaylists] = useState<Load<Playlist[]>>({ state: "idle" });
  const [open, setOpen] = useState<Playlist | null>(null);
  const [tracks, setTracks] = useState<Load<SpotifyTrack[]>>({ state: "idle" });
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Load<Results>>({ state: "idle" });
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const busyRef = useRef<string | null>(null);
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const generation = useRef(0);

  const say = useCallback((next: Notice | null) => {
    clearTimeout(noticeTimer.current);
    setNotice(next);
    if (next) noticeTimer.current = setTimeout(() => setNotice(null), next.error ? NOTICE_ERROR_MS : NOTICE_OK_MS);
  }, []);
  useEffect(() => () => clearTimeout(noticeTimer.current), []);

  const loadStatus = useCallback(() => api.get<Status>("/status").then(setStatus).catch(() => {}), [api]);
  const loadPlaylists = useCallback(
    async (force = true) => {
      if (!force && playlistCache && Date.now() - playlistCache.at < PLAYLIST_CACHE_MS) {
        setPlaylists({ state: "loaded", value: playlistCache.items });
        return;
      }
      setPlaylists((p) => (p.state === "loaded" ? p : { state: "loading" }));
      try {
        const items = (await api.get<{ items: Playlist[] }>("/playlists")).items;
        playlistCache = { items, at: Date.now() };
        setPlaylists({ state: "loaded", value: items });
      } catch (error) {
        setPlaylists({ state: "failed", message: messageOf(error, "Não consegui carregar suas playlists no Spotify.") });
        void loadStatus();
      }
    },
    [api, loadStatus],
  );

  useEffect(() => void loadStatus(), [loadStatus]);
  useFeatureEvents("music", (event) => {
    if (event.type === "auth") void loadStatus();
  });
  const signedIn = status?.signed_in === true;
  const statusKnown = status !== null;
  useEffect(() => {
    if (signedIn) void loadPlaylists(false);
    else if (statusKnown) resetPlaylistCache();
  }, [signedIn, statusKnown, loadPlaylists]);

  useEffect(() => {
    const text = query.trim();
    const mine = ++generation.current;
    if (!signedIn || !text) return void setResults({ state: "idle" });
    const timer = setTimeout(() => {
      setResults((r) => (r.state === "loaded" ? r : { state: "loading" }));
      api
        .get<Results>("/search", { q: text })
        .then((value) => mine === generation.current && setResults({ state: "loaded", value }))
        .catch((error) => mine === generation.current && setResults({ state: "failed", message: messageOf(error, "Não consegui buscar no Spotify.") }));
    }, SEARCH_DEBOUNCE);
    return () => clearTimeout(timer);
  }, [api, query, signedIn]);

  const openPlaylist = (playlist: Playlist) => {
    setOpen(playlist);
    setTracks({ state: "loading" });
    api
      .get<{ items: SpotifyTrack[] }>(`/playlists/${encodeURIComponent(playlist.id)}/tracks`)
      .then((r) => setTracks({ state: "loaded", value: r.items }))
      .catch((error) => setTracks({ state: "failed", message: messageOf(error, "Não consegui abrir esta playlist.") }));
  };

  // One Spotify command at a time (the Mac's busyURI): the rows show a spinner and refuse a second click until it ends.
  const run = async (key: string, request: () => Promise<unknown>, success?: string) => {
    if (busyRef.current !== null) return;
    busyRef.current = key;
    setBusy(key);
    say(null);
    try {
      await request();
      if (success) say({ text: success, error: false });
    } catch (error) {
      say({ text: messageOf(error, "Não consegui falar com o Spotify."), error: true });
    } finally {
      busyRef.current = null;
      setBusy(null);
    }
  };
  const playContext = (uri: string) => run(uri, () => api.post("/play", { context_uri: uri }));
  const playTrack = (track: SpotifyTrack) => run(track.uri, () => api.post("/play", { uris: [track.uri] }));
  /** A track inside an open playlist plays the playlist from it, so the queue follows the playlist. */
  const playFrom = (playlist: Playlist, track: SpotifyTrack) => run(track.uri, () => api.post("/play", { context_uri: playlist.uri, start_at: track.uri }));
  const enqueue = (track: SpotifyTrack) => run(track.uri, () => api.post("/queue", { uri: track.uri }), `“${track.name}” entra a seguir na fila.`);
  const actions: Actions = { playContext, playTrack, enqueue, busy };

  const trailing =
    signedIn && !open && !query && playlists.state === "loaded" && playlists.value.length > 0
      ? playlists.value.length === 1
        ? "1 playlist"
        : `${playlists.value.length} playlists`
      : undefined;

  return (
    <TabCard title="Spotify" icon={MusicIcon} trailing={trailing}>
      {status === null ? (
        <div className={styles.skeletonRows} aria-busy />
      ) : !signedIn ? (
        <ConnectSection status={status} reload={loadStatus} />
      ) : (
        <div className={styles.library}>
          <div className={styles.searchRow}>
            <input
              className={styles.search}
              type="search"
              placeholder="Buscar no Spotify"
              aria-label="Buscar no Spotify"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
            <button
              type="button"
              className={styles.pill}
              onClick={() => void api.post("/signout").then(() => (resetPlaylistCache(), setOpen(null), setPlaylists({ state: "idle" }), setQuery(""), loadStatus()))}
            >
              Sair
            </button>
          </div>
          {notice && (
            <div className={notice.error ? styles.inlineError : styles.inlineOk} role={notice.error ? "alert" : "status"}>
              {notice.text}
            </div>
          )}
          {query.trim() ? (
            <SearchResults results={results} query={query.trim()} {...actions} openPlaylist={openPlaylist} />
          ) : open ? (
            <PlaylistDetail playlist={open} tracks={tracks} back={() => (setOpen(null), setTracks({ state: "idle" }))} {...actions} playTrack={(track) => playFrom(open, track)} />
          ) : (
            <PlaylistGrid playlists={playlists} reload={() => void loadPlaylists(true)} open={openPlaylist} play={(p) => playContext(p.uri)} busy={busy} />
          )}
          {!query.trim() && !open && <ClientIdEditor status={status} reload={loadStatus} />}
        </div>
      )}
    </TabCard>
  );
}

function ConnectSection({ status, reload }: { status: Status; reload: () => Promise<unknown> }) {
  const api = useRichApi("music");
  const [steps, setSteps] = useState(false);
  const [signing, setSigning] = useState(status.signing_in);
  useEffect(() => setSigning(status.signing_in), [status.signing_in]);

  const connect = async () => {
    if (!status.has_client_id) return setSteps((s) => !s);
    const next = await api.post<Partial<Status>>("/connect").catch(() => undefined);
    if (typeof next?.signing_in === "boolean") setSigning(next.signing_in);
    await reload();
  };
  const subtitle = signing
    ? "Termine o login no navegador; o Wisp espera até 5 minutos."
    : status.has_client_id
      ? "Suas playlists, busca e fila, tocando no seu Spotify."
      : "Antes, crie seu app no Spotify em 4 passos.";
  return (
    <div className={styles.connect}>
      <div className={styles.connectRow}>
        <button type="button" className={styles.connectButton} onClick={() => void connect()} disabled={signing}>
          <span className={styles.link} aria-hidden>
            <LinkIcon size={16} />
          </span>
          <span className={styles.connectText}>
            <span className={styles.connectTitle}>{signing ? "Conectando ao Spotify…" : "Conectar Spotify"}</span>
            <span className={styles.caption}>{subtitle}</span>
          </span>
        </button>
        {signing && (
          <button type="button" className={styles.pill} onClick={() => void api.post("/cancel").then(reload)}>
            Cancelar
          </button>
        )}
      </div>
      {status.error && (
        <div className={styles.inlineError} role="alert">
          {status.error}
        </div>
      )}
      {!status.has_client_id && steps && <SetupSteps status={status} reload={reload} />}
      {status.has_client_id && <ClientIdEditor status={status} reload={reload} />}
    </div>
  );
}

function SetupSteps({ status, reload }: { status: Status; reload: () => Promise<unknown> }) {
  const api = useRichApi("music");
  const openExternal = useOpenExternal();
  const [copied, setCopied] = useState(false);
  const [draft, setDraft] = useState(status.client_id);
  const step = (n: number, text: string, extra?: ReactNode) => (
    <div className={styles.step}>
      <span className={styles.stepNumber}>{n}</span>
      <div className={styles.stepBody}>
        <span>{text}</span>
        {extra}
      </div>
    </div>
  );
  return (
    <div className={styles.steps}>
      {step(1, "Em developer.spotify.com/dashboard, clique em Create app e dê um nome (ex.: Wisp).", (
        <button type="button" className={styles.pill} onClick={() => openExternal(DASHBOARD)}>
          Abrir painel
        </button>
      ))}
      {step(2, "Em Redirect URIs, adicione exatamente este endereço:", (
        <span className={styles.uriRow}>
          <code className={styles.uri}>{REDIRECT_URI}</code>
          <button type="button" className={styles.pill} onClick={() => void copyText(REDIRECT_URI).then(() => setCopied(true))}>
            {copied ? "Copiado" : "Copiar"}
          </button>
        </span>
      ))}
      {step(3, "Em APIs used, marque Web API e salve.")}
      {step(4, "Copie o Client ID do app e cole aqui.", (
        <span className={styles.uriRow}>
          <input className={styles.clientId} aria-label="Spotify Client ID" placeholder="cole o Client ID do seu app" value={draft} onChange={(e) => setDraft(e.target.value)} />
          <button type="button" className={styles.pill} disabled={!draft.trim()} onClick={() => void api.put("/client", { client_id: draft.trim() }).then(reload)}>
            Salvar
          </button>
        </span>
      ))}
      <p className={styles.caption}>Apps novos ficam em modo de desenvolvimento: exigem Spotify Premium do dono e liberam até 5 contas em Users Management.</p>
    </div>
  );
}

type Actions = {
  playContext: (uri: string) => void;
  playTrack: (track: SpotifyTrack) => void;
  enqueue: (track: SpotifyTrack) => void;
  /** The uri of the command in flight, if any: every play button waits for it and its own row shows a spinner. */
  busy: string | null;
};

function Busy() {
  return (
    <span className={styles.spin} role="img" aria-label="Aguardando o Spotify">
      <SpinnerIcon size={12} />
    </span>
  );
}

/** The Client ID can be corrected at any time, not only before the first login (the Mac's SpotifySettingsCard field). */
function ClientIdEditor({ status, reload }: { status: Status; reload: () => Promise<unknown> }) {
  const api = useRichApi("music");
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(status.client_id);
  const [failed, setFailed] = useState(false);
  useEffect(() => setDraft(status.client_id), [status.client_id]);
  if (!editing)
    return (
      <div className={styles.clientRow}>
        <button type="button" className={styles.linkButton} onClick={() => setEditing(true)}>
          Trocar o Client ID
        </button>
      </div>
    );
  const save = () =>
    api
      .put("/client", { client_id: draft.trim() })
      .then(() => (resetPlaylistCache(), setFailed(false), setEditing(false), reload()))
      .catch(() => setFailed(true));
  return (
    <div className={styles.clientRow}>
      <input className={styles.clientId} aria-label="Spotify Client ID" placeholder="cole o Client ID do seu app" value={draft} onChange={(e) => setDraft(e.target.value)} />
      <button type="button" className={styles.pill} disabled={!draft.trim()} onClick={() => void save()}>
        Salvar
      </button>
      <button type="button" className={styles.pill} onClick={() => (setDraft(status.client_id), setEditing(false))}>
        Cancelar
      </button>
      {failed && <span className={styles.inlineError}>Não consegui salvar o Client ID.</span>}
    </div>
  );
}

function Art({ url, round = false }: { url: string | null; round?: boolean }) {
  return <span className={`${styles.thumb} ${round ? styles.round2 : ""}`} aria-hidden>
      {url ? <img src={url} alt="" /> : <MusicIcon size={16} />}
    </span>;
}

function PlaylistGrid({ playlists, reload, open, play, busy }: { playlists: Load<Playlist[]>; reload: () => void; open: (p: Playlist) => void; play: (p: Playlist) => void; busy: string | null }) {
  if (playlists.state === "failed") {
    return (
      <div className={styles.column}>
        <div className={styles.inlineError} role="alert">
          {playlists.message}
        </div>
        <button type="button" className={styles.pill} onClick={reload}>
          Tentar de novo
        </button>
      </div>
    );
  }
  if (playlists.state !== "loaded") return <div className={styles.skeletonRows} aria-busy />;
  if (playlists.value.length === 0) return <p className={styles.message}>Você ainda não tem playlists no Spotify</p>;
  return (
    <div className={styles.scroll}>
      <div className={styles.caption}>Suas playlists</div>
      <div className={styles.grid}>
        {playlists.value.map((p) => (
          <PlaylistTile key={p.id} playlist={p} busy={busy} open={open} play={play} />
        ))}
      </div>
    </div>
  );
}

/** A playlist card: click opens it; right-click offers Tocar playlist / Abrir (the Mac's context menu). */
function PlaylistTile({ playlist: p, busy, open, play }: { playlist: Playlist; busy: string | null; open: (p: Playlist) => void; play: (p: Playlist) => void }) {
  const { onContextMenu, menu } = useContextMenu(() => [
    { label: "Tocar playlist", onSelect: () => play(p), disabled: busy !== null },
    { label: "Abrir", onSelect: () => open(p) },
  ]);
  return (
    <div className={styles.tile} onContextMenu={onContextMenu}>
      <button type="button" className={styles.tileMain} onClick={() => open(p)} title={p.name}>
        <Art url={p.image} />
        <span className={styles.tileName}>{p.name}</span>
        <span className={styles.caption}>{count(p.track_count)}</span>
      </button>
      <button type="button" className={styles.tilePlay} data-busy={busy === p.uri ? "" : undefined} disabled={busy !== null} onClick={() => play(p)} aria-label={`Tocar a playlist ${p.name}`} title="Tocar playlist">
        {busy === p.uri ? <Busy /> : <PlayIcon size={12} />}
      </button>
      {menu}
    </div>
  );
}

function TrackRow({ track, actions }: { track: SpotifyTrack; actions: Actions }) {
  const { onContextMenu, menu } = useContextMenu(() => [
    { label: "Tocar", onSelect: () => actions.playTrack(track), disabled: actions.busy !== null },
    { label: "Adicionar à fila", onSelect: () => actions.enqueue(track), disabled: actions.busy !== null },
  ]);
  return (
    <li className={styles.item} onContextMenu={onContextMenu}>
      <Art url={track.image} />
      <span className={styles.itemText} title={`${track.name} — ${track.artists}`}>
        <span className={styles.preview}>{track.name}</span>
        <span className={styles.caption}>{track.artists}</span>
      </span>
      <span className={styles.caption}>{duration(track.duration_ms)}</span>
      {actions.busy === track.uri && <Busy />}
      <button type="button" className={styles.pill} disabled={actions.busy !== null} onClick={() => actions.playTrack(track)} aria-label="Tocar">
        Tocar
      </button>
      {menu}
    </li>
  );
}

function PlaylistDetail({ playlist, tracks, back, ...actions }: { playlist: Playlist; tracks: Load<SpotifyTrack[]>; back: () => void } & Actions) {
  return (
    <div className={styles.column}>
      <div className={styles.detailHead}>
        <button type="button" className={styles.icon} onClick={back} aria-label="Voltar às playlists" title="Voltar às playlists">
          <ChevronLeftIcon size={16} />
        </button>
        <Art url={playlist.image} />
        <span className={styles.itemText}>
          <span className={styles.preview}>{playlist.name}</span>
          <span className={styles.caption}>{[count(playlist.track_count), playlist.owner].filter(Boolean).join(" · ")}</span>
        </span>
        {actions.busy === playlist.uri && <Busy />}
        <button type="button" className={`${styles.pill} ${styles.accent}`} disabled={actions.busy !== null} onClick={() => actions.playContext(playlist.uri)} aria-label="Tocar playlist">
          Tocar
        </button>
      </div>
      {tracks.state === "failed" ? (
        <p className={styles.message}>{tracks.message}</p>
      ) : tracks.state !== "loaded" ? (
        <div className={styles.skeletonRows} aria-busy />
      ) : tracks.value.length === 0 ? (
        <p className={styles.message}>Esta playlist está vazia</p>
      ) : (
        <ul className={styles.items}>
          {tracks.value.map((t) => (
            <TrackRow key={t.uri} track={t} actions={actions} />
          ))}
        </ul>
      )}
    </div>
  );
}

function SearchResults({ results, query, openPlaylist, ...actions }: { results: Load<Results>; query: string; openPlaylist: (p: Playlist) => void } & Actions) {
  if (results.state === "failed") return <p className={styles.message}>{results.message}</p>;
  if (results.state !== "loaded") return <div className={styles.skeletonRows} aria-busy />;
  const { tracks, albums, playlists, artists } = results.value;
  if (!tracks.length && !albums.length && !playlists.length && !artists.length) return <p className={styles.message}>{`Nada no Spotify para “${query}”`}</p>;
  const section = (title: string, rows: ReactNode[]) =>
    rows.length > 0 && (
      <section className={styles.section}>
        <div className={styles.caption}>{title}</div>
        <ul className={styles.items}>{rows}</ul>
      </section>
    );
  const contextRow = (key: string, image: string | null, title: string, subtitle: string, label: string, uri: string, round = false, onOpen?: () => void) => (
    <li key={key} className={styles.item}>
      <Art url={image} round={round} />
      <span className={styles.itemText} title={subtitle ? `${title} — ${subtitle}` : title}>
        {onOpen ? (
          <button type="button" className={styles.linkButton} onClick={onOpen}>
            {title}
          </button>
        ) : (
          <span className={styles.preview}>{title}</span>
        )}
        {subtitle && <span className={styles.caption}>{subtitle}</span>}
      </span>
      {actions.busy === uri && <Busy />}
      <button type="button" className={styles.pill} disabled={actions.busy !== null} onClick={() => actions.playContext(uri)} aria-label={label}>
        {label}
      </button>
    </li>
  );
  return (
    <div className={styles.scroll}>
      {section("Músicas", tracks.map((t) => <TrackRow key={t.uri} track={t} actions={actions} />))}
      {section("Álbuns", albums.map((a) => contextRow(a.id, a.image, a.name, a.artists, "Tocar álbum", a.uri)))}
      {section("Playlists", playlists.map((p) => contextRow(p.id, p.image, p.name, count(p.track_count), "Tocar playlist", p.uri, false, () => openPlaylist(p))))}
      {section("Artistas", artists.map((a) => contextRow(a.id, a.image, a.name, "", "Tocar artista", a.uri, true)))}
    </div>
  );
}
