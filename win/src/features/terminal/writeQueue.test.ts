import { describe, expect, it } from "vitest";
import { orderedWriter } from "./writeQueue";

// A sender whose calls finish in a different order than they were made, like tasks on a thread pool.
const jittery = (log: string[]) => async (id: string, data: string) => {
  await new Promise((resolve) => setTimeout(resolve, data === "a" ? 30 : data === "b" ? 5 : 1));
  log.push(`${id}:${data}`);
};

describe("orderedWriter", () => {
  it("without it, back-to-back writes can land out of order (the bug)", async () => {
    const log: string[] = [];
    const send = jittery(log);
    await Promise.all([send("t", "a"), send("t", "b"), send("t", "c")]);
    expect(log).toEqual(["t:c", "t:b", "t:a"]);
  });

  it("with it, each write waits for the one before", async () => {
    const log: string[] = [];
    const write = orderedWriter(jittery(log), () => undefined);
    await Promise.all([write("t", "a"), write("t", "b"), write("t", "c")]);
    expect(log).toEqual(["t:a", "t:b", "t:c"]);
  });

  it("keeps going after a write fails, and says which", async () => {
    const log: string[] = [];
    const errors: string[] = [];
    const write = orderedWriter(
      async (_id, data) => {
        if (data === "b") throw new Error("sessão encerrada");
        log.push(data);
      },
      (_id, error) => errors.push(`t:${(error as Error).message}`),
    );
    await Promise.all([write("t", "a"), write("t", "b"), write("t", "c")]);
    expect(log).toEqual(["a", "c"]);
    expect(errors).toEqual(["t:sessão encerrada"]);
  });

  it("does not make one terminal wait for another", async () => {
    const log: string[] = [];
    const write = orderedWriter(jittery(log), () => undefined);
    await Promise.all([write("one", "a"), write("two", "c")]);
    expect(log).toEqual(["two:c", "one:a"]);
  });
});
