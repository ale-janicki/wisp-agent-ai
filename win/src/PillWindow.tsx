import { useEffect, useState } from "react";
import { Pill } from "./components/Pill";
import { focusWindow, listenRecording, recordingActive } from "./shell/bridge";

/** The separate pill of window mode (the Mac's notch pill while the window is minimized or a meeting records): clicking it brings the window forward. */
export function PillWindow() {
  const [recording, setRecording] = useState(false);
  useEffect(() => {
    let live = true;
    let off: (() => void) | undefined;
    void recordingActive().then(
      (active) => live && setRecording(active),
      () => {},
    );
    void listenRecording((active) => live && setRecording(active)).then(
      (fn) => (live ? (off = fn) : fn()),
      () => {},
    );
    return () => {
      live = false;
      off?.();
    };
  }, []);
  return (
    // The regular window is not the one to move: a press never reaches the pill's own drag.
    <div onPointerDownCapture={(e) => e.stopPropagation()}>
      <Pill
        label="Wisp"
        tone="idle"
        recording={recording ? "recording" : null}
        hint="Abrir a janela do Wisp"
        onMouseEnter={() => {}}
        onMouseLeave={() => {}}
        onDragStart={() => {}}
        onClick={() => void focusWindow().catch(() => {})}
      />
    </div>
  );
}
