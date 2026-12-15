import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { NoticeCard } from "./NoticeCard";
import { Pill, type PillTone } from "./Pill";
import type { Notice } from "../notices";

vi.mock("../shell/bridge", () => ({ movePill: vi.fn(), dropPill: vi.fn() }));

const pill = (props: Partial<Parameters<typeof Pill>[0]> = {}) =>
  render(<Pill label="Wisp" tone={"idle" as PillTone} onMouseEnter={() => {}} onMouseLeave={() => {}} onDragStart={() => {}} onClick={() => {}} {...props} />);

describe("pill states", () => {
  it("rests as the mascot alone, and shows a dot with no text for an unseen notice", () => {
    const { container } = pill();
    expect(container.querySelector("[class*=dot]")).toBeNull();
    expect(screen.queryByText("Wisp")).toBeNull();
    pill({ tone: "attention", text: null });
    expect(document.querySelector("[class*=dot]")).not.toBeNull();
  });

  it("shows the band text and uses it as its name", () => {
    pill({ tone: "busy", text: "Bash: ls -la" });
    expect(screen.getByRole("button", { name: "Bash: ls -la" })).toBeInTheDocument();
    expect(screen.getByText("Bash: ls -la")).toBeInTheDocument();
  });

  it("draws the persona picture when there is one", () => {
    const { container } = pill({ avatarUrl: "data:image/png;base64,Zm9v" });
    expect(container.querySelector("img")).toHaveAttribute("src", "data:image/png;base64,Zm9v");
  });

  it("shows the equalizer while music plays and the dot while a meeting records or pauses", () => {
    pill({ playing: true, recording: "recording" });
    expect(screen.getByRole("img", { name: "Tocando música" })).toBeInTheDocument();
    expect(screen.getByRole("img", { name: "Gravando" })).toBeInTheDocument();
  });

  it("says paused when the recording is paused", () => {
    pill({ recording: "paused" });
    expect(screen.getByRole("img", { name: "Gravação pausada" })).toBeInTheDocument();
  });
});

const invite: Notice = {
  sourceId: "invite:e1|1",
  kind: "invite",
  title: "Planejamento",
  preview: "Convite de Ada\nhoje às 15:00",
  time: new Date(2026, 11, 14, 9, 5).getTime(),
  target: { type: "event", id: "e1" },
  tone: "normal",
  canRespond: true,
};

const card = (notice: Notice, over: Partial<Parameters<typeof NoticeCard>[0]> = {}) =>
  render(<NoticeCard notice={notice} badge={0} avatarUrl={null} onOpen={() => {}} onDismiss={() => {}} onHover={() => {}} onJoin={() => {}} onRespond={async () => {}} {...over} />);

describe("notice card", () => {
  it("shows the title, the time, the queue badge and the preview", () => {
    card(invite, { badge: 2 });
    expect(screen.getByText("Planejamento")).toBeInTheDocument();
    expect(screen.getByText("09:05")).toBeInTheDocument();
    expect(screen.getByText("+2")).toBeInTheDocument();
    expect(screen.getByText(/Convite de Ada/)).toBeInTheDocument();
  });

  it("answers an invite from the card and shows the reason when it fails", async () => {
    const respond = vi.fn().mockRejectedValueOnce(new Error("Google recusou")).mockResolvedValue(undefined);
    card(invite, { onRespond: respond });
    await userEvent.click(screen.getByRole("button", { name: "Talvez" }));
    expect(respond).toHaveBeenCalledWith("e1", "tentative");
    expect(await screen.findByText("Google recusou")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Sim" }));
    expect(respond).toHaveBeenLastCalledWith("e1", "accepted");
  });

  it("offers Responder, which opens the Agenda, when the invite cannot be answered here", async () => {
    const open = vi.fn();
    card({ ...invite, canRespond: false }, { onOpen: open });
    expect(screen.queryByRole("button", { name: "Sim" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Responder" }));
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("offers Entrar only on the near-start meeting notice, and dismiss does not open it", async () => {
    const join = vi.fn();
    const open = vi.fn();
    const dismiss = vi.fn();
    const meeting: Notice = { ...invite, sourceId: "meeting:a#start", kind: "meeting", tone: "warning", joinUrl: "https://example.com/m" };
    card(meeting, { onJoin: join, onOpen: open, onDismiss: dismiss });
    await userEvent.click(screen.getByRole("button", { name: "Entrar" }));
    expect(join).toHaveBeenCalledWith("https://example.com/m");
    await userEvent.click(screen.getByRole("button", { name: "Dispensar" }));
    expect(dismiss).toHaveBeenCalledTimes(1);
    expect(open).not.toHaveBeenCalled();
  });

  it("no Entrar on the early heads-up", () => {
    card({ ...invite, kind: "meeting", tone: "normal", joinUrl: "https://example.com/m" });
    expect(screen.queryByRole("button", { name: "Entrar" })).toBeNull();
  });
});
