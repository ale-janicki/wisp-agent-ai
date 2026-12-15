/// <reference lib="webworker" />
import { GraphEngine, type SimMessage } from "./graphEngine";

/** The graph layout off the UI thread: it steps the engine about 60 times a second and posts the positions while anything still moves. */
const STEPS_PER_FRAME = 4;
const FRAME_MS = 16;

let engine: GraphEngine | null = null;
let timer: ReturnType<typeof setInterval> | undefined;

const post = (running: boolean) => {
  if (!engine) return;
  const positions = engine.snapshot();
  (self as unknown as { postMessage: (message: unknown, transfer: Transferable[]) => void }).postMessage({ positions, running }, [positions.buffer]);
};

const loop = () => {
  if (!engine) return;
  engine.advance(STEPS_PER_FRAME);
  post(engine.running);
  if (!engine.running) {
    clearInterval(timer);
    timer = undefined;
  }
};

const wake = () => {
  if (timer === undefined && engine?.running) timer = setInterval(loop, FRAME_MS);
};

self.onmessage = (event: MessageEvent<SimMessage>) => {
  const message = event.data;
  if (message.type === "init") {
    clearInterval(timer);
    timer = undefined;
    engine = new GraphEngine(message.init);
    post(engine.running);
    wake();
  } else if (message.type === "stop") {
    clearInterval(timer);
    timer = undefined;
    engine = null;
    self.close();
  } else if (engine) {
    engine.apply(message);
    post(engine.running);
    wake();
  }
};
