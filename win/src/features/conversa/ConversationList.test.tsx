import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ConversationSummary, TelegramTopic, TelegramView } from "../../api/types";
import { ConversationList } from "./ConversationList";

const local: ConversationSummary = { id: "c1", title: "Local um", updated_at: "2026-12-14T10:00:00", engine: "claude", has_session: true };
const linked: ConversationSummary = { id: "c2", title: "Ligada ao tópico", updated_at: "2026-12-14T11:00:00", engine: "claude", has_session: true };

const topic = (thread: number, name: string, extra: Partial<TelegramTopic> = {}): TelegramTopic => ({
  thread,
  name,
  session_id: `s${thread}`,
  cwd: "C:\\wisp",
  turns: 3,
  last_used: null,
  host: null,
  fixed: false,
  conversation: null,
  conversation_id: null,
  ...extra,
});

const off: TelegramView = { enabled: false, status: { state: "off", detail: null }, topics: null, error: null };
const on = (extra: Partial<TelegramView> = {}): TelegramView => ({
  enabled: true,
  status: { state: "up", detail: null },
  topics: [topic(7, "Casa"), topic(9, "Trabalho", { conversation_id: "c2" })],
  error: null,
  ...extra,
});

function mount(telegram: TelegramView | null, over: Partial<Parameters<typeof ConversationList>[0]> = {}) {
  const props = {
    items: [local, linked],
    currentId: null,
    status: {},
    attention: new Set<string>(),
    onOpen: vi.fn(),
    onNew: vi.fn(),
    onOpenTopic: vi.fn(),
    onCloseTopic: vi.fn(),
    onConnectTelegram: vi.fn(),
    ...over,
  };
  render(<ConversationList {...props} telegram={telegram} />);
  return props;
}

const sectionNames = () => Array.from(document.querySelectorAll("nav [class*=section] > span:first-child")).map((n) => n.textContent);

describe("ConversationList without Telegram data", () => {
  it("shows the plain list, with no Local or Telegram heading, while the view is not known", () => {
    mount(null);
    expect(screen.getByTitle("Local um")).toBeInTheDocument();
    expect(screen.getByTitle("Ligada ao tópico")).toBeInTheDocument();
    expect(sectionNames()).toEqual([]);
  });
});

describe("ConversationList with Telegram disabled", () => {
  it("keeps the local conversations under Local and offers to connect the bot instead of listing topics", async () => {
    const { onConnectTelegram } = mount(off);
    expect(sectionNames()).toEqual(["Local", "Telegram"]);
    expect(screen.getByTitle("Local um")).toBeInTheDocument();
    expect(screen.getByTitle("Ligada ao tópico")).toBeInTheDocument();
    expect(screen.queryByTitle("Casa")).not.toBeInTheDocument();
    expect(screen.queryByTitle("Bot do Telegram")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: /Conectar Telegram/ }));
    expect(onConnectTelegram).toHaveBeenCalledTimes(1);
  });

  it("has no Telegram entries in a conversation's menu", async () => {
    mount(off, { onShare: vi.fn(), onPhone: vi.fn() });
    await userEvent.pointer({ target: screen.getByTitle("Local um"), keys: "[MouseRight]" });
    expect(screen.queryByRole("menuitem", { name: "Compartilhar no Telegram" })).not.toBeInTheDocument();
    expect(screen.queryByRole("menuitem", { name: "Continuar no celular" })).not.toBeInTheDocument();
  });
});

describe("ConversationList with Telegram enabled", () => {
  it("splits Local from Telegram: a conversation linked to a topic moves under its topic", () => {
    mount(on());
    expect(sectionNames()).toEqual(["Local", "Telegram"]);
    expect(screen.getByTitle("Bot do Telegram")).toBeInTheDocument();
    expect(screen.getByTitle("Local um")).toBeInTheDocument();
    expect(screen.getByTitle("Casa")).toBeInTheDocument();
    expect(screen.getByTitle("Trabalho")).toBeInTheDocument();
    // The linked conversation is shown through its topic row, not twice.
    expect(screen.queryByTitle("Ligada ao tópico")).not.toBeInTheDocument();
  });

  it("opens a topic with the topic itself", async () => {
    const { onOpenTopic } = mount(on());
    await userEvent.click(screen.getByTitle("Casa"));
    expect(onOpenTopic).toHaveBeenCalledWith(expect.objectContaining({ thread: 7 }));
  });

  it("says when the bot is down and when there are no topics", () => {
    mount(on({ status: { state: "down", detail: "sem rede" }, topics: [] }));
    expect(screen.getByText("Bot fora: sem rede")).toBeInTheDocument();
    expect(screen.getByText("Nenhum tópico aberto")).toBeInTheDocument();
  });

  it("closes a topic only after the confirmation", async () => {
    const { onCloseTopic } = mount(on());
    await userEvent.click(screen.getByRole("button", { name: "Encerrar o tópico Casa" }));
    expect(onCloseTopic).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Encerrar" }));
    expect(onCloseTopic).toHaveBeenCalledWith(7);
  });

  it("finds a topic by name while searching", async () => {
    mount(on());
    await userEvent.type(screen.getByRole("searchbox", { name: "Buscar conversa" }), "trab");
    const nav = screen.getByRole("navigation", { name: "Conversas" });
    expect(within(nav).getByTitle("Trabalho")).toBeInTheDocument();
    expect(within(nav).queryByTitle("Casa")).not.toBeInTheDocument();
  });

  it("offers sharing and continuing on the phone in a conversation's menu", async () => {
    mount(on(), { onShare: vi.fn(), onPhone: vi.fn() });
    await userEvent.pointer({ target: screen.getByTitle("Local um"), keys: "[MouseRight]" });
    expect(screen.getByRole("menuitem", { name: "Compartilhar no Telegram" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "Continuar no celular" })).toBeInTheDocument();
  });
});
