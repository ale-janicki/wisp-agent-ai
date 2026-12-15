import { act, renderHook } from "@testing-library/react";
import { fakeFetch } from "../test/fakes";
import { defaultPersona, usePersona } from "./usePersona";

const info = { port: 4242, token: "tok" };

afterEach(() => vi.useRealTimers());

describe("usePersona", () => {
  it("starts as the default Wisp and takes the name, user and picture from /persona", async () => {
    const { impl, calls } = fakeFetch({ "GET /persona": () => ({ name: "Luna", user: "Ana", avatar: "data:image/png;base64,Zm9v" }) });
    const { result } = renderHook(() => usePersona(info, impl));
    expect(result.current).toEqual(defaultPersona);
    await act(async () => void (await Promise.resolve()));
    await vi.waitFor(() => expect(result.current).toEqual({ name: "Luna", user: "Ana", avatar: "data:image/png;base64,Zm9v" }));
    expect(calls.filter((c) => c.path === "/persona")).toHaveLength(1);
  });

  it("keeps the default when the persona cannot be read, and reads again every 30 s", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const routes: Record<string, () => unknown> = {};
    const { impl } = fakeFetch(routes);
    // No route: the sidecar answers 404 and the default stays.
    const { result } = renderHook(() => usePersona(info, impl));
    await act(async () => void (await vi.advanceTimersByTimeAsync(10)));
    expect(result.current.name).toBe("Wisp");
    routes["GET /persona"] = () => ({ name: "Pip", user: "", avatar: null });
    await act(async () => void (await vi.advanceTimersByTimeAsync(30_100)));
    expect(result.current.name).toBe("Pip");
  });

  it("reads nothing before the sidecar is ready", () => {
    const { impl, calls } = fakeFetch({});
    renderHook(() => usePersona(null, impl));
    expect(calls).toHaveLength(0);
  });
});
