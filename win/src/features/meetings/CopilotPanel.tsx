import { useEffect, useRef, useState } from "react";
import type { Copilot } from "./types";
import { clock, sharePercent } from "./view";
import styles from "./Meetings.module.css";

export const NUDGE_LIFE_MS = 30_000;

type Props = {
  copilot: Copilot;
  brainSearch: boolean;
  onToggle: (changes: Record<string, boolean>) => void;
  onDismissNudge: (id: string) => void;
  onCheck: (id: string, done: boolean) => void;
  onOpenHit: (path: string) => void;
};

export function CopilotPanel({ copilot, brainSearch, onToggle, onDismissNudge, onCheck, onOpenHit }: Props) {
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const toggleHit = (path: string) =>
    setExpanded((old) => {
      const next = new Set(old);
      if (!next.delete(path)) next.add(path);
      return next;
    });
  const chips = copilot.nudge_list ?? (copilot.nudge ? [{ id: "", ...copilot.nudge }] : []);
  // Each chip lives 30 s from the moment it shows up (the Mac's nudgeLife), unless dismissed before.
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const dismiss = useRef(onDismissNudge);
  dismiss.current = onDismissNudge;
  const ids = chips.map((c) => c.id).join("|");
  useEffect(() => {
    const live = new Set(ids.split("|"));
    for (const [id, timer] of timers.current) {
      if (!live.has(id)) {
        clearTimeout(timer);
        timers.current.delete(id);
      }
    }
    if (ids === "") return;
    for (const id of live) {
      if (!timers.current.has(id)) timers.current.set(id, setTimeout(() => (timers.current.delete(id), dismiss.current(id)), NUDGE_LIFE_MS));
    }
  }, [ids]);
  useEffect(() => {
    const all = timers.current;
    return () => {
      all.forEach(clearTimeout);
      all.clear();
    };
  }, []);
  const m = copilot.metrics;
  const spoken = m ? m.you.speaking_s + m.others.speaking_s : 0;
  return (
    <aside className={styles.side} aria-label="Copiloto">
      {chips.length > 0 && (
        <div className={styles.nudges}>
          {chips.map((chip) => (
            <div key={chip.id} className={styles.nudge} role="status">
              <span>{chip.text}</span>
              <button type="button" className={styles.x} onClick={() => onDismissNudge(chip.id)} aria-label="Dispensar aviso">
                ×
              </button>
            </div>
          ))}
        </div>
      )}
      <section className={styles.sideSection}>
        <h4 className={styles.sideTitle}>Conversa</h4>
        {m && spoken > 0 ? (
          <dl className={styles.metrics}>
            <dt>Tempo de fala</dt>
            <dd>
              Você {sharePercent(m.you.speaking_s, spoken)}% · Outros {sharePercent(m.others.speaking_s, spoken)}%
              <span className={styles.share} role="presentation">
                <span style={{ width: `${sharePercent(m.you.speaking_s, spoken)}%` }} />
              </span>
            </dd>
            <dt>Palavras por minuto</dt>
            <dd>
              Você {Math.round(m.you.wpm)} · Outros {Math.round(m.others.wpm)}
            </dd>
            <dt>Perguntas</dt>
            <dd>
              Você {m.you.questions} · Outros {m.others.questions}
            </dd>
            <dt>Maior monólogo</dt>
            <dd>
              Você {clock(m.you.longest_monologue_s)} · Outros {clock(m.others.longest_monologue_s)}
            </dd>
            <dt>Silêncio</dt>
            <dd>{clock(m.silence_s)}</dd>
          </dl>
        ) : (
          <p className={styles.hint}>Ainda sem fala</p>
        )}
        <label className={styles.toggle}>
          <input type="checkbox" checked={copilot.nudges} onChange={(e) => onToggle({ nudges: e.target.checked })} />
          Avisos de conversa
        </label>
      </section>
      <section className={styles.sideSection}>
        <h4 className={styles.sideTitle}>Copiloto</h4>
        <label className={styles.toggle}>
          <input type="checkbox" checked={copilot.assist} onChange={(e) => onToggle({ assist: e.target.checked })} />
          Sugestões ao vivo
        </label>
        {copilot.assist && (
          <p className={styles.hint}>O trecho recente da conversa vai para o motor de IA ativo.</p>
        )}
        {copilot.assist && copilot.assist_status && <p className={styles.hint}>{copilot.assist_status}</p>}
        <ul className={styles.items}>
          {copilot.items.map((item) => (
            <li key={item.id}>
              <strong>{item.label}:</strong> {item.text}
            </li>
          ))}
        </ul>
      </section>
      {brainSearch && (
        <section className={styles.sideSection}>
          <h4 className={styles.sideTitle}>Brain</h4>
          <label className={styles.toggle}>
            <input type="checkbox" checked={copilot.lookup} onChange={(e) => onToggle({ lookup: e.target.checked })} />
            Buscar nomes citados
          </label>
          {copilot.lookup && (
            <>
              <label className={styles.toggle}>
                <input
                  type="checkbox"
                  checked={copilot.lookup_others}
                  onChange={(e) => onToggle({ lookup_others: e.target.checked })}
                />
                Incluir o que os Outros falam
              </label>
              <p className={styles.hint}>Os títulos das notas aparecem na tela: cuidado ao compartilhar.</p>
            </>
          )}
          {copilot.lookup && copilot.hits.length === 0 && <p className={styles.hint}>Nada achado ainda.</p>}
          <ul className={styles.hits}>
            {copilot.hits.map((hit) => (
              <li key={hit.path}>
                <div className={styles.hitRow}>
                  <button type="button" className={styles.link} aria-expanded={expanded.has(hit.path)} onClick={() => toggleHit(hit.path)}>
                    {expanded.has(hit.path) ? "▾" : "▸"} {hit.title}
                  </button>
                  <button type="button" className={styles.link} aria-label={`Abrir ${hit.title}`} onClick={() => onOpenHit(hit.path)}>
                    Abrir
                  </button>
                </div>
                {expanded.has(hit.path) && hit.snippet && <p className={styles.hint}>{hit.snippet}</p>}
              </li>
            ))}
          </ul>
        </section>
      )}
      {copilot.checklist.length > 0 && (
        <section className={styles.sideSection}>
          <h4 className={styles.sideTitle}>Checklist</h4>
          {copilot.checklist.map((item) => (
            <label key={item.id} className={styles.toggle}>
              <input type="checkbox" checked={item.done} onChange={(e) => onCheck(item.id, e.target.checked)} />
              {item.text}
            </label>
          ))}
        </section>
      )}
    </aside>
  );
}
