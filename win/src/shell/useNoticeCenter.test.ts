import { act, renderHook } from "@testing-library/react";
import type { Notice, NoticeSettings } from "../notices";
import { useNoticeCenter } from "./useNoticeCenter";

const toast = vi.hoisted(() => ({ showToast: vi.fn(async () => {}) }));
vi.mock("./systemToast", () => toast);

const on: NoticeSettings = { reply: true, telegram: true, reminder: true, update: true, approval: true, meeting: true, invite: true, doNotDisturb: false };
const meeting = (id: string): Notice => ({ sourceId: `meeting:${id}`, kind: "meeting", title: "Daily", preview: "Começa em 1 min", time: 1, target: { type: "event", id }, tone: "warning" });

const center = (settings: NoticeSettings) => renderHook(() => useNoticeCenter({ noticeSettings: async () => settings, visible: () => [] }));

afterEach(() => vi.clearAllMocks());

describe("system toast from the notice center", () => {
  it("fires once for a new notice and not for the same card shown again", async () => {
    const { result } = center(on);
    await act(async () => void (await result.current.post(meeting("a"))));
    await act(async () => void (await result.current.post(meeting("a"))));
    expect(toast.showToast).toHaveBeenCalledTimes(1);
  });

  it("respects the Ajustes switches: a kind turned off or Não perturbe means no toast", async () => {
    const off = center({ ...on, meeting: false });
    await act(async () => void (await off.result.current.post(meeting("a"))));
    const quiet = center({ ...on, doNotDisturb: true });
    await act(async () => void (await quiet.result.current.post(meeting("b"))));
    expect(toast.showToast).not.toHaveBeenCalled();
  });

  it("keeps the card but sends no Windows toast when Também como notificação is off", async () => {
    const { result } = center({ ...on, systemToasts: false });
    await act(async () => void (await result.current.post(meeting("a"))));
    expect(result.current.current?.sourceId).toBe("meeting:a");
    expect(toast.showToast).not.toHaveBeenCalled();
  });
});
