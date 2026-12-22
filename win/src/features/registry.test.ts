import { availableFeatures, features } from "./registry";

const ids = (list: readonly { id: string }[]) => list.map((f) => f.id);

describe("which tabs are offered", () => {
  it("hides Tarefas without a tasks file and Brain without a brain folder", () => {
    const shown = ids(availableFeatures(features, { tasksConfigured: false, brainAvailable: false }));
    expect(shown).not.toContain("tasks");
    expect(shown).not.toContain("brain");
    expect(shown).toContain("home");
    expect(shown).toContain("conversa");
    expect(shown).toContain("settings");
  });

  it("offers both when they are configured, and keeps Tarefas while that is not known yet", () => {
    expect(ids(availableFeatures(features, { tasksConfigured: true, brainAvailable: true }))).toEqual(ids(features));
    expect(ids(availableFeatures(features, { tasksConfigured: null, brainAvailable: true }))).toContain("tasks");
  });

  it("each one hides on its own", () => {
    const noBrain = ids(availableFeatures(features, { tasksConfigured: true, brainAvailable: false }));
    expect(noBrain).toContain("tasks");
    expect(noBrain).not.toContain("brain");
    const noTasks = ids(availableFeatures(features, { tasksConfigured: false, brainAvailable: true }));
    expect(noTasks).toContain("brain");
    expect(noTasks).not.toContain("tasks");
  });
});
