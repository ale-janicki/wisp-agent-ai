import { useState } from "react";
import { useOpenExternal } from "../home/external";
import { useRichApi } from "../home/richApi";
import { providerStatus } from "./providers";
import type { Status } from "./types";
import styles from "./AgendaTab.module.css";

const APPLE_ACCOUNT = "https://account.apple.com/account/manage";

/** iCloud has no OAuth: the user gives an Apple ID and an app-specific password, which the sidecar keeps protected for their Windows account. */
export function ConnectICloud({ status, reload }: { status: Status; reload: () => Promise<unknown> }) {
  const api = useRichApi("agenda");
  const openExternal = useOpenExternal();
  const [appleId, setAppleId] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const icloud = providerStatus(status, "icloud");

  if (!icloud.storage) {
    return (
      <div className={styles.connect}>
        <p className={styles.message}>Guardar o login do iCloud só funciona no Windows.</p>
      </div>
    );
  }

  const submit = async () => {
    setProblem(null);
    setBusy(true);
    try {
      await api.post("/icloud/connect", { apple_id: appleId.trim(), password: password.trim() });
      setPassword("");
      setAppleId("");
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "Não consegui conectar ao iCloud.");
    } finally {
      setBusy(false);
    }
    await reload();
  };

  return (
    <div className={styles.connect}>
      <div className={styles.connectHead}>
        <h3 className={styles.connectTitle}>Conecte sua conta do iCloud</h3>
        <p className={styles.connectSub}>Seus eventos do Calendário do iCloud.</p>
      </div>
      <p className={styles.connectSub}>
        Use uma senha de app, não a senha do Apple ID.{" "}
        <button type="button" className={styles.linkButton} onClick={() => openExternal(APPLE_ACCOUNT)}>
          Criar senha de app
        </button>
      </p>
      <input className={styles.field} type="email" autoComplete="off" aria-label="Apple ID" placeholder="Apple ID" value={appleId} onChange={(e) => setAppleId(e.target.value)} />
      <input className={styles.field} type="password" autoComplete="off" aria-label="Senha de app do iCloud" placeholder="xxxx-xxxx-xxxx-xxxx" value={password} onChange={(e) => setPassword(e.target.value)} />
      {(problem ?? icloud.error) && (
        <div className={styles.error} role="alert">
          {problem ?? icloud.error}
        </div>
      )}
      <button type="button" className={styles.primary} disabled={busy || !appleId.trim() || !password.trim()} onClick={() => void submit()}>
        {busy ? "Conectando…" : "Conectar iCloud"}
      </button>
    </div>
  );
}
