import { useState } from "react";
import type { WebhookOffer } from "./types";
import styles from "./Meetings.module.css";

type Props = { offer: WebhookOffer; onAllow: () => void; onDismiss: () => void };

export function WebhookCard({ offer, onAllow, onDismiss }: Props) {
  const [raw, setRaw] = useState(false);
  const [pretty, setPretty] = useState(false);
  return (
    <section className={styles.card} aria-label="Enviar para o webhook">
      <h3 className={styles.cardTitle}>{`Enviar "${offer.title ?? "a reunião"}" para ${offer.host}?`}</h3>
      <p className={styles.preview}>{offer.preview}</p>
      <p className={styles.hint}>
        {offer.size} em JSON: título, data, duração, resumo, pontos principais, ações e as métricas em números. Não vai: a transcrição, os
        marcadores, a checklist nem o texto das métricas. O resumo e os pontos são gerados pelo modelo e podem citar trechos da fala.
        {offer.signed ? " Assinado com HMAC-SHA256 sobre a data e o corpo." : ""} Nada é enviado sem o seu clique.
      </p>
      <button type="button" className={styles.link} onClick={() => setRaw(!raw)} aria-expanded={raw}>
        Conteúdo exato
      </button>
      {raw && (
        <>
          <pre className={styles.code}>{offer.body}</pre>
          <button type="button" className={styles.link} onClick={() => setPretty(!pretty)} aria-expanded={pretty}>
            formatado
          </button>
          {pretty && <pre className={styles.code}>{offer.formatted}</pre>}
        </>
      )}
      <p className={styles.mono}>{offer.masked_url}</p>
      <div className={styles.actions}>
        <button type="button" className={styles.primary} onClick={onAllow}>
          Permitir
        </button>
        <button type="button" className={styles.ghost} onClick={onDismiss}>
          Agora não
        </button>
      </div>
    </section>
  );
}
