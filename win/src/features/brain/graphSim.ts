import { GraphEngine, type SimFrame, type SimInit, type SimMessage } from "./graphEngine";

export type Simulation = { send: (message: SimMessage) => void; stop: () => void };

const STEPS_PER_FRAME = 4;

/** Same loop as the worker, on the page's own frames: used where workers are missing (tests) or fail to start. */
function inline(init: SimInit, onFrame: (frame: SimFrame) => void): Simulation {
  const engine = new GraphEngine(init);
  let frame = 0;
  let stopped = false;
  const run = () => {
    frame = 0;
    if (stopped) return;
    engine.advance(STEPS_PER_FRAME);
    onFrame({ positions: engine.snapshot(), running: engine.running });
    if (engine.running) frame = requestAnimationFrame(run);
  };
  const wake = () => {
    if (!frame && !stopped && engine.running) frame = requestAnimationFrame(run);
  };
  onFrame({ positions: engine.snapshot(), running: engine.running });
  wake();
  return {
    send: (message) => {
      engine.apply(message);
      onFrame({ positions: engine.snapshot(), running: engine.running });
      wake();
    },
    stop: () => {
      stopped = true;
      cancelAnimationFrame(frame);
    },
  };
}

/** The layout runs in a Web Worker so a large vault never stalls the panel; the main thread only draws what the worker posts. */
export function startSimulation(init: SimInit, onFrame: (frame: SimFrame) => void): Simulation {
  if (typeof Worker === "undefined") return inline(init, onFrame);
  let worker: Worker;
  try {
    worker = new Worker(new URL("./graph.worker.ts", import.meta.url), { type: "module" });
  } catch {
    return inline(init, onFrame);
  }
  let live = true;
  let fallback: Simulation | null = null;
  worker.onmessage = (event: MessageEvent<SimFrame>) => live && onFrame(event.data);
  worker.onerror = () => {
    if (!live || fallback) return;
    worker.terminate();
    fallback = inline(init, onFrame);
  };
  worker.postMessage({ type: "init", init } satisfies SimMessage);
  return {
    send: (message) => (fallback ? fallback.send(message) : worker.postMessage(message)),
    stop: () => {
      live = false;
      fallback?.stop();
      worker.terminate();
    },
  };
}
