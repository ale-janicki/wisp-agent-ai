import { useState } from "react";
import { act, renderHook, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OrderGroup, ProfileGroup, ThemeGroup } from "./AppearancePane";
import { GeneralPane } from "./GeneralPane";
import { ModelPane } from "./ModelPane";
import { NoticesPane } from "./NoticesPane";
import { SettingsNoticeContext } from "./noticeContext";
import { pickImage } from "./pickImage";
import { SettingsTab } from "./SettingsTab";
import { ThisPc, gigabytes, hardwareLine } from "./ThisPc";
import { baseState, check, renderWith, report } from "./testkit";
import { useShellSettings } from "../../shell/useShellSettings";
import { fakeFetch } from "../../test/fakes";

vi.mock("./pickImage", () => ({ pickImage: vi.fn(async () => null) }));

const rootVar = (name: string) => document.documentElement.style.getPropertyValue(name);
const noLogin = { available: false, status: async () => ({ state: "disabled" as const, error: null }), set: async () => ({ state: "enabled" as const, error: null }) };

beforeEach(() => {
  localStorage.clear();
  document.documentElement.removeAttribute("style");
});

describe("Aparência: Cores", () => {
  it("picking a preset paints the app at once and saves it under the Mac's key", async () => {
    const view = renderWith({ "POST /api/settings/theme": () => ({ ok: true, theme: "blue", custom: null }) }, <ThemeGroup initial={{ theme: "lime", custom: null }} />);
    await userEvent.click(screen.getByRole("radio", { name: "Azul" }));
    expect(rootVar("--accent")).toBe("#5B9DFF");
    expect(screen.getByRole("radio", { name: "Azul" })).toHaveAttribute("aria-checked", "true");
    await waitFor(() => expect(view.posts("/api/settings/theme")[0]?.body).toEqual({ theme: "blue" }));
  });

  it("lists every preset and Personalizado", () => {
    renderWith({}, <ThemeGroup initial={{ theme: "lime", custom: null }} />);
    expect(screen.getAllByRole("radio").map((r) => r.getAttribute("aria-label"))).toEqual(["Lima", "Turquesa", "Azul", "Violeta", "Rosa", "Laranja", "Vermelho", "Mono", "Personalizado"]);
  });

  it("Personalizado starts from the colours in use and opens Destaque, Fundo and Superfície", async () => {
    const view = renderWith({ "POST /api/settings/theme": () => ({ ok: true }) }, <ThemeGroup initial={{ theme: "teal", custom: null }} />);
    expect(screen.queryByLabelText("Destaque")).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("radio", { name: "Personalizado" }));
    expect(screen.getByLabelText("Destaque")).toHaveValue("#4FD1C5");
    expect(screen.getByLabelText("Fundo")).toHaveValue("#111214");
    expect(screen.getByLabelText("Superfície")).toHaveValue("#1A1B1E");
    await waitFor(() => expect(view.posts("/api/settings/theme")[0]?.body).toEqual({ theme: "custom", custom: { accent: "#4FD1C5", background: "#111214", surface: "#1A1B1E" } }));
  });

  it("a typed #RRGGBB is applied and saved; a wrong one says the format and changes nothing", async () => {
    const view = renderWith({ "POST /api/settings/theme": () => ({ ok: true }) }, <ThemeGroup initial={{ theme: "custom", custom: { accent: "#FF8800", background: "#101010", surface: "#202020" } }} />);
    const accent = screen.getByLabelText("Destaque");
    await userEvent.clear(accent);
    await userEvent.type(accent, "#12");
    expect(screen.getByText("Use o formato #RRGGBB")).toBeInTheDocument();
    expect(view.posts("/api/settings/theme")).toHaveLength(0);
    await userEvent.clear(accent);
    await userEvent.type(accent, "#00ff7f");
    await waitFor(() => expect(view.posts("/api/settings/theme").at(-1)?.body).toEqual({ theme: "custom", custom: { accent: "#00FF7F", background: "#101010", surface: "#202020" } }));
    expect(rootVar("--accent")).toBe("#00FF7F");
    expect(screen.queryByText("Use o formato #RRGGBB")).not.toBeInTheDocument();
  });

  it("Restaurar padrão is off at the default and brings Lima back (and forgets the custom colours)", async () => {
    const view = renderWith({ "POST /api/settings/theme": () => ({ ok: true }) }, <ThemeGroup initial={{ theme: "pink", custom: null }} />);
    await userEvent.click(screen.getByRole("button", { name: "Restaurar padrão" }));
    expect(rootVar("--accent")).toBe("#A3D65C");
    await waitFor(() => expect(view.posts("/api/settings/theme")[0]?.body).toEqual({ reset: true }));
    expect(screen.getByRole("button", { name: "Restaurar padrão" })).toBeDisabled();
  });

  it("a save the sidecar refuses goes back to the old colours and says so at the foot of Ajustes", async () => {
    const notes: (string | null)[] = [];
    renderWith(
      { "POST /api/settings/theme": () => ({ ok: false, error: "Tema desconhecido." }) },
      <SettingsNoticeContext.Provider value={(text) => notes.push(text)}>
        <ThemeGroup initial={{ theme: "lime", custom: null }} />
      </SettingsNoticeContext.Provider>,
    );
    await userEvent.click(screen.getByRole("radio", { name: "Rosa" }));
    await waitFor(() => expect(notes.at(-1)).toBe("Não consegui salvar os ajustes: Tema desconhecido."));
    expect(rootVar("--accent")).toBe("#A3D65C");
    expect(screen.getByRole("radio", { name: "Lima" })).toHaveAttribute("aria-checked", "true");
  });

  it("the shell paints the saved theme when it reads the settings", async () => {
    const { impl } = fakeFetch({ "GET /api/settings/state": () => ({ ...baseState(), theme: { theme: "violet", custom: null } }) });
    renderHook(() => useShellSettings({ port: 1, token: "t" }, impl, "x"));
    await waitFor(() => expect(rootVar("--accent")).toBe("#A78BFA"));
    expect(rootVar("--user-bubble")).toBe("#3A3252");
  });
});

describe("Ajustes: aviso global (settings.notice)", () => {
  const tab = (state: object, extra: Record<string, () => unknown> = {}) =>
    renderWith(
      { "GET /api/settings/state": () => ({ ...baseState(), ...state }), "GET /api/home/order": () => ({ order: null }), "GET /api/settings/topic-order": () => ({ order: [] }), "GET /api/settings/theme": () => ({ theme: "lime", custom: null }), ...extra },
      <SettingsTab loginItem={noLogin} />,
    );

  it("shows the sentence about a settings file that was set aside", async () => {
    tab({ notice: "Os ajustes estavam corrompidos; guardei uma cópia em C:\\x\\settings.json.bad" });
    expect(await screen.findByRole("status")).toHaveTextContent("Os ajustes estavam corrompidos; guardei uma cópia em C:\\x\\settings.json.bad");
  });

  it("shows nothing when there is nothing to say", async () => {
    tab({ notice: null });
    await screen.findByRole("tab", { name: "Aparência" });
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
  });

  it("a notice switch that could not be saved says so instead of staying silent", async () => {
    renderWith({}, <SettingsTabNotices />);
    await userEvent.click(screen.getByRole("switch", { name: "Respostas" }));
    expect(await screen.findByText(/^Não consegui salvar os ajustes/)).toBeInTheDocument();
  });

  it("and a switch that saves clears an old notice", async () => {
    renderWith({ "POST /api/settings/notices": () => ({ reply: false }) }, <SettingsTabNotices initial="Não consegui salvar os ajustes: antes" />);
    expect(screen.getByText("Não consegui salvar os ajustes: antes")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("switch", { name: "Respostas" }));
    await waitFor(() => expect(screen.queryByText("Não consegui salvar os ajustes: antes")).not.toBeInTheDocument());
  });
});

function SettingsTabNotices({ initial = null }: { initial?: string | null }) {
  const [text, setText] = useState<string | null>(initial);
  return (
    <SettingsNoticeContext.Provider value={setText}>
      <NoticesPane state={baseState()} reload={async () => {}} />
      {text && <p>{text}</p>}
    </SettingsNoticeContext.Provider>
  );
}

describe("Aparência: imagem do Wisp", () => {
  it("Escolher imagem… fills the path and shows the picture the sidecar read", async () => {
    vi.mocked(pickImage).mockResolvedValueOnce("C:\\Fotos\\lia.png");
    const view = renderWith({ "GET /api/settings/avatar-preview": () => ({ ok: true, data_url: "data:image/png;base64,AAAA" }) }, <ProfileGroup state={baseState()} reload={async () => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher imagem…" }));
    expect(screen.getByLabelText("Imagem")).toHaveValue("C:\\Fotos\\lia.png");
    await waitFor(() => expect(document.querySelector('img[src="data:image/png;base64,AAAA"]')).not.toBeNull());
    expect(view.calls.find((c) => c.path === "/api/settings/avatar-preview")).toBeDefined();
    await userEvent.click(screen.getByRole("button", { name: "Usar a padrão" }));
    expect(document.querySelector("img")).toBeNull();
  });

  it("a file the sidecar refuses shows why and keeps the default picture", async () => {
    vi.mocked(pickImage).mockResolvedValueOnce("C:\\Fotos\\grande.webp");
    renderWith({ "GET /api/settings/avatar-preview": () => ({ ok: false, error: "A imagem passa de 5 MB." }) }, <ProfileGroup state={baseState()} reload={async () => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher imagem…" }));
    expect(await screen.findByText("A imagem passa de 5 MB.")).toBeInTheDocument();
    expect(document.querySelector("img")).toBeNull();
  });

  it("cancelling the dialog changes nothing", async () => {
    renderWith({}, <ProfileGroup state={baseState()} reload={async () => {}} />);
    await userEvent.click(screen.getByRole("button", { name: "Escolher imagem…" }));
    expect(screen.getByLabelText("Imagem")).toHaveValue("");
  });
});

describe("Aparência: Ordem dos tópicos", () => {
  it("Restaurar ordem of the topics is off when no order was ever saved", async () => {
    renderWith({ "GET /api/home/order": () => ({ order: ["usage", "music", "alerts", "conversation"] }), "GET /api/settings/topic-order": () => ({ order: [] }) }, <OrderGroup />);
    const [, topics] = screen.getAllByRole("button", { name: "Restaurar ordem" });
    await waitFor(() => expect(topics).toBeDisabled());
  });

  it("and on after the user dragged the topics, off again once restored", async () => {
    renderWith({ "GET /api/home/order": () => ({ order: null }), "GET /api/settings/topic-order": () => ({ order: [8, 3] }), "PUT /telegram/order": () => ({ order: [] }) }, <OrderGroup />);
    const [, topics] = screen.getAllByRole("button", { name: "Restaurar ordem" });
    await waitFor(() => expect(topics).toBeEnabled());
    await userEvent.click(topics!);
    await waitFor(() => expect(topics).toBeDisabled());
  });
});

describe("Modelo: Codex, instalação e Automático", () => {
  const doctorOf = (...checks: ReturnType<typeof check>[]) => ({ checks });
  const codexReady = doctorOf(check("claude", true), check("claude_login", true), check("codex", true), check("codex_login", true));

  it("an installed Codex whose e-mail has no approval gate says to run wisp harness sync", async () => {
    renderWith({ "GET /api/settings/doctor": () => codexReady, "GET /api/settings/codex/gate": () => ({ ready: false, problem: "falta" }) }, <ModelPane state={baseState()} reload={async () => {}} />);
    expect(await screen.findByText("Codex instalado, mas o envio de e-mail está sem a trava de aprovação: rode `wisp harness sync`.")).toBeInTheDocument();
  });

  it("with the gate in place, or unreadable, it stays the plain ready sentence", async () => {
    renderWith({ "GET /api/settings/doctor": () => codexReady, "GET /api/settings/codex/gate": () => ({ ready: true, problem: null }) }, <ModelPane state={baseState()} reload={async () => {}} />);
    expect(await screen.findByText("Codex instalado e com login feito.")).toBeInTheDocument();
  });

  it("the gate is not even asked while the Codex is missing", async () => {
    const view = renderWith({ "GET /api/settings/doctor": () => doctorOf(check("claude", true), check("claude_login", true), check("codex", false), check("codex_login", false)) }, <ModelPane state={baseState()} reload={async () => {}} />);
    await screen.findByText("Codex não está instalado neste PC.");
    expect(view.calls.some((c) => c.path === "/api/settings/codex/gate")).toBe(false);
  });

  it("Veja como instalar opens the engine's install page through the sidecar", async () => {
    const view = renderWith(
      { "GET /api/settings/doctor": () => doctorOf(check("claude", true), check("claude_login", true), check("codex", false), check("codex_login", false)), "POST /api/home/open": () => ({ ok: true }) },
      <ModelPane state={baseState({ engine: "codex" })} reload={async () => {}} />,
    );
    await userEvent.click(await screen.findByRole("button", { name: "Veja como instalar" }));
    await waitFor(() => expect(view.posts("/api/home/open")[0]?.body).toEqual({ url: "https://github.com/openai/codex" }));
  });

  it("Automático is closed with the Mac's sentence once a session was refused it", async () => {
    renderWith({ "GET /api/settings/doctor": () => ({ checks: [] }) }, <ModelPane state={baseState({ auto_unavailable: true })} reload={async () => {}} />);
    const auto = screen.getByRole("radio", { name: /^Automático/ });
    expect(auto).toBeDisabled();
    expect(screen.getByText("Indisponível nesta conta: o Claude não aceitou o modo Automático.")).toBeInTheDocument();
    expect(screen.getByRole("radio", { name: /^Pedir minha aprovação/ })).toBeEnabled();
  });

  it("Automático stays open otherwise", () => {
    renderWith({ "GET /api/settings/doctor": () => ({ checks: [] }) }, <ModelPane state={baseState()} reload={async () => {}} />);
    expect(screen.getByRole("radio", { name: /^Automático/ })).toBeEnabled();
  });
});

describe("Geral: colheita, comando wisp", () => {
  const general = (routes: Parameters<typeof renderWith>[0]) =>
    renderWith({ "GET /api/settings/lessons": () => ({ lessons: [], pending: [] }), ...routes }, <GeneralPane state={baseState()} reload={async () => {}} openSetup={() => {}} reveal={async () => {}} loginItem={noLogin} />);

  it("learning on with no harvest task puts the task back", async () => {
    const view = general({ "GET /api/settings/learn": () => ({ on: true, scheduled: false }), "POST /api/settings/learn": () => ({ ok: true }) });
    await waitFor(() => expect(view.posts("/api/settings/learn")[0]?.body).toEqual({ on: true }));
  });

  it("learning on with the task there, or off, or no Task Scheduler, asks for nothing", async () => {
    for (const answer of [{ on: true, scheduled: true }, { on: false, scheduled: false }, { on: true, scheduled: null }]) {
      const view = general({ "GET /api/settings/learn": () => answer });
      await waitFor(() => expect(view.calls.some((c) => c.path === "/api/settings/learn")).toBe(true));
      expect(view.posts("/api/settings/learn")).toHaveLength(0);
      view.unmount();
    }
  });

  it("a Task Scheduler refusal is shown under the switch", async () => {
    general({ "GET /api/settings/learn": () => ({ on: true, scheduled: true }), "POST /api/settings/learn": () => ({ ok: true, warning: "Guardei a preferência, mas o Agendador de Tarefas recusou: Acesso negado" }) });
    await userEvent.click(screen.getByRole("switch", { name: "Aprender com as conversas" }));
    expect(await screen.findByText("Guardei a preferência, mas o Agendador de Tarefas recusou: Acesso negado")).toBeInTheDocument();
  });

  it("Instalar o comando runs the shim step and says where it went, or why not", async () => {
    general({ "POST /api/settings/setup/shim": () => report("shim", "done", "comando wisp instalado", { data: { path: "C:\\wisp\\bin\\wisp.cmd" } }) });
    await userEvent.click(screen.getByRole("button", { name: "Instalar o comando" }));
    expect(await screen.findByText("Comando wisp instalado: C:\\wisp\\bin\\wisp.cmd")).toBeInTheDocument();
  });

  it("a wisp command that is not ours is kept and said", async () => {
    general({ "POST /api/settings/setup/shim": () => report("shim", "failed", "já existe um comando wisp que não é do Wisp; ele foi mantido") });
    await userEvent.click(screen.getByRole("button", { name: "Instalar o comando" }));
    expect(await screen.findByText("Já existe um comando wisp que não é do Wisp; ele foi mantido")).toBeInTheDocument();
  });
});

describe("Setup: Este PC", () => {
  it("formats gigabytes with a comma like the Mac's setup", () => {
    expect(gigabytes(17_179_869_184)).toBe("17,2 GB");
    expect(hardwareLine({ chip: "Intel Core i7", memory: 16_000_000_000, free_disk: 250_500_000_000 })).toBe("Intel Core i7 · 16,0 GB de memória · 250,5 GB livres no disco");
    expect(hardwareLine({ chip: "AMD Ryzen", memory: null, free_disk: null })).toBe("AMD Ryzen");
  });

  it("shows the processor, memory and free disk the sidecar read", async () => {
    renderWith({ "GET /api/settings/hardware": () => ({ chip: "AMD Ryzen 7", memory: 32_000_000_000, free_disk: 100_000_000_000 }) }, <ThisPc />);
    expect(await screen.findByText("AMD Ryzen 7 · 32,0 GB de memória · 100,0 GB livres no disco")).toBeInTheDocument();
    expect(screen.getByRole("region", { name: "Este PC" })).toBeInTheDocument();
  });

  it("shows nothing when the PC cannot be read", async () => {
    renderWith({}, <ThisPc />);
    await act(async () => {});
    expect(screen.queryByRole("region", { name: "Este PC" })).not.toBeInTheDocument();
  });
});
