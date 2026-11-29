import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SetupWizard, WIZARD_LOGIN_POLL_MS } from "./SetupWizard";
import { createFeatureBus } from "../../api/featureEvents";
import { ShellContext } from "../../shell/context";
import { pickFolder } from "./pickFolder";
import { baseState, check, info, renderWith, report } from "./testkit";

vi.mock("./pickFolder", () => ({ pickFolder: vi.fn(async () => null) }));

const missing = (...ids: string[]) => ({ checks: ["git", "claude", "claude_login", "brain", "harness", "profile"].map((id) => check(id, !ids.includes(id))) });
const step = (title: string) => screen.getByText(title).closest("li")!;

afterEach(() => vi.useRealTimers());

describe("Configurar o Wisp", () => {
  it("lists the five steps, marking the ones the doctor already finds ready", async () => {
    renderWith({ "GET /api/settings/doctor": () => missing("brain", "harness", "profile") }, <SetupWizard state={baseState({ setup_finished: false })} onFinish={() => {}} />);
    await waitFor(() => expect(within(step("Git e Claude Code")).getByLabelText("done")).toBeInTheDocument());
    expect(within(step("Login no Claude")).getByLabelText("done")).toBeInTheDocument();
    expect(within(step("Seu cérebro")).getByLabelText("idle")).toBeInTheDocument();
  });

  it("a ready step's detalhes show the doctor check that proved it", async () => {
    renderWith({ "GET /api/settings/doctor": () => missing() }, <SetupWizard state={baseState()} onFinish={() => {}} />);
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("done")).toBeInTheDocument());
    await userEvent.click(within(step("Seu cérebro")).getByRole("button", { name: "detalhes" }));
    expect(screen.getByLabelText("Detalhes: Seu cérebro")).toHaveTextContent("$ wisp doctor --json --only brain (saída 0)");
    expect(screen.getByLabelText("Detalhes: Seu cérebro")).toHaveTextContent("brain: brain ok");
  });

  it("Começar runs only what is missing, in order, then finishes and offers Abrir o Wisp", async () => {
    const onFinish = vi.fn();
    const view = renderWith(
      {
        "GET /api/settings/doctor": () => missing("brain", "harness", "profile"),
        "POST /api/settings/setup/brain": () => report("brain", "done", "cérebro criado"),
        "POST /api/settings/setup/harness": () => report("harness", "done", "ferramentas instaladas"),
        "POST /api/settings/profile": () => report("profile", "done", "perfil pronto"),
        "POST /api/settings/setup/finish": () => ({ ok: true }),
        "GET /api/settings/telegram": () => ({ configured: false }),
      },
      <SetupWizard state={baseState({ setup_finished: false })} onFinish={onFinish} />,
    );
    await waitFor(() => expect(within(step("Login no Claude")).getByLabelText("done")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Abrir o Wisp" }));
    expect(onFinish).toHaveBeenCalled();
    const order = view.calls.filter((c) => c.method === "POST").map((c) => c.path);
    expect(order).toEqual(["/api/settings/setup/brain", "/api/settings/setup/harness", "/api/settings/profile", "/api/settings/setup/finish"]);
    expect(view.posts("/api/settings/profile")[0]?.body).toEqual({ name: "Wisp", user_name: "Bia" });
    expect(screen.getByRole("region", { name: "Telegram (opcional)" })).toBeInTheDocument();
  });

  it("each finished step's detalhes show what really ran", async () => {
    renderWith(
      { "GET /api/settings/doctor": () => missing("brain"), "POST /api/settings/setup/brain": () => report("brain", "done", "cérebro criado", { details: [{ command: "git init -b main", exit: 0, output: "Initialized" }, { command: "git add -- index.md", exit: 0, output: "" }] }), "POST /api/settings/setup/finish": () => ({ ok: true }), "GET /api/settings/telegram": () => ({ configured: false }) },
      <SetupWizard state={baseState()} onFinish={() => {}} />,
    );
    await waitFor(() => expect(within(step("Login no Claude")).getByLabelText("done")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("done")).toBeInTheDocument());
    expect(within(step("Seu cérebro")).getByText("Cérebro criado")).toBeInTheDocument();
    await userEvent.click(within(step("Seu cérebro")).getByRole("button", { name: "detalhes" }));
    expect(screen.getByLabelText("Detalhes: Seu cérebro")).toHaveTextContent("$ git init -b main (saída 0)");
    expect(screen.getByLabelText("Detalhes: Seu cérebro")).toHaveTextContent("Initialized");
    expect(screen.getByLabelText("Detalhes: Seu cérebro")).toHaveTextContent("$ git add -- index.md (saída 0)");
  });

  it("a failed step stops the run, shows its sentence and offers Tentar de novo", async () => {
    const view = renderWith(
      { "GET /api/settings/doctor": () => missing("git", "claude", "claude_login", "brain"), "POST /api/settings/setup/system": () => report("system", "failed", "não consegui instalar o Claude") },
      <SetupWizard state={baseState()} onFinish={() => {}} />,
    );
    await waitFor(() => expect(within(step("Seu perfil")).getByLabelText("done")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    expect(await screen.findByText("Não consegui instalar o Claude")).toBeInTheDocument();
    expect(within(step("Git e Claude Code")).getByLabelText("failed")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Tentar de novo" })).toBeInTheDocument();
    expect(view.posts("/api/settings/setup/brain")).toHaveLength(0);
  });

  it("Git waiting on the user (needs_user) halts there with the installer's message", async () => {
    renderWith(
      { "GET /api/settings/doctor": () => missing("git", "brain"), "POST /api/settings/setup/system": () => report("system", "needs_user", "Termine a instalação do Git na janela que abriu", { data: { waiting: "git" } }) },
      <SetupWizard state={baseState()} onFinish={() => {}} />,
    );
    await waitFor(() => expect(within(step("Seu perfil")).getByLabelText("done")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    expect(await screen.findByText("Termine a instalação do Git na janela que abriu")).toBeInTheDocument();
    expect(within(step("Git e Claude Code")).getByLabelText("needs_user")).toBeInTheDocument();
  });

  it("the profile step needs both names before Começar is allowed", async () => {
    renderWith({ "GET /api/settings/doctor": () => missing("profile") }, <SetupWizard state={baseState({ profile: { name: "Wisp", user: "", avatar: null } })} onFinish={() => {}} />);
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("done")).toBeInTheDocument());
    const start = screen.getByRole("button", { name: "Começar" });
    expect(start).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Como o Wisp chama você"), "Bia");
    expect(start).toBeEnabled();
  });

  it("the login step opens the console and finishes when the doctor sees the login", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    let loggedIn = false;
    const view = renderWith(
      {
        "GET /api/settings/doctor": () => (loggedIn ? missing() : missing("claude_login")),
        "POST /api/settings/setup/login": () => ({ ok: true, command: "claude auth login" }),
        "POST /api/settings/setup/finish": () => ({ ok: true }),
        "GET /api/settings/telegram": () => ({ configured: false }),
      },
      <SetupWizard state={baseState()} onFinish={() => {}} />,
    );
    await waitFor(() => expect(within(step("Git e Claude Code")).getByLabelText("done")).toBeInTheDocument());
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getByRole("button", { name: "Começar" }));
    await waitFor(() => expect(within(step("Login no Claude")).getByLabelText("running")).toBeInTheDocument());
    expect(view.posts("/api/settings/setup/login")[0]?.body).toEqual({ engine: "claude" });
    loggedIn = true;
    await act(async () => {
      await vi.advanceTimersByTimeAsync(WIZARD_LOGIN_POLL_MS + 50);
    });
    await waitFor(() => expect(within(step("Login no Claude")).getByLabelText("done")).toBeInTheDocument());
    expect(await screen.findByRole("button", { name: "Abrir o Wisp" })).toBeInTheDocument();
  });

  it("a login console that does not open fails the step with the sidecar's sentence", async () => {
    renderWith(
      { "GET /api/settings/doctor": () => missing("claude_login"), "POST /api/settings/setup/login": () => ({ ok: false, error: "O Claude não está instalado." }) },
      <SetupWizard state={baseState()} onFinish={() => {}} />,
    );
    await waitFor(() => expect(within(step("Git e Claude Code")).getByLabelText("done")).toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    expect(await screen.findByText("O Claude não está instalado.")).toBeInTheDocument();
  });

  it("Voltar is offered only when the wizard was opened on purpose", async () => {
    const onClose = vi.fn();
    renderWith({ "GET /api/settings/doctor": () => missing() }, <SetupWizard state={baseState()} onFinish={() => {}} onClose={onClose} />);
    await userEvent.click(screen.getByRole("button", { name: "Voltar" }));
    expect(onClose).toHaveBeenCalled();
  });
});

const ADA = { persona: "Ada", user: "Ana", language: "pt-BR" };
const found = (over: object = {}) => report("brain", "done", "cérebro examinado; nada foi alterado", { data: { path: "C:\\wisp\\notas", exists: true, is_git: true, has_head: true, manifest: null, ...over } });
const brainRoutes = (brainBody: (body: { path?: string; clone?: string; detect?: boolean } | undefined) => unknown, over: Record<string, () => unknown> = {}) => ({
  "GET /api/settings/doctor": () => missing("brain", "profile"),
  "POST /api/settings/setup/brain": brainBody as (body: unknown) => unknown,
  "POST /api/settings/profile": () => report("profile", "done", "perfil salvo"),
  "POST /api/settings/setup/finish": () => ({ ok: true }),
  "GET /api/settings/telegram": () => ({ configured: false }),
  ...over,
});
const pickMode = async (name: RegExp) => userEvent.click(await screen.findByRole("radio", { name }));

describe("Seu brain: de onde ele vem", () => {
  it("offers the three ways in, starting on a new brain in the default folder", async () => {
    renderWith(brainRoutes(() => found()), <SetupWizard state={baseState()} onFinish={() => {}} />);
    expect(await screen.findByRole("radio", { name: /Já tenho um brain neste computador/ })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("radio", { name: /Clonar do GitHub/ })).toHaveAttribute("aria-checked", "false");
    expect(screen.getByRole("radio", { name: /Começar um brain novo.*~\/Wisp\/brain/ })).toHaveAttribute("aria-checked", "true");
  });

  it("a folder with a manifest says who lives there, and Usar este brain connects exactly that folder", async () => {
    const view = renderWith(brainRoutes((body) => (body?.detect ? found({ manifest: ADA }) : report("brain", "skipped", "o cérebro já existe", { data: { manifest: ADA } }))), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Já tenho um brain/);
    await userEvent.type(screen.getByLabelText("Pasta do brain"), "C:\\wisp\\notas");
    await userEvent.click(screen.getByRole("button", { name: "Examinar" }));
    expect(await screen.findByText("Encontrei Ada, assistente de Ana")).toBeInTheDocument();
    expect(view.posts("/api/settings/setup/brain")[0]?.body).toEqual({ path: "C:\\wisp\\notas", detect: true });
    await userEvent.click(screen.getByRole("button", { name: "Usar este brain" }));
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("skipped")).toBeInTheDocument());
    expect(view.posts("/api/settings/setup/brain")[1]?.body).toEqual({ path: "C:\\wisp\\notas" });
    expect(screen.queryByRole("radio", { name: /Clonar do GitHub/ })).not.toBeInTheDocument();
    expect(screen.getByText("Persona do brain: Ada")).toBeInTheDocument();
  });

  it("a git folder without a manifest is a brain without a persona yet, and the profile form is asked", async () => {
    renderWith(brainRoutes((body) => (body?.detect ? found() : report("brain", "skipped", "o cérebro já existe", { data: { manifest: null } }))), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Já tenho um brain/);
    await userEvent.type(screen.getByLabelText("Pasta do brain"), "C:\\wisp\\notas");
    await userEvent.click(screen.getByRole("button", { name: "Examinar" }));
    expect(await screen.findByText("Brain encontrado (sem persona ainda)")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Usar este brain" }));
    expect(await screen.findByLabelText("Nome do seu Wisp")).toBeInTheDocument();
    expect(screen.getByText(/fica salvo no brain/)).toBeInTheDocument();
    expect(screen.queryByText(/Persona do brain/)).not.toBeInTheDocument();
  });

  it("a folder that does not exist offers to create the brain there", async () => {
    const view = renderWith(brainRoutes((body) => (body?.detect ? found({ exists: false, is_git: false, has_head: false }) : report("brain", "done", "cérebro criado"))), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Já tenho um brain/);
    await userEvent.type(screen.getByLabelText("Pasta do brain"), "C:\\wisp\\novo");
    await userEvent.click(screen.getByRole("button", { name: "Examinar" }));
    expect(await screen.findByText("Essa pasta ainda não existe")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Criar um brain aqui" }));
    await waitFor(() => expect(view.posts("/api/settings/setup/brain")).toHaveLength(2));
    expect(view.posts("/api/settings/setup/brain")[1]?.body).toEqual({ path: "C:\\wisp\\novo" });
  });

  it("the sidecar's refusal of a path shows inline and keeps the field", async () => {
    renderWith(brainRoutes(() => report("brain", "failed", "falta o Git")), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Já tenho um brain/);
    await userEvent.type(screen.getByLabelText("Pasta do brain"), "notas");
    await userEvent.click(screen.getByRole("button", { name: "Examinar" }));
    expect(await screen.findByText("Falta o Git")).toBeInTheDocument();
    expect(screen.getByLabelText("Pasta do brain")).toHaveValue("notas");
  });

  it("Escolher pasta… fills the brain folder field and clears the previous examination", async () => {
    vi.mocked(pickFolder).mockResolvedValueOnce("C:\\wisp\\escolhida");
    renderWith(brainRoutes(() => report("brain", "done", "ok")), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Já tenho um brain/);
    await userEvent.click(screen.getByRole("button", { name: "Escolher pasta…" }));
    await waitFor(() => expect(screen.getByLabelText("Pasta do brain")).toHaveValue("C:\\wisp\\escolhida"));
    expect(screen.getByRole("button", { name: "Examinar" })).toBeEnabled();
  });

  it("Escolher pasta… on a clone sets the destination, and the address no longer overwrites it", async () => {
    vi.mocked(pickFolder).mockResolvedValueOnce("D:\\Ana\\clone");
    renderWith(brainRoutes(() => report("brain", "done", "ok")), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Clonar do GitHub/);
    await userEvent.click(screen.getByRole("button", { name: "Escolher pasta…" }));
    await waitFor(() => expect(screen.getByLabelText("Pasta de destino")).toHaveValue("D:\\Ana\\clone"));
    await userEvent.type(screen.getByLabelText("Endereço do repositório"), "https://github.com/ada/notas.git");
    expect(screen.getByLabelText("Pasta de destino")).toHaveValue("D:\\Ana\\clone");
  });

  it("cloning proposes Documents\\<repo> from the address and sends both to the step", async () => {
    const view = renderWith(brainRoutes(() => report("brain", "done", "cérebro conectado", { data: { manifest: ADA } })), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Clonar do GitHub/);
    expect(screen.getByRole("button", { name: "Clonar" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Endereço do repositório"), "https://github.com/ada/notas.git");
    expect(screen.getByLabelText("Pasta de destino")).toHaveValue("~\\Documents\\notas");
    await userEvent.click(screen.getByRole("button", { name: "Clonar" }));
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("done")).toBeInTheDocument());
    expect(view.posts("/api/settings/setup/brain")[0]?.body).toEqual({ clone: "https://github.com/ada/notas.git", path: "~\\Documents\\notas" });
    expect(await screen.findByText("Persona do brain: Ada")).toBeInTheDocument();
  });

  it("a clone that fails on credentials shows the backend message and keeps the form", async () => {
    const message = "não consegui baixar o cérebro; confira o endereço e o acesso (repositório privado precisa de login ou chave SSH já configurados)";
    renderWith(brainRoutes(() => report("brain", "failed", message)), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Clonar do GitHub/);
    await userEvent.type(screen.getByLabelText("Endereço do repositório"), "git@github.com:ada/notas.git");
    await userEvent.click(screen.getByRole("button", { name: "Clonar" }));
    expect(await screen.findByText(/^Não consegui baixar o cérebro; confira o endereço e o acesso/)).toBeInTheDocument();
    expect(screen.getByLabelText("Endereço do repositório")).toHaveValue("git@github.com:ada/notas.git");
    expect(screen.getByLabelText("Pasta de destino")).toHaveValue("~\\Documents\\notas");
    expect(within(step("Seu cérebro")).getByLabelText("idle")).toBeInTheDocument();
  });

  it("a new brain keeps today's behaviour: Começar runs the step with no path or clone", async () => {
    const view = renderWith(brainRoutes(() => report("brain", "done", "cérebro criado")), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await userEvent.click(await screen.findByRole("button", { name: "Começar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Abrir o Wisp" }));
    expect(view.posts("/api/settings/setup/brain")).toHaveLength(1);
    expect(view.posts("/api/settings/setup/brain")[0]?.body).toEqual({});
  });

  it("Começar waits for a brain while a folder or a clone is still being chosen", async () => {
    renderWith(brainRoutes(() => found()), <SetupWizard state={baseState()} onFinish={() => {}} />);
    await pickMode(/Já tenho um brain/);
    expect(screen.getByRole("button", { name: "Começar" })).toBeDisabled();
    await pickMode(/Começar um brain novo/);
    expect(screen.getByRole("button", { name: "Começar" })).toBeEnabled();
  });

  it("a finished brain can be changed again with Trocar o brain, and Cancelar closes the choice", async () => {
    const view = renderWith(brainRoutes(() => report("brain", "done", "cérebro criado"), { "GET /api/settings/doctor": () => missing() }), <SetupWizard state={baseState()} onFinish={() => {}} onClose={() => {}} />);
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("done")).toBeInTheDocument());
    expect(screen.queryByRole("radio", { name: /Clonar do GitHub/ })).not.toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Trocar o brain" }));
    expect(screen.getByRole("radio", { name: /Clonar do GitHub/ })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Criar o brain aqui" }));
    await waitFor(() => expect(view.posts("/api/settings/setup/brain")).toHaveLength(1));
    await waitFor(() => expect(screen.queryByRole("radio", { name: /Clonar do GitHub/ })).not.toBeInTheDocument());
    await userEvent.click(screen.getByRole("button", { name: "Trocar o brain" }));
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.queryByRole("radio", { name: /Clonar do GitHub/ })).not.toBeInTheDocument();
  });
});

describe("Seu perfil com a persona do brain", () => {
  const withManifest = () => renderWith(brainRoutes((body) => (body?.detect ? found({ manifest: ADA }) : report("brain")), { "GET /api/settings/doctor": () => missing("profile") }), <SetupWizard state={baseState()} onFinish={() => {}} />);

  it("shows the persona the brain declares and sends no name when the user takes it", async () => {
    const view = withManifest();
    expect(await screen.findByText("Persona do brain: Ada")).toBeInTheDocument();
    expect(screen.getByText("Assistente de Ana")).toBeInTheDocument();
    expect(screen.queryByLabelText("Nome do seu Wisp")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Começar" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Usar Ada" }));
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Abrir o Wisp" }));
    expect(view.posts("/api/settings/profile")[0]?.body).toEqual({});
  });

  it("Mudar reveals the form and sends the typed names instead", async () => {
    const view = withManifest();
    await userEvent.click(await screen.findByRole("button", { name: "Mudar" }));
    await userEvent.clear(screen.getByLabelText("Nome do seu Wisp"));
    await userEvent.type(screen.getByLabelText("Nome do seu Wisp"), "Lia");
    expect(screen.getByText(/fica salvo no brain/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Abrir o Wisp" }));
    expect(view.posts("/api/settings/profile")[0]?.body).toEqual({ name: "Lia", user_name: "Bia" });
  });

  it("without a manifest the form is there from the start, with the note that it is saved in the brain", async () => {
    renderWith(brainRoutes(() => found(), { "GET /api/settings/doctor": () => missing("profile") }), <SetupWizard state={baseState()} onFinish={() => {}} />);
    expect(await screen.findByLabelText("Nome do seu Wisp")).toBeInTheDocument();
    expect(screen.getByText("Isso fica salvo no brain, e os seus outros computadores herdam o nome e a persona.")).toBeInTheDocument();
    expect(screen.queryByText(/Persona do brain/)).not.toBeInTheDocument();
  });
});

describe("Seu perfil quando o brain não diz o seu nome", () => {
  it("asks for the user's name inline and sends only user_name, so the persona stays the brain's", async () => {
    const view = renderWith(
      brainRoutes((body) => (body?.detect ? found({ manifest: { persona: "Ada" } }) : report("brain")), { "GET /api/settings/doctor": () => missing("profile") }),
      <SetupWizard state={baseState({ profile: { name: "Wisp", user: "", avatar: null } })} onFinish={() => {}} />,
    );
    expect(await screen.findByText("Persona do brain: Ada")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Usar Ada" }));
    expect(screen.queryByLabelText("Nome do seu Wisp")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Começar" })).toBeDisabled();
    await userEvent.type(screen.getByLabelText("Seu nome"), "Rita");
    await userEvent.click(screen.getByRole("button", { name: "Começar" }));
    await userEvent.click(await screen.findByRole("button", { name: "Abrir o Wisp" }));
    expect(view.posts("/api/settings/profile")[0]?.body).toEqual({ user_name: "Rita" });
  });
});

describe("erros 400 do sidecar", () => {
  const renderRefusing = (body: string) => {
    const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input)).pathname;
      if (init?.method === "POST" && path === "/api/settings/setup/brain") return new Response(body, { status: 400 });
      return new Response(JSON.stringify(path.endsWith("/doctor") ? missing("brain", "profile") : {}), { status: 200 });
    }) as typeof fetch;
    return render(
      <ShellContext.Provider value={{ info, session: null as never, draft: "", setDraft: () => {}, focusComposer: false, navigate: () => {}, bus: createFeatureBus(), fetchImpl: impl }}>
        <SetupWizard state={baseState()} onFinish={() => {}} />
      </ShellContext.Provider>,
    );
  };

  it("shows the sidecar's own reason for a refused address", async () => {
    renderRefusing(JSON.stringify({ error: "endereço do repositório não aceito; use https://, ssh:// ou git@servidor:caminho" }));
    await pickMode(/Clonar do GitHub/);
    await userEvent.type(screen.getByLabelText("Endereço do repositório"), "ftp://x.test/b.git");
    await userEvent.click(screen.getByRole("button", { name: "Clonar" }));
    expect(await screen.findByText("Endereço do repositório não aceito; use https://, ssh:// ou git@servidor:caminho")).toBeInTheDocument();
  });

  it("falls back to the generic hint when the 400 has no sentence", async () => {
    renderRefusing("");
    await pickMode(/Já tenho um brain/);
    await userEvent.type(screen.getByLabelText("Pasta do brain"), "notas");
    await userEvent.click(screen.getByRole("button", { name: "Examinar" }));
    expect(await screen.findByText(/^Confira a pasta: use um caminho completo/)).toBeInTheDocument();
  });
});

type BrainBody = { path?: string; clone?: string; detect?: boolean } | undefined;

function renderGated(doctor: () => unknown, brain: (body: BrainBody) => unknown | Promise<unknown>) {
  const bodies: BrainBody[] = [];
  const impl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input)).pathname;
    const body = init?.body ? (JSON.parse(String(init.body)) as BrainBody) : undefined;
    if (init?.method === "POST" && path === "/api/settings/setup/brain") {
      bodies.push(body);
      return new Response(JSON.stringify(await brain(body)), { status: 200 });
    }
    return new Response(JSON.stringify(path.endsWith("/doctor") ? doctor() : {}), { status: 200 });
  }) as typeof fetch;
  const view = render(
    <ShellContext.Provider value={{ info, session: null as never, draft: "", setDraft: () => {}, focusComposer: false, navigate: () => {}, bus: createFeatureBus(), fetchImpl: impl }}>
      <SetupWizard state={baseState()} onFinish={() => {}} onClose={() => {}} />
    </ShellContext.Provider>,
  );
  return { ...view, bodies };
}

describe("corridas do brain", () => {
  it("Usar este brain posts the folder that was examined, and the field is locked while the answer is on its way", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const view = renderGated(
      () => missing("brain", "profile"),
      async (body) => {
        if (!body?.detect) return report("brain", "done", "cérebro conectado", { data: { manifest: ADA } });
        await gate;
        return found({ manifest: ADA });
      },
    );
    await pickMode(/Já tenho um brain/);
    await userEvent.type(screen.getByLabelText("Pasta do brain"), "  C:\\wisp\\notas  ");
    await userEvent.click(screen.getByRole("button", { name: "Examinar" }));
    await waitFor(() => expect(screen.getByLabelText("Pasta do brain")).toBeDisabled());
    release();
    await userEvent.click(await screen.findByRole("button", { name: "Usar este brain" }));
    await waitFor(() => expect(view.bodies).toHaveLength(2));
    expect(view.bodies[1]).toEqual({ path: "C:\\wisp\\notas" });
  });

  it("a detect that was already running when the user took a brain does not rewrite the persona", async () => {
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    renderGated(
      () => missing("profile"),
      async (body) => {
        if (!body?.detect) return report("brain", "done", "cérebro criado", { data: { manifest: { persona: "Grace", user: "Ana" } } });
        await gate;
        return found({ manifest: ADA });
      },
    );
    await userEvent.click(await screen.findByRole("button", { name: "Trocar o brain" }));
    await userEvent.click(screen.getByRole("button", { name: "Criar o brain aqui" }));
    expect(await screen.findByText("Persona do brain: Grace")).toBeInTheDocument();
    release();
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(screen.getByText("Persona do brain: Grace")).toBeInTheDocument();
    expect(screen.queryByText("Persona do brain: Ada")).not.toBeInTheDocument();
  });

  it("Começar stays disabled while Trocar o brain is open on a folder or a clone with nothing picked", async () => {
    renderGated(() => missing(), () => found());
    await userEvent.click(await screen.findByRole("button", { name: "Trocar o brain" }));
    await pickMode(/Clonar do GitHub/);
    expect(screen.getByRole("button", { name: "Começar" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "Cancelar" }));
    expect(screen.getByRole("button", { name: "Começar" })).toBeEnabled();
  });

  it("a brain step answer with no data at all does not break the wizard", async () => {
    renderGated(() => missing("brain", "profile"), () => ({ step: "brain", status: "done", summary: "cérebro criado", details: [] }));
    await userEvent.click(await screen.findByRole("button", { name: "Começar" }));
    await waitFor(() => expect(within(step("Seu cérebro")).getByLabelText("done")).toBeInTheDocument());
  });
});
