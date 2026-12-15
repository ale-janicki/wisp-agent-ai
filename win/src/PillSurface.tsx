import { useEffect, useState } from "react";
import { createFeatureApi } from "./api/feature";
import type { FeatureBus } from "./api/featureEvents";
import type { SidecarInfo } from "./api/types";
import { NoticeCard } from "./components/NoticeCard";
import { Pill, type PillTone, type Recording } from "./components/Pill";
import { ensureTrayWatcher } from "./features/meetings/tray";
import { onQuitFlush } from "./shell/quitFlush";
import type { Now } from "./features/music/types";
import type { Choice } from "./features/agenda/types";
import type { Notice } from "./notices";
import styles from "./PillSurface.module.css";

const PLAYING_MS = 3000;

type MeetingState = { phase?: string; paused?: boolean };

const recordingOf = (state: MeetingState | undefined): Recording | null => (state?.phase === "recording" ? (state.paused ? "paused" : "recording") : null);

/** Whether a meeting is being recorded: read once, then followed on the meetings events (also keeps the tray icon in step). */
export function useRecording(bus: FeatureBus, info: SidecarInfo, fetchImpl?: typeof fetch): Recording | null {
  const [recording, setRecording] = useState<Recording | null>(null);
  useEffect(() => {
    ensureTrayWatcher(bus);
    let alive = true;
    createFeatureApi(info, "meetings", fetchImpl)
      .get<MeetingState>("/state")
      .then((state) => alive && setRecording((old) => old ?? recordingOf(state)))
      .catch(() => {});
    const off = bus.subscribe("meetings", (event) => {
      if (event.type === "state") setRecording(recordingOf(event.state as MeetingState));
    });
    return () => {
      alive = false;
      off();
    };
  }, [bus, info, fetchImpl]);
  // Quitting during a recording stops it first, so the audio and the note are written (the Mac's QuitFlush covers the meetings too).
  const recordingNow = recording !== null;
  useEffect(() => {
    if (!recordingNow) return;
    const api = createFeatureApi(info, "meetings", fetchImpl);
    return onQuitFlush(() => api.post("/record/stop", {}).then(() => undefined), "meetings-stop");
  }, [recordingNow, info, fetchImpl]);
  return recording;
}

/** Whether music is playing, polled while the pill is what is showing. */
export function usePlaying(info: SidecarInfo, fetchImpl?: typeof fetch): boolean {
  const [playing, setPlaying] = useState(false);
  useEffect(() => {
    const api = createFeatureApi(info, "music", fetchImpl);
    let alive = true;
    const read = () =>
      document.visibilityState === "hidden"
        ? undefined
        : api
        .get<Now>("/now")
        .then((now) => alive && setPlaying(now.track?.is_playing === true))
        .catch(() => alive && setPlaying(false));
    void read();
    const timer = setInterval(() => void read(), PLAYING_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [info, fetchImpl]);
  return playing;
}

type Props = {
  bus: FeatureBus;
  info: SidecarInfo;
  fetchImpl?: typeof fetch;
  label: string;
  tone: PillTone;
  text: string | null;
  avatarUrl: string | null;
  arrivals: number;
  notice: Notice | null;
  badge: number;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onDragStart: () => void;
  onClick: () => void;
  onNoticeHover: (on: boolean) => void;
  onNoticeOpen: () => void;
  onNoticeDismiss: () => void;
  onJoin: (url: string) => void;
  onRespond: (eventId: string, choice: Choice) => Promise<void>;
};

/** The resting pill and, under it, the card of the notice being shown. */
export function PillSurface({ bus, info, fetchImpl, notice, badge, avatarUrl, onNoticeHover, onNoticeOpen, onNoticeDismiss, onJoin, onRespond, ...pill }: Props) {
  const recording = useRecording(bus, info, fetchImpl);
  const playing = usePlaying(info, fetchImpl);
  return (
    <div className={styles.stack} data-notice={notice !== null}>
      <div className={styles.band}>
        <Pill {...pill} avatarUrl={avatarUrl} recording={recording} playing={playing && pill.tone !== "error"} />
      </div>
      {notice && (
        <div className={styles.drop}>
          <NoticeCard notice={notice} badge={badge} avatarUrl={avatarUrl} onOpen={onNoticeOpen} onDismiss={onNoticeDismiss} onHover={onNoticeHover} onJoin={onJoin} onRespond={onRespond} />
        </div>
      )}
    </div>
  );
}
