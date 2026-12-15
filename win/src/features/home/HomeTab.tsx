import { useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { FeatureError, useRichApi } from "./richApi";
import { Skeleton } from "../../components/Skeleton";
import { WispAvatar } from "../../components/WispAvatar";
import { useFeatureEvents, useShell } from "../../shell/context";
import { BellIcon, ChatIcon, MusicIcon, PauseIcon, PlayIcon, SendIcon, SkipBackIcon, SkipForwardIcon, UsageIcon } from "../../shell/icons";
import { sections } from "../../state/topics";
import { Composer } from "../conversa/Composer";
import { clock } from "../music/format";
import { useNowPlaying } from "../music/useNowPlaying";
import type { TaskItem } from "../tasks/filter";
import { age, clockTime, conversationDate, dayTime, tokens } from "./format";
import { normalizeOrder, type TileId } from "./tiles";
import { useTileDrag } from "./useTileDrag";
import type { AlertsState, LimitRow, Profile, Usage } from "./types";
import styles from "./HomeTab.module.css";

const USAGE_POLL_MS = 15_000;
const ALERTS_POLL_MS = 30_000;
const RECENT = 5;

export function HomeTab() {
  const api = useRichApi("home");
  const { session, draft, setDraft, focusComposer, navigate, persona } = useShell();
  const [profile, setProfile] = useState<Profile | null>(null);
  const [order, setOrder] = useState<TileId[]>(() => normalizeOrder(null));
  const alerts = useAlerts();
  useEffect(() => {
    let alive = true;
    api
      .get<Profile>("/profile")
      .then((p) => alive && setProfile(p))
      .catch(() => {});
    api
      .get<{ order: unknown }>("/order")
      .then((r) => alive && setOrder(normalizeOrder(r.order)))
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [api]);

  const chat = session.state;
  const thinking = chat.currentId !== null && chat.status[chat.currentId] === "thinking";
  const first = profile?.first_name;
  const name = persona?.name || "Wisp";
  const blocked = chat.readiness?.blocks === true ? chat.readiness : null;

  const visible = useMemo(() => order.filter((id) => id !== "alerts" || alerts.configured !== false), [order, alerts.configured]);
  const save = useCallback(
    (next: TileId[]) => {
      setOrder(next);
      api
        .put<{ order: unknown }>("/order", { order: next })
        .then((r) => setOrder(normalizeOrder(r.order)))
        .catch(() => {});
    },
    [api],
  );
  const { grid, drag, tileProps } = useTileDrag(visible, (next) => {
    // A hidden tile (Notificações without a tasks file) keeps its place in the saved order.
    const full = [...next];
    order.forEach((id, index) => {
      if (!next.includes(id)) full.splice(index, 0, id);
    });
    save(full);
  });
  const lastAlone = visible.length % 2 === 1 ? visible[visible.length - 1] : null;

  const tile = (id: TileId): ReactNode => {
    switch (id) {
      case "music":
        return <MusicTile />;
      case "usage":
        return <UsageTile />;
      case "alerts":
        return <AlertsTile alerts={alerts} />;
      default:
        return <ConversationsTile />;
    }
  };

  return (
    <div className={styles.home}>
      <h2 className={styles.greeting}>{first ? `Olá, ${first}!` : "Olá!"}</h2>
      <p className={styles.sub}>{`Escreva para o ${name}`}</p>
      <div className={styles.composer}>
        <Composer
          value={draft}
          onChange={setDraft}
          onSend={(text) => {
            // A closed conversation takes no more messages: the text starts a new one.
            if (chat.closed) session.newConversation();
            void session.send(text);
            navigate("conversa");
          }}
          onStop={() => void session.stop()}
          thinking={thinking}
          autoFocus={focusComposer}
          placeholder={`Pergunte ao ${name}…`}
          disabled={blocked !== null}
          loadImage={session.imageUrl}
          pending={chat.pending}
          notice={chat.attachNotice}
          onAttachFiles={(files) => void session.attachFiles(files)}
          onRemove={session.detach}
        />
        {blocked && blocked.detail && (
          <div className={styles.setup} role="status">
            <span className={styles.setupText}>{blocked.detail}</span>
            {blocked.action === "settings" ? (
              <button type="button" className={styles.pill} onClick={() => navigate("settings")}>
                Abrir Ajustes &gt; Modelo
              </button>
            ) : (
              <button type="button" className={styles.pill} onClick={() => void session.recheck()}>
                Tentar de novo
              </button>
            )}
          </div>
        )}
      </div>
      <div ref={grid} className={`${styles.tiles} ${drag ? styles.dragging : ""}`}>
        {drag && <div className={styles.target} style={drag.outline} aria-hidden />}
        {visible.map((id) => {
          const props = tileProps(id);
          return (
            <div key={id} className={styles.slot} {...props} style={{ ...props.style, ...(id === lastAlone ? { gridColumn: "1 / -1" } : {}) }}>
              {tile(id)}
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Tile({ title, trailing, icon, children }: { title: string; trailing?: string | null; icon: ReactNode; children: ReactNode }) {
  return (
    <section className={styles.tile} aria-label={title}>
      <header className={styles.tileHead}>
        <span className={styles.tileIcon}>{icon}</span>
        <h3 className={styles.tileTitle}>{title}</h3>
        {trailing && <span className={styles.trailing}>{trailing}</span>}
      </header>
      {children}
    </section>
  );
}

function MusicTile() {
  const { now, artwork, artworkLoading, press } = useNowPlaying();
  const track = now?.track ?? null;
  const fraction = track && track.duration > 0 ? Math.min(1, track.position / track.duration) : 0;
  return (
    <Tile title="Música" trailing={track?.player} icon={<MusicIcon size={12} />}>
      {track ? (
        <div className={styles.music}>
          <div className={styles.musicTop}>
            <span className={styles.art}>{artwork ? <img src={artwork} alt="Capa do álbum" /> : artworkLoading ? <Skeleton width="100%" height="100%" radius={0} /> : <MusicIcon size={22} />}</span>
            <div className={styles.musicText}>
              <span className={styles.trackTitle}>{track.title}</span>
              <span className={styles.caption}>{track.artist}</span>
              <div className={styles.progress}>
                <div className={styles.progressFill} style={{ width: `${Math.max(1, fraction * 100)}%` }} />
              </div>
              <div className={styles.clocks}>
                <span>{clock(track.position)}</span>
                <span>{`-${clock(Math.max(0, track.duration - track.position))}`}</span>
              </div>
            </div>
          </div>
          <div className={styles.controls}>
            <button type="button" className={styles.round} onClick={() => press("previous")} aria-label="Anterior" title="Anterior">
              <SkipBackIcon size={13} />
            </button>
            <button type="button" className={`${styles.round} ${styles.main}`} onClick={() => press("playpause")} aria-label={track.is_playing ? "Pausar" : "Tocar"} title={track.is_playing ? "Pausar" : "Tocar"}>
              {track.is_playing ? <PauseIcon size={16} /> : <PlayIcon size={16} />}
            </button>
            <button type="button" className={styles.round} onClick={() => press("next")} aria-label="Próxima" title="Próxima">
              <SkipForwardIcon size={13} />
            </button>
          </div>
        </div>
      ) : (
        <p className={styles.message}>{now?.empty ?? ""}</p>
      )}
    </Tile>
  );
}

function UsageTile() {
  const api = useRichApi("home");
  const [usage, setUsage] = useState<Usage | null>(null);
  useEffect(() => {
    let alive = true;
    const load = () =>
      api
        .get<Usage>("/usage")
        .then((u) => alive && setUsage(u))
        .catch(() => {});
    void load();
    const timer = setInterval(() => void load(), USAGE_POLL_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [api]);

  const limits = usage?.limits ?? null;
  return (
    <Tile title="Uso do Claude" trailing={limits ? age(limits.captured_at) : null} icon={<UsageIcon size={12} />}>
      <div className={styles.usage}>
        {limits ? limits.rows.map((row) => <LimitBar key={row.kind} row={row} />) : usage && <p className={styles.caption}>Abra o Claude Code para ler o limite</p>}
        {usage?.tokens && <p className={styles.tokens}>{`Hoje ${tokens(usage.tokens.today)} tokens · 7 dias ${tokens(usage.tokens.week)} tokens`}</p>}
      </div>
    </Tile>
  );
}

function LimitBar({ row }: { row: LimitRow }) {
  const name = row.kind === "session" ? "Sessão" : "Semana";
  if (row.state === "renewed") {
    return (
      <div className={styles.limit}>
        <span className={styles.limitLabel}>{`${name} renovado`}</span>
        <div className={styles.track} role="progressbar" aria-label={name} aria-valuenow={0} aria-valuemin={0} aria-valuemax={100} />
      </div>
    );
  }
  const reset = row.resets_at === null ? null : new Date(row.resets_at * 1000);
  const detail = reset ? `· renova ${row.kind === "session" ? clockTime(reset) : dayTime(reset)}` : null;
  const percent = Math.min(100, Math.max(0, row.percent));
  return (
    <div className={styles.limit}>
      <div className={styles.limitHead}>
        <span className={styles.limitLabel}>{`${name} ${row.percent}%`}</span>
        {detail && <span className={styles.caption}>{detail}</span>}
      </div>
      <div className={styles.track} role="progressbar" aria-label={name} aria-valuenow={percent} aria-valuemin={0} aria-valuemax={100}>
        <div className={`${styles.fill} ${styles[row.severity]}`} style={{ width: `${percent}%` }} />
      </div>
    </div>
  );
}

/** The urgent lines of Tarefas (the Mac's TasksModel.urgent): the tile shows a skeleton until Tarefas answers and goes away when the profile has no tasks file. */
function useAlerts(): AlertsState {
  const api = useRichApi("tasks");
  const [state, setState] = useState<AlertsState>({ configured: null, urgent: null, failed: null });
  const load = useCallback(async () => {
    try {
      const list = await api.get<{ configured: boolean; groups: { items: TaskItem[] }[] }>("/list");
      setState({ configured: list.configured === true, urgent: list.groups.flatMap((g) => g.items).filter((i) => i.urgent), failed: null });
    } catch (error) {
      // An unreadable file still means the profile has tasks; any other failure keeps the last answer.
      if (error instanceof FeatureError && error.status === 500) setState({ configured: true, urgent: null, failed: "Não consegui ler o arquivo de tarefas" });
      else setState((last) => (last.configured === null ? { configured: true, urgent: null, failed: "Não consegui ler as tarefas" } : last));
    }
  }, [api]);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), ALERTS_POLL_MS);
    return () => clearInterval(timer);
  }, [load]);
  useFeatureEvents("brain", (event) => {
    if (event.type === "changed") void load();
  });
  return state;
}

function AlertsTile({ alerts }: { alerts: AlertsState }) {
  const items = alerts.urgent;
  return (
    <Tile title="Notificações" trailing={items && items.length > 0 ? String(items.length) : null} icon={<BellIcon size={12} />}>
      {alerts.failed ? (
        <p className={styles.message}>{alerts.failed}</p>
      ) : items === null ? (
        <div className={styles.alertRows} aria-busy>
          {[0, 1, 2].map((i) => (
            <Skeleton key={i} height={16} radius={6} />
          ))}
        </div>
      ) : items.length === 0 ? (
        <p className={styles.message}>Nenhum alerta</p>
      ) : (
        <ul className={`${styles.alertRows} ${styles.alertScroll}`}>
          {items.map((item) => (
            <li key={`${item.occurrence}|${item.line}`} className={styles.alert} title={item.title}>
              <span className={styles.alertDot} aria-hidden />
              <span className={styles.alertTitle}>{item.title}</span>
            </li>
          ))}
        </ul>
      )}
    </Tile>
  );
}

type ConversationRow = { id: string; title: string; date: Date | null; telegram: boolean; preview: string | null; open: () => void };

/** Open conversations and Telegram topics together, newest first, from the app's own live state (the Mac's `sections.wisp + sections.telegram`). */
function ConversationsTile() {
  const { session, navigate, persona } = useShell();
  const chat = session.state;
  const rows = useMemo<ConversationRow[]>(() => {
    const split = sections(chat.conversations ?? [], chat.telegram?.enabled ? chat.telegram.topics : null, []);
    const valid = (d: Date) => (Number.isNaN(d.getTime()) ? null : d);
    const local = split.local.map((c): ConversationRow => ({ id: c.id, title: c.title, date: valid(new Date(c.updated_at)), telegram: false, preview: c.preview ?? null, open: () => void session.open(c.id) }));
    const topics = split.telegram.map(
      ({ topic, record }): ConversationRow => ({
        id: `t${topic.thread}`,
        title: record?.title ?? topic.name,
        date: record ? valid(new Date(record.updated_at)) : topic.last_used ? valid(new Date(topic.last_used * 1000)) : null,
        telegram: true,
        preview: record?.preview ?? null,
        open: () => void session.openTopic(topic),
      }),
    );
    return [...local, ...topics].sort((a, b) => (b.date?.getTime() ?? 0) - (a.date?.getTime() ?? 0));
  }, [chat.conversations, chat.telegram, session]);

  return (
    <Tile title="Conversas" trailing={rows.length > 0 ? String(rows.length) : null} icon={<ChatIcon size={12} />}>
      {rows.length === 0 ? (
        <p className={styles.message}>Nenhuma conversa ainda</p>
      ) : (
        <ul className={styles.rows}>
          {rows.slice(0, RECENT).map((item) => (
            <li key={item.id}>
              <button
                type="button"
                className={styles.row}
                title={item.title}
                onClick={() => {
                  item.open();
                  navigate("conversa");
                }}
              >
                {item.telegram ? (
                  <span className={styles.telegram} data-testid="telegram-marker" aria-hidden>
                    <SendIcon size={12} />
                  </span>
                ) : (
                  <WispAvatar size={24} animates={false} imageUrl={persona?.avatar ?? undefined} />
                )}
                <span className={styles.rowText}>
                  <span className={styles.rowHead}>
                    <span className={styles.rowTitle}>{item.title}</span>
                    {item.date && !Number.isNaN(item.date.getTime()) && <span className={styles.caption}>{conversationDate(item.date)}</span>}
                  </span>
                  {item.preview && <span className={styles.caption}>{item.preview}</span>}
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Tile>
  );
}
