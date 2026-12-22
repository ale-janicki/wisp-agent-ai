import { useEffect, useState } from "react";
import { appVersion } from "../../appVersion";
import { Button, Detail, Divider, Group, InlineError, Row, ToggleRow } from "./ui";
import { applyUpdate, openNotices } from "../../shell/bridge";
import { useFeatureApi } from "../../shell/context";
import { flushForQuit } from "../../shell/quitFlush";
import { useAction, useSettingsApi } from "./hooks";
import type { SettingsState, UpdateInfo } from "./types";

const REPO_URL = "https://github.com/ale-janicki/wisp-agent-ai";

type Check = { ok: boolean; error?: string; available?: UpdateInfo | null };

export function AboutPane({ state }: { state: SettingsState }) {
  const api = useSettingsApi();
  const action = useAction();
  const meetings = useFeatureApi("meetings");
  const [voiceCredit, setVoiceCredit] = useState<string | null>(null);

  // The credit the voice models owe their authors: the text the sidecar gives the meetings model card. Absent until it answers.
  useEffect(() => {
    let live = true;
    meetings
      .get<{ attribution?: string }>("/models")
      .then((got) => live && setVoiceCredit(got.attribution || null))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [meetings]);
  const [version, setVersion] = useState(state.version);
  const [update, setUpdate] = useState<UpdateInfo | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [auto, setAuto] = useState(() => localStorage.getItem("wisp.updates.auto") !== "off");

  const check = async (version: string) => {
    setMessage(null);
    const result = await action.run("check", () => api.get<Check>("/updates/check", { current: version }), "Não consegui verificar as atualizações. Tente de novo.");
    if (!result) return;
    if (!result.ok) return action.fail("check", result.error ?? "Não consegui verificar as atualizações. Tente de novo.");
    setUpdate(result.available ?? null);
    if (!result.available) setMessage("Você está na versão mais nova.");
  };

  useEffect(() => {
    let live = true;
    void appVersion(state.version).then((v) => {
      if (!live) return;
      setVersion(v);
      if (auto) void check(v);
    });
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const install = async () => {
    const saved = await action.run(
      "install",
      () => api.post<{ ok: boolean; run?: boolean; update_id?: string; error?: string }>("/updates/install"),
      "Não consegui baixar a atualização.",
    );
    if (!saved) return;
    if (!saved.ok) return action.fail("install", saved.error ?? "Não consegui baixar a atualização.");
    if (!saved.run) return setMessage("Baixei o instalador, mas esta versão não publicou o código de verificação (sha256), então não abri. A pasta abriu para você decidir.");
    if (!saved.update_id) return action.fail("install", "Não consegui instalar a atualização.");
    // Like Sparkle: the app finishes what it was writing, quits, installs silently and opens again by itself.
    setMessage("Instalando a atualização… o Wisp fecha e abre de novo sozinho.");
    await flushForQuit();
    try {
      await applyUpdate(saved.update_id);
    } catch (error) {
      setMessage(null);
      action.fail("install", typeof error === "string" ? error : "Não consegui instalar a atualização.");
    }
  };
  const open = (url: string) => void api.post("/open", { url }).catch(() => {});
  // The licence texts ship inside the installer; the README section is only the fallback where there is no installer.
  const showNotices = () =>
    void openNotices()
      .then((opened) => opened || open(`${REPO_URL}/blob/main/README.md#third-party-software`))
      .catch(() => open(`${REPO_URL}/blob/main/README.md#third-party-software`));

  return (
    <>
      <Group title="Atualizações">
        <Row title={`Versão ${version}`} detail={message ?? (update ? `A ${update.version} já está disponível.` : null)}>
          {update ? (
            <>
              {update.notes_url && <Button onClick={() => open(update.notes_url!)}>Ver novidades</Button>}
              <Button kind="accent" disabled={action.busy === "install" || !update.asset} onClick={() => void install()}>
                {action.busy === "install" ? "Baixando…" : update.verified ? "Baixar e instalar" : "Baixar"}
              </Button>
            </>
          ) : (
            <Button disabled={action.busy === "check"} onClick={() => void check(version)}>
              Verificar agora
            </Button>
          )}
        </Row>
        {action.error && <InlineError text={action.error.text} />}
        <Divider />
        <ToggleRow
          title="Verificar automaticamente"
          on={auto}
          onChange={(on) => {
            localStorage.setItem("wisp.updates.auto", on ? "on" : "off");
            setAuto(on);
          }}
        />
        <Detail text="No Windows as atualizações são as versões de teste (windows-v…) do GitHub; o Wisp baixa, confere o código de verificação e instala sozinho, reiniciando em seguida." />
      </Group>
      <Group title="Wisp">
        <Row title="Código" detail="github.com/ale-janicki/wisp-agent-ai">
          <Button onClick={() => open(REPO_URL)}>Abrir no GitHub</Button>
        </Row>
        <Divider />
        <Row title="Licença" detail="Software livre: você pode usar, estudar, mudar e redistribuir.">
          <span>GPL-3.0</span>
        </Row>
        <Divider />
        {voiceCredit && (
          <>
            <Row title="Modelo de voz" detail={voiceCredit} />
            <Divider />
          </>
        )}
        <Row title="Avisos de terceiros" detail="Os componentes de terceiros que vêm dentro do Wisp e as licenças deles.">
          <Button onClick={showNotices}>Abrir avisos</Button>
        </Row>
      </Group>
    </>
  );
}
