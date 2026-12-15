import { QUIT_WAIT_MS, flushForQuit, onQuitFlush } from "./quitFlush";

afterEach(() => vi.useRealTimers());

describe("quit flush", () => {
  it("runs every registered flush and lets a registration be taken back", async () => {
    const a = vi.fn();
    const b = vi.fn(async () => {});
    const offA = onQuitFlush(a);
    const offB = onQuitFlush(b);
    await flushForQuit();
    expect(a).toHaveBeenCalledTimes(1);
    expect(b).toHaveBeenCalledTimes(1);
    offA();
    offB();
    await flushForQuit();
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("runs once for a key registered twice, and a failing flush does not stop the rest", async () => {
    const first = vi.fn();
    const second = vi.fn();
    const ok = vi.fn();
    const offs = [onQuitFlush(first, "one"), onQuitFlush(second, "one"), onQuitFlush(() => Promise.reject(new Error("x"))), onQuitFlush(ok)];
    await flushForQuit();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledTimes(1);
    expect(ok).toHaveBeenCalledTimes(1);
    offs.forEach((off) => off());
  });

  it("gives up waiting after the grace period", async () => {
    vi.useFakeTimers();
    const off = onQuitFlush(() => new Promise<void>(() => {}));
    let done = false;
    void flushForQuit().then(() => (done = true));
    await vi.advanceTimersByTimeAsync(QUIT_WAIT_MS - 1);
    expect(done).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    expect(done).toBe(true);
    off();
  });
});
