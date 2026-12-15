import type { TaskItem } from "./features/tasks/filter";
import { alertNotice, newAlerts, updateNotice } from "./useNoticeSources";

const task = (line: string, extra: Partial<TaskItem> = {}): TaskItem => ({ line, occurrence: 1, index: 0, owner: null, front: null, title: line, detail: "", urgent: true, alert_id: null, ...extra });

describe("task alerts and update notices", () => {
  it("announces only urgent lines that were not there before, and nothing on the first read", () => {
    expect(newAlerts(null, [task("a")])).toEqual([]);
    expect(newAlerts([task("a")], [task("a"), task("b")]).map((t) => t.line)).toEqual(["b"]);
    expect(newAlerts([task("a", { alert_id: "k" })], [task("outra linha", { alert_id: "k" })])).toEqual([]);
  });

  it("builds an Alerta card that opens the tasks and a card for the new release", () => {
    expect(alertNotice(task("Renovar certificado"), 5)).toMatchObject({ sourceId: "alert:Renovar certificado", kind: "reminder", title: "Alerta", tone: "alert", target: { type: "reminders" }, time: 5 });
    expect(updateNotice("0.3.0", 9)).toMatchObject({ kind: "update", target: { type: "update" }, preview: "O Wisp 0.3.0 já pode ser instalado." });
  });
});
