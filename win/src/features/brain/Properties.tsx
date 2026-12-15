import { useCallback, useEffect, useState } from "react";
import { ChevronDownIcon, ChevronRightIcon } from "../../shell/icons";
import type { BrainApi } from "./api";
import type { Property } from "./types";
import styles from "./Panels.module.css";

type Props = {
  api: BrainApi;
  path: string;
  disabled: boolean;
  version: string;
  beforeEdit: () => Promise<void>;
  onText: (text: string) => void;
};

/** Keys offered by the "+" menu, as on the Mac: aliases and tags start as lists, the rest as empty text. */
export const SUGGESTED_KEYS = ["aliases", "tags", "status", "date"] as const;
const LIST_KEYS = new Set<string>(["aliases", "tags"]);
export const splitList = (draft: string): string[] =>
  draft
    .split(",")
    .map((item) => item.trim())
    .filter(Boolean);
const shown = (prop: Property): string => (Array.isArray(prop.value) ? prop.value.join(", ") : String(prop.value));

export function Properties({ api, path, disabled, version, beforeEdit, onText }: Props) {
  const [state, setState] = useState<{ has: boolean; items: Property[] }>({ has: false, items: [] });
  const [open, setOpen] = useState(true);
  const [menu, setMenu] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { has, items } = state;

  const load = useCallback(() => {
    let alive = true;
    api
      .properties(path)
      .then((found) => alive && setState(found))
      .catch(() => alive && setState({ has: false, items: [] }));
    return () => {
      alive = false;
    };
  }, [api, path]);
  useEffect(() => load(), [load, version]);

  const run = async (work: () => Promise<{ text: string }>) => {
    setError(null);
    try {
      await beforeEdit();
      onText((await work()).text);
    } catch {
      setError("Não consegui alterar a propriedade.");
    }
  };

  if (!has) return null;
  const missing = SUGGESTED_KEYS.filter((key) => !items.some((prop) => prop.key === key));

  return (
    <section className={styles.panel} aria-label="Propriedades">
      <header className={styles.head}>
        <button type="button" className={styles.toggle} onClick={() => setOpen(!open)} aria-expanded={open}>
          {open ? <ChevronDownIcon size={12} /> : <ChevronRightIcon size={12} />} Propriedades
        </button>
        {!disabled && missing.length > 0 && (
          <span className={styles.menuHost}>
            <button type="button" className={styles.small} onClick={() => setMenu(!menu)} aria-label="Adicionar propriedade" aria-expanded={menu}>
              +
            </button>
            {menu && (
              <ul className={styles.menu} role="menu" onClick={() => setMenu(false)}>
                {missing.map((key) => (
                  <li key={key}>
                    <button type="button" role="menuitem" onClick={() => void run(() => api.setProperty(path, key, LIST_KEYS.has(key) ? [] : ""))}>
                      {key}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </span>
        )}
      </header>
      {open && (
        <div className={styles.body}>
          {error && <p className={styles.error}>{error}</p>}
          {items.map((prop) => (
            <div key={prop.key} className={styles.prop}>
              <span className={styles.key}>{prop.key}</span>
              {prop.kind === "complex" ? (
                <pre className={styles.complex}>{String(prop.value)}</pre>
              ) : (
                <input
                  className={styles.value}
                  aria-label={prop.key}
                  placeholder="vazio"
                  defaultValue={shown(prop)}
                  key={`${prop.key}:${shown(prop)}`}
                  disabled={disabled}
                  onBlur={(e) => {
                    const draft = e.target.value;
                    if (draft === shown(prop)) return;
                    void run(() => api.setProperty(path, prop.key, prop.kind === "list" ? splitList(draft) : draft.trim()));
                  }}
                  onKeyDown={(e) => e.key === "Enter" && e.currentTarget.blur()}
                />
              )}
              {!disabled && (
                <button
                  type="button"
                  className={styles.small}
                  aria-label="Remover propriedade"
                  title="Remover propriedade"
                  onClick={() => void run(() => api.removeProperty(path, prop.key))}
                >
                  ×
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
