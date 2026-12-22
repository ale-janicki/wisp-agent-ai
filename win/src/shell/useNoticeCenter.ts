import { useCallback, useEffect, useRef, useState } from "react";
import {
  deadline,
  dismiss as queueDismiss,
  emptyQueue,
  expire,
  hover as queueHover,
  loudest,
  louder,
  offer,
  prune as queuePrune,
  remove,
  take as queueTake,
  type Notice,
  type NoticeQueue,
  type NoticeSettings,
  type NoticeTarget,
  type Tone,
} from "../notices";
import { showToast } from "./systemToast";

type State = { queue: NoticeQueue; unseen: Tone | null; arrivals: number };

type Options = {
  /** The notice switches as Ajustes has them now; null when they could not be read (everything is then allowed). */
  noticeSettings: () => Promise<NoticeSettings | null>;
  /** What the screen already shows, so a notice about it is not worth a card. */
  visible: () => NoticeTarget[];
};

const allOn: NoticeSettings = { reply: true, telegram: true, reminder: true, update: true, approval: true, meeting: true, invite: true, doNotDisturb: false };
const keyOf = (n: Notice | null) => (n ? `${n.sourceId}|${n.time}` : null);

/** The Mac's NoticeCenter: the queue, the strongest tone not yet seen and a count of arrivals that makes the pill glow. */
export function useNoticeCenter({ noticeSettings, visible }: Options) {
  const [state, setState] = useState<State>({ queue: emptyQueue, unseen: null, arrivals: 0 });
  const latest = useRef(state);
  const settingsRef = useRef<NoticeSettings>(allOn);
  const options = useRef({ noticeSettings, visible });
  options.current = { noticeSettings, visible };

  const apply = useCallback((change: (s: State) => State) => {
    const next = change(latest.current);
    if (next === latest.current) return;
    const arrived = keyOf(next.queue.current) !== keyOf(latest.current.queue.current) && next.queue.current !== null;
    latest.current = arrived ? { ...next, arrivals: next.arrivals + 1 } : next;
    setState(latest.current);
  }, []);

  const post = useCallback(
    async (notice: Notice): Promise<boolean> => {
      const settings = (await options.current.noticeSettings()) ?? allOn;
      settingsRef.current = settings;
      let queued = false;
      let arrived = false;
      apply((s) => {
        const { queue, outcome } = offer(s.queue, notice, settings, options.current.visible(), Date.now());
        queued = outcome !== "suppressed";
        arrived = outcome === "shown" || outcome === "queued";
        return queued ? { ...s, queue, unseen: louder(s.unseen, notice.tone) } : s;
      });
      // The Ajustes > Avisos switches and Não perturbe already decided in `offer`; a repeat of a card on screen is not a new toast.
      if (arrived && settings.systemToasts !== false) void showToast(notice);
      return queued;
    },
    [apply],
  );

  const hover = useCallback(
    (on: boolean) =>
      apply((s) => {
        const queue = queueHover(s.queue, on, Date.now());
        return queue === s.queue ? s : { ...s, queue };
      }),
    [apply],
  );

  const settle = (s: State, queue: NoticeQueue): State => ({ ...s, queue, unseen: loudest(queue) });

  const dismiss = useCallback(() => apply((s) => settle(s, queueDismiss(s.queue, Date.now()))), [apply]);
  const dismissSource = useCallback((sourceId: string) => apply((s) => settle(s, remove(s.queue, sourceId, Date.now()))), [apply]);

  /** The card was clicked: it leaves the queue and its notice is returned to be opened. */
  const open = useCallback((): Notice | null => {
    const { queue, taken } = queueTake(latest.current.queue, Date.now());
    if (!taken) return null;
    apply((s) => settle(s, queue));
    return taken;
  }, [apply]);

  /** Drops what settings no longer allow or what the screen now shows; `panelOpen` also marks everything as seen. */
  const prune = useCallback(
    async (panelOpen: boolean) => {
      const settings = (await options.current.noticeSettings()) ?? settingsRef.current;
      settingsRef.current = settings;
      apply((s) => {
        const queue = queuePrune(s.queue, settings, options.current.visible(), Date.now());
        const unseen = panelOpen || settings.doNotDisturb ? null : queue === s.queue ? s.unseen : loudest(queue) ?? s.unseen;
        return queue === s.queue && unseen === s.unseen ? s : { ...s, queue, unseen };
      });
    },
    [apply],
  );

  const due = state.queue.current ? deadline(state.queue) : null;
  useEffect(() => {
    if (due === null) return;
    const timer = setTimeout(() => apply((s) => {
      const queue = expire(s.queue, Date.now());
      return queue === s.queue ? s : { ...s, queue };
    }), Math.max(0, due - Date.now()));
    return () => clearTimeout(timer);
  }, [due, apply]);

  return { queue: state.queue, current: state.queue.current, unseen: state.unseen, arrivals: state.arrivals, post, hover, dismiss, dismissSource, open, prune };
}
