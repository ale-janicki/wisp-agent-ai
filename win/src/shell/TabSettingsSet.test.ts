import { features } from "../features/registry";
import { hasTabSettings } from "./TabSettingsPage";

describe("tabs with a settings page", () => {
  it("are exactly the Mac's (TabSettings.blocks): Conversa, Brain, Agenda, Reuniões, My Mac and Música", () => {
    const withGear = features.filter((f) => hasTabSettings(f.id)).map((f) => f.id).sort();
    expect(withGear).toEqual(["agenda", "brain", "conversa", "meetings", "music", "mymac"]);
  });
});
