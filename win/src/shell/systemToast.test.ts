import type { Notice } from "../notices";
import { showToast } from "./systemToast";

const plugin = vi.hoisted(() => ({
  isPermissionGranted: vi.fn(async () => true),
  requestPermission: vi.fn(async () => "granted"),
  sendNotification: vi.fn(),
}));
vi.mock("@tauri-apps/plugin-notification", () => plugin);

const notice = (kind: Notice["kind"]): Notice => ({ sourceId: "x", kind, title: "Daily", preview: "Começa em 1 min", time: 1, target: { type: "event", id: "e" }, tone: "warning" });
const tauri = window as unknown as Record<string, unknown>;
const insideApp = () => (tauri.__TAURI_INTERNALS__ = {});

afterEach(() => {
  delete tauri.__TAURI_INTERNALS__;
  vi.clearAllMocks();
  plugin.isPermissionGranted.mockResolvedValue(true);
  plugin.requestPermission.mockResolvedValue("granted");
});

describe("showToast", () => {
  it("shows the notice as a system toast inside the app", async () => {
    insideApp();
    await showToast(notice("meeting"));
    expect(plugin.sendNotification).toHaveBeenCalledWith({ title: "Daily", body: "Começa em 1 min" });
  });

  it("does nothing outside the app or for kinds that stay in-app", async () => {
    await showToast(notice("meeting"));
    insideApp();
    await showToast(notice("reply"));
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });

  it("asks for permission once and stays quiet when it is refused", async () => {
    insideApp();
    plugin.isPermissionGranted.mockResolvedValue(false);
    plugin.requestPermission.mockResolvedValue("denied");
    await showToast(notice("invite"));
    expect(plugin.requestPermission).toHaveBeenCalledTimes(1);
    expect(plugin.sendNotification).not.toHaveBeenCalled();
  });
});
