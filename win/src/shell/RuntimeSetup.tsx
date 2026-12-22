import { WispAvatar } from "../components/WispAvatar";
import { SpinnerIcon } from "./icons";
import type { SidecarState } from "./bridge";
import styles from "./RuntimeSetup.module.css";

type Props = { state: Exclude<SidecarState, { status: "ready" }>; onRetry: () => void };

/** What the Mac's setup window shows before anything else while the runtime is prepared: progress, the cause when it fails ("Sem internet…"), and Tentar de novo. */
export function RuntimeSetup({ state, onRetry }: Props) {
  const failed = state.status === "failed";
  return (
    <section className={styles.panel} data-testid="runtime-setup" aria-label="Configurar o Wisp">
      <header className={styles.head}>
        <WispAvatar size={28} animates={false} />
        <h1 className={styles.title}>Configurar o Wisp</h1>
      </header>
      {failed ? (
        <div className={styles.line} role="alert">
          <span className={styles.error}>{state.message}</span>
          <button type="button" className={styles.retry} onClick={onRetry}>
            Tentar de novo
          </button>
        </div>
      ) : (
        <div className={styles.line} role="status">
          <span className={styles.spin} aria-hidden>
            <SpinnerIcon size={14} />
          </span>
          <span className={styles.working}>{state.step ? `Preparando o Wisp… ${state.step}` : "Preparando o Wisp…"}</span>
        </div>
      )}
      {!failed && state.fresh === true && <p className={styles.hint}>Na primeira vez o Wisp baixa o ambiente de execução; isso precisa de internet e leva alguns minutos.</p>}
    </section>
  );
}
