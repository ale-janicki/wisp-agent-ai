import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { TabCard } from "../../shell/TabCard";
import { AlertIcon, CheckIcon, CircleIcon, CloseIcon, GearIcon, SpinnerIcon } from "../../shell/icons";
import { ApiError } from "../../api/client";
import { Button, Detail, Divider, Group, InlineError, Radio, Row, TextInput, sentence } from "./ui";
import { pickFolder } from "./pickFolder";
import { useSettingsApi } from "./hooks";
import { TelegramGroup } from "./GeneralPane";
import type { Detail as StepDetail, DoctorReport, Report, SettingsState } from "./types";
import styles from "./Settings.module.css";

export const WIZARD_LOGIN_POLL_MS = 3000;
export const WIZARD_LOGIN_TIMEOUT_MS = 10 * 60 * 1000;

export type StepId = "system" | "login" | "brain" | "harness" | "profile";
type Phase = "idle" | "running" | "done" | "skipped" | "needs_user" | "failed";
type Step = { phase: Phase; summary: string; details: StepDetail[] };

const ORDER: StepId[] = ["system", "login", "brain", "harness", "profile"];
const TITLES: Record<StepId, string> = {
  system: "Git e Claude Code",
  login: "Login no Claude",
  brain: "Seu cérebro",
  harness: "As ferramentas do Claude",
  profile: "Seu perfil",
};
const RUNNING: Record<StepId, string> = {
  system: "Conferindo o PC e instalando o que falta",
  login: "Esperando o login no terminal",
  brain: "Criando o seu cérebro",
  harness: "Instalando as ferramentas",
  profile: "Montando o seu perfil",
};
const DOCTOR_CHECKS: Record<StepId, string[]> = { system: ["git", "claude"], login: ["claude_login"], brain: ["brain"], harness: ["harness"], profile: ["profile"] };
const ICON: Record<Phase, ReactNode> = {
  idle: <CircleIcon size={14} />,
  running: <SpinnerIcon size={14} />,
  done: <CheckIcon size={14} />,
  skipped: <CheckIcon size={14} />,
  needs_user: <AlertIcon size={14} />,
  failed: <CloseIcon size={14} />,
};
const TONE: Record<Phase, string | undefined> = { idle: styles.dim, running: styles.wait, done: styles.ok, skipped: styles.ok, needs_user: styles.wait, failed: styles.bad };

export type BrainMode = "new" | "existing" | "clone";
type Manifest = { persona?: string; user?: string; language?: string };
type Found = { path: string; exists: boolean; is_git: boolean; has_head: boolean; manifest: Manifest | null };
type ProfileMode = "ask" | "manifest" | "custom";

const BAD_PATH = "Confira a pasta: use um caminho completo, como C:\\Users\\você\\brain.";
const BAD_URL = "Confira o endereço: use https://, ssh:// ou git@servidor:caminho.";
const NO_ANSWER = "Não consegui falar com o Wisp. Tente de novo.";

const manifestOf = (report: Report): Manifest | null => {
  const found = (report.data as unknown as { manifest?: Manifest | null } | undefined)?.manifest;
  return found && typeof found === "object" ? found : null;
};
const cloneFolder = (url: string): string => {
  const last = url.trim().replace(/[\\/]+$/, "").replace(/\.git$/, "").split(/[\\/:]/).pop() ?? "";
  return `~\\Documents\\${last || "brain"}`;
};

const idle = (): Step => ({ phase: "idle", summary: "", details: [] });
const blank = (): Record<StepId, Step> => ({ system: idle(), login: idle(), brain: idle(), harness: idle(), profile: idle() });
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type Props = { state: SettingsState; onFinish: () => void; onClose?: () => void };

export function SetupWizard({ state, onFinish, onClose }: Props) {
  const api = useSettingsApi();
  const [steps, setSteps] = useState(blank);
  const [running, setRunning] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const [name, setName] = useState(state.profile.name);
  const [user, setUser] = useState(state.profile.user);
  const [open, setOpen] = useState<StepId | null>(null);
  const [allDone, setAllDone] = useState(false);
  const [brainMode, setBrainMode] = useState<BrainMode>("new");
  const [changingBrain, setChangingBrain] = useState(false);
  const [brainPicked, setBrainPicked] = useState(false);
  const [picking, setPicking] = useState(false);
  const [manifest, setManifest] = useState<Manifest | null | undefined>(undefined);
  const [profileMode, setProfileMode] = useState<ProfileMode>("ask");
  const live = useRef(true);
  const chosen = useRef(false);
  useEffect(() => () => void (live.current = false), []);

  const patch = useCallback((id: StepId, next: Partial<Step>) => live.current && setSteps((s) => ({ ...s, [id]: { ...s[id], ...next } })), []);

  const readiness = useCallback(async (): Promise<Record<StepId, boolean>> => {
    const report = await api.get<DoctorReport>("/doctor", { only: "git,claude,claude_login,brain,harness,profile" });
    const ok = (id: string) => report.checks.find((c) => c.id === id)?.ok === true;
    const ready = Object.fromEntries(ORDER.map((id) => [id, DOCTOR_CHECKS[id].every(ok)])) as Record<StepId, boolean>;
    for (const id of ORDER) {
      if (!ready[id]) continue;
      const checks = report.checks.filter((c) => DOCTOR_CHECKS[id].includes(c.id));
      patch(id, { phase: "done", summary: checks.map((c) => sentence(c.summary)).join(" · "), details: [{ command: `wisp doctor --json --only ${DOCTOR_CHECKS[id].join(",")}`, exit: 0, output: checks.map((c) => `${c.id}: ${c.summary}`).join("\n") }] });
    }
    return ready;
  }, [api, patch]);

  useEffect(() => {
    void readiness().catch(() => {});
  }, [readiness]);

  const runReport = async (id: StepId, call: () => Promise<Report>): Promise<boolean> => {
    patch(id, { phase: "running", summary: RUNNING[id] });
    let report: Report;
    try {
      report = await call();
    } catch {
      patch(id, { phase: "failed", summary: "Não consegui rodar o comando do Wisp.", details: [] });
      return false;
    }
    patch(id, { phase: report.status, summary: sentence(report.summary), details: report.details });
    if (id === "brain" && live.current) {
      chosen.current = true;
      setManifest(manifestOf(report));
    }
    return report.status === "done" || report.status === "skipped";
  };

  const login = async (): Promise<boolean> => {
    patch("login", { phase: "running", summary: RUNNING.login, details: [] });
    const opened = await api.post<{ ok: boolean; error?: string; command?: string }>("/setup/login", { engine: "claude" }).catch(() => null);
    if (!opened?.ok) {
      patch("login", { phase: "failed", summary: opened?.error ?? "Não consegui abrir o terminal do login.", details: [] });
      return false;
    }
    const details = [{ command: opened.command ?? "claude auth login", exit: 0, output: "terminal aberto; o Wisp confere o login a cada poucos segundos" }];
    patch("login", { details });
    const until = Date.now() + WIZARD_LOGIN_TIMEOUT_MS;
    while (live.current && Date.now() < until) {
      await sleep(WIZARD_LOGIN_POLL_MS);
      const report = await api.get<DoctorReport>("/doctor", { only: "claude_login" }).catch(() => null);
      if (report?.checks.find((c) => c.id === "claude_login")?.ok) {
        patch("login", { phase: "done", summary: "Você está dentro do Claude", details });
        return true;
      }
    }
    patch("login", { phase: "failed", summary: "O login não apareceu em 10 minutos. Conecte de novo quando quiser.", details });
    return false;
  };

  const brainPhase = steps.brain.phase;
  const brainReady = brainPhase === "done" || brainPhase === "skipped";
  const needsProfile = steps.profile.phase !== "done" && steps.profile.phase !== "skipped";
  const persona = manifest?.persona?.trim() || null;
  const detected = useRef(false);

  useEffect(() => {
    if (!brainReady || !needsProfile || manifest !== undefined || detected.current || !state.paths.brain) return;
    detected.current = true;
    api
      .post<Report>("/setup/brain", { path: state.paths.brain, detect: true })
      .then((report) => live.current && !chosen.current && setManifest((report.data as unknown as Found | undefined)?.manifest ?? null))
      .catch(() => live.current && !chosen.current && setManifest(null));
  }, [api, brainReady, needsProfile, manifest, state.paths.brain]);

  useEffect(() => setProfileMode("ask"), [persona]);

  const inspect = async (path: string): Promise<Found | string> => {
    try {
      const report = await api.post<Report>("/setup/brain", { path, detect: true });
      return report.status === "failed" ? sentence(report.summary) : (report.data as unknown as Found);
    } catch (e) {
      return e instanceof ApiError && e.status === 400 ? (e.detail ? sentence(e.detail) : BAD_PATH) : NO_ANSWER;
    }
  };

  /** Runs the brain step on the user's choice; the error sentence comes back so the form stays as it was. */
  const pickBrain = async (body: { path?: string; clone?: string }): Promise<string | null> => {
    setPicking(true);
    try {
      const report = await api.post<Report>("/setup/brain", body);
      if (report.status === "failed" || report.status === "needs_user") return sentence(report.summary);
      patch("brain", { phase: report.status, summary: sentence(report.summary), details: report.details });
      setManifest(manifestOf(report));
      chosen.current = true;
      setBrainPicked(true);
      setChangingBrain(false);
      return null;
    } catch (e) {
      return e instanceof ApiError && e.status === 400 ? (e.detail ? sentence(e.detail) : body.clone ? BAD_URL : BAD_PATH) : NO_ANSWER;
    } finally {
      if (live.current) setPicking(false);
    }
  };

  const start = async () => {
    if (running) return;
    setRunning(true);
    setProblem(null);
    setAllDone(false);
    try {
      const ready = await readiness();
      for (const id of ORDER) {
        if (ready[id] || (id === "brain" && brainPicked)) continue;
        let ok: boolean;
        if (id === "login") ok = await login();
        else if (id === "profile") ok = await runReport(id, () => api.post<Report>("/profile", persona && profileMode !== "custom" ? (manifest?.user ? {} : { user_name: user.trim() }) : { name, user_name: user }));
        else ok = await runReport(id, () => api.post<Report>(`/setup/${id}`));
        if (!ok) {
          setProblem(id === "system" ? "Termine o que o instalador pediu e toque em Tentar de novo." : "Este passo não terminou. Toque em Tentar de novo.");
          return;
        }
      }
      await api.post("/setup/finish");
      setAllDone(true);
    } catch {
      setProblem("Não consegui falar com o Wisp. Tente de novo.");
    } finally {
      if (live.current) setRunning(false);
    }
  };

  const failed = ORDER.some((id) => steps[id].phase === "failed" || steps[id].phase === "needs_user");
  const profileOk = !needsProfile || (persona && profileMode !== "custom" ? profileMode === "manifest" && (!!manifest?.user || user.trim() !== "") :name.trim() !== "" && user.trim() !== "");
  const brainOk = (brainReady && !changingBrain) || brainMode === "new";
  const canStart = !running && !picking && brainOk && profileOk;
  const showBrain = !brainReady || changingBrain;

  return (
    <TabCard title="Configurar o Wisp" icon={GearIcon}>
      <div className={styles.scroll}>
        <Group title="O que o Wisp confere" caption="Cada passo mostra o que realmente rodou em “detalhes”. Começar só refaz o que faltar.">
          <ol className={styles.steps}>
            {ORDER.map((id) => (
              <li key={id} className={styles.step}>
                <div className={styles.stepHead}>
                  <span className={`${styles.stepIcon} ${TONE[steps[id].phase]}`} aria-label={steps[id].phase}>{ICON[steps[id].phase]}</span>
                  <span className={styles.title}>{TITLES[id]}</span>
                  <span style={{ flex: 1 }} />
                  {id === "brain" && brainReady && !changingBrain && !running && <Button onClick={() => setChangingBrain(true)}>Trocar o brain</Button>}
                  {steps[id].details.length > 0 && <Button onClick={() => setOpen(open === id ? null : id)}>{open === id ? "ocultar detalhes" : "detalhes"}</Button>}
                </div>
                {steps[id].summary && <span className={steps[id].phase === "failed" ? styles.error : styles.detail}>{steps[id].summary}</span>}
                {open === id && (
                  <pre className={styles.log} aria-label={`Detalhes: ${TITLES[id]}`}>
                    {steps[id].details.map((d) => `$ ${d.command}  (saída ${d.exit})${d.output ? `\n${d.output}` : ""}`).join("\n\n")}
                  </pre>
                )}
              </li>
            ))}
          </ol>
        </Group>
        {showBrain && (
          <BrainChoice
            mode={brainMode}
            onMode={setBrainMode}
            defaultBrain={state.paths.brain_default}
            disabled={running || picking}
            changing={changingBrain}
            onCancel={() => setChangingBrain(false)}
            inspect={inspect}
            pick={pickBrain}
          />
        )}
        {needsProfile && (
          <Group title="Seu perfil" caption={persona ? "O brain já diz quem é o seu Wisp." : "O nome do seu Wisp e como ele chama você."}>
            {persona && (
              <Row title={`Persona do brain: ${persona}`} detail={profileMode === "manifest" ? `Vou usar ${persona}.` : manifest?.user ? `Assistente de ${manifest.user}` : null}>
                {profileMode === "ask" && <Button kind="accent" onClick={() => setProfileMode("manifest")}>{`Usar ${persona}`}</Button>}
                {profileMode === "custom" && <Button onClick={() => setProfileMode("manifest")}>{`Usar ${persona}`}</Button>}
                {profileMode !== "custom" && <Button onClick={() => setProfileMode("custom")}>Mudar</Button>}
              </Row>
            )}
            {persona && profileMode === "manifest" && !manifest?.user && (
              <>
                <Divider />
                <Row title="Seu nome" detail="O brain não diz como o Wisp chama você."><TextInput aria-label="Seu nome" value={user} onChange={(e) => setUser(e.target.value)} /></Row>
              </>
            )}
            {(!persona || profileMode === "custom") && (
              <>
                {persona && <Divider />}
                <Row title="Nome do seu Wisp"><TextInput aria-label="Nome do seu Wisp" value={name} onChange={(e) => setName(e.target.value)} /></Row>
                <Divider />
                <Row title="Como o Wisp chama você"><TextInput aria-label="Como o Wisp chama você" value={user} onChange={(e) => setUser(e.target.value)} /></Row>
                <Detail text="Isso fica salvo no brain, e os seus outros computadores herdam o nome e a persona." />
              </>
            )}
          </Group>
        )}
        {allDone && <Detail text="Tudo pronto." />}
        {allDone && <TelegramGroup optional />}
        {problem && <InlineError text={problem} />}
        <div className={styles.controls}>
          {onClose && !running && <Button onClick={onClose}>Voltar</Button>}
          {allDone ? (
            <Button kind="accent" onClick={onFinish}>Abrir o Wisp</Button>
          ) : (
            <Button kind="accent" disabled={!canStart} onClick={() => void start()}>
              {failed ? "Tentar de novo" : "Começar"}
            </Button>
          )}
        </div>
      </div>
    </TabCard>
  );
}

type ChoiceProps = {
  mode: BrainMode;
  onMode: (mode: BrainMode) => void;
  defaultBrain: string;
  disabled: boolean;
  changing: boolean;
  onCancel: () => void;
  inspect: (path: string) => Promise<Found | string>;
  pick: (body: { path?: string; clone?: string }) => Promise<string | null>;
};

function BrainChoice({ mode, onMode, defaultBrain, disabled, changing, onCancel, inspect, pick }: ChoiceProps) {
  const [path, setPath] = useState("");
  const [found, setFound] = useState<(Found & { asked: string }) | null>(null);
  const typed = useRef("");
  const [url, setUrl] = useState("");
  const [dest, setDest] = useState("");
  const [destTouched, setDestTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const guard = async (job: () => Promise<string | null>) => {
    setBusy(true);
    setError(null);
    try {
      setError(await job());
    } finally {
      setBusy(false);
    }
  };
  const examine = () =>
    guard(async () => {
      const asked = path.trim();
      const answer = await inspect(asked);
      if (typed.current !== asked) return null; // the field changed while the answer was on its way
      if (typeof answer === "string") return answer;
      setFound({ ...answer, asked });
      return null;
    });
  const choosePath = async () => {
    const chosen = await pickFolder("Pasta do brain");
    if (!chosen) return;
    setPath(chosen);
    typed.current = chosen.trim();
    setFound(null);
    setError(null);
  };
  const chooseDest = async () => {
    const chosen = await pickFolder("Pasta de destino do clone");
    if (!chosen) return;
    setDest(chosen);
    setDestTouched(true);
  };
  const editUrl = (value: string) => {
    setUrl(value);
    if (!destTouched) setDest(value.trim() ? cloneFolder(value) : "");
  };
  const locked = disabled || busy;
  const declared = found?.manifest?.persona ? found.manifest : null;
  const usable = !!found?.manifest || found?.is_git === true;

  return (
    <Group title="Seu brain" caption="É a pasta onde o Wisp guarda as suas notas e a memória dele. Escolha de onde ele vem.">
      <Radio selected={mode === "existing"} title="Já tenho um brain neste computador" detail="Aponte a pasta e o Wisp reconhece o que já existe." disabled={locked} onSelect={() => onMode("existing")} />
      <Radio selected={mode === "clone"} title="Clonar do GitHub" detail="Baixa o seu brain de um repositório para este computador." disabled={locked} onSelect={() => onMode("clone")} />
      <Radio selected={mode === "new"} title="Começar um brain novo" detail={`O Wisp cria um brain novo em ${defaultBrain}.`} disabled={locked} onSelect={() => onMode("new")} />
      <Divider />
      {mode === "existing" && (
        <>
          <Row title="Pasta do brain" detail="Cole o caminho completo da pasta.">
            <TextInput aria-label="Pasta do brain" placeholder="C:\wisp\brain" value={path} disabled={locked} onChange={(e) => { setPath(e.target.value); typed.current = e.target.value.trim(); setFound(null); setError(null); }} />
            <Button disabled={locked} onClick={() => void choosePath()}>Escolher pasta…</Button>
            <Button disabled={locked || !path.trim()} onClick={() => void examine()}>Examinar</Button>
          </Row>
          {found && (
            <Row
              title={declared ? `Encontrei ${declared.persona}${declared.user ? `, assistente de ${declared.user}` : ""}` : found.is_git ? "Brain encontrado (sem persona ainda)" : found.exists ? "Não achei um brain nesta pasta" : "Essa pasta ainda não existe"}
              detail={usable ? found.path : "O Wisp pode criar um brain novo aqui."}
            >
              <Button kind="accent" disabled={locked} onClick={() => void guard(() => pick({ path: found.asked }))}>
                {usable ? "Usar este brain" : "Criar um brain aqui"}
              </Button>
            </Row>
          )}
        </>
      )}
      {mode === "clone" && (
        <>
          <Row title="Endereço do repositório" detail="Repositório privado precisa de login ou chave SSH já configurados neste computador.">
            <TextInput aria-label="Endereço do repositório" placeholder="https://github.com/ada/brain.git" value={url} onChange={(e) => editUrl(e.target.value)} />
          </Row>
          <Divider />
          <Row title="Pasta de destino" detail="Precisa estar vazia ou ainda não existir.">
            <TextInput aria-label="Pasta de destino" value={dest} onChange={(e) => { setDest(e.target.value); setDestTouched(true); }} />
            <Button disabled={locked} onClick={() => void chooseDest()}>Escolher pasta…</Button>
            <Button kind="accent" disabled={locked || !url.trim() || !dest.trim()} onClick={() => void guard(() => pick({ clone: url.trim(), path: dest.trim() }))}>Clonar</Button>
          </Row>
        </>
      )}
      {mode === "new" && changing && (
        <Row title="Brain novo" detail={defaultBrain}>
          <Button kind="accent" disabled={locked} onClick={() => void guard(() => pick({}))}>Criar o brain aqui</Button>
        </Row>
      )}
      {error && <InlineError text={error} />}
      {changing && (
        <div className={styles.controls}>
          <Button disabled={locked} onClick={onCancel}>Cancelar</Button>
        </div>
      )}
    </Group>
  );
}
