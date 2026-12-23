import { useEffect, useState } from "react";
import { useOpenExternal } from "../home/external";
import { useRichApi } from "../home/richApi";
import { providerStatus } from "./providers";
import type { Status } from "./types";
import styles from "./AgendaTab.module.css";

const PORTAL = "https://entra.microsoft.com/#view/Microsoft_AAD_RegisteredApps/ApplicationsListBlade";

/** Microsoft 365 signs in through the browser with the user's own Azure app (a public client: its id is all it needs). */
export function ConnectMicrosoft({ status, reload }: { status: Status; reload: () => Promise<unknown> }) {
  const api = useRichApi("agenda");
  const openExternal = useOpenExternal();
  const [text, setText] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const microsoft = providerStatus(status, "microsoft");
  const [connecting, setConnecting] = useState(microsoft.connecting === true);
  useEffect(() => setConnecting(microsoft.connecting === true), [microsoft.connecting]);

  if (!microsoft.storage) {
    return (
      <div className={styles.connect}>
        <p className={styles.message}>Guardar o login do Microsoft só funciona no Windows.</p>
      </div>
    );
  }

  const save = async () => {
    setProblem(null);
    try {
      await api.put("/microsoft/client", { client_id: text });
      setText("");
      await reload();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Não consegui salvar o ID do aplicativo.");
    }
  };

  if (!microsoft.has_client) {
    return (
      <div className={styles.connect}>
        <div className={styles.connectHead}>
          <h3 className={styles.connectTitle}>Conecte sua conta do Microsoft 365</h3>
          <p className={styles.connectSub}>Seus eventos do Outlook e do Microsoft 365.</p>
        </div>
        <details className={styles.howTo}>
          <summary>Como configurar</summary>
          <ol className={styles.steps}>
            <li>
              No Microsoft Entra, registre um aplicativo para contas pessoais e de trabalho, com o redirecionamento http://localhost (aplicativo móvel e desktop).
              <button type="button" className={`${styles.pill} ${styles.stepAction}`} onClick={() => openExternal(PORTAL)}>
                Abrir Microsoft Entra
              </button>
            </li>
            <li>Cole aqui o ID do aplicativo (cliente) e salve; ele fica protegido para a sua conta do Windows.</li>
          </ol>
        </details>
        <input className={styles.field} aria-label="ID do aplicativo do Azure" placeholder="00000000-0000-0000-0000-000000000000" value={text} onChange={(e) => setText(e.target.value)} />
        {problem && (
          <div className={styles.error} role="alert">
            {problem}
          </div>
        )}
        <button type="button" className={styles.primary} disabled={!text.trim()} onClick={() => void save()}>
          Salvar ID
        </button>
      </div>
    );
  }

  const connect = async () => {
    setProblem(null);
    try {
      const next = await api.post<Partial<Status>>("/connect", { provider: "microsoft" });
      const mine = next?.providers?.find((p) => p.kind === "microsoft");
      if (typeof mine?.connecting === "boolean") setConnecting(mine.connecting);
    } catch (error) {
      setProblem(error instanceof Error ? error.message : null);
    }
    await reload();
  };

  return (
    <div className={styles.connect}>
      <div className={styles.connectRow}>
        <button type="button" className={styles.connectButton} disabled={connecting} onClick={() => void connect()}>
          <span className={styles.connectName}>{connecting ? "Conectando ao Microsoft…" : "Conectar Microsoft 365"}</span>
          <span className={styles.caption}>{connecting ? "Termine o login no navegador; o Wisp espera até 5 minutos." : "Seus eventos do Outlook e do Microsoft 365."}</span>
        </button>
        {connecting && (
          <button type="button" className={styles.pill} onClick={() => void api.post("/cancel", { provider: "microsoft" }).then(reload)}>
            Cancelar
          </button>
        )}
      </div>
      {(problem ?? microsoft.error) && (
        <div className={styles.error} role="alert">
          {problem ?? microsoft.error}
        </div>
      )}
      {!connecting && (
        <button type="button" className={styles.linkButton} onClick={() => void api.delete("/microsoft/client").then(reload)}>
          Trocar ID do aplicativo
        </button>
      )}
    </div>
  );
}
