import { useCallback, useEffect, useMemo, useState } from "react";
import { createRequester } from "../../api/client";
import { WispAvatar } from "../../components/WispAvatar";
import { useShell } from "../../shell/context";
import { useRichApi } from "../home/richApi";
import { normalizeOrder } from "../home/tiles";
import { Button, Detail, Divider, Group, InlineError, Row, TextInput, cx, sentence } from "./ui";
import { useAction, useSettingsApi } from "./hooks";
import { saveFailed, useSettingsNotice } from "./noticeContext";
import { pickImage } from "./pickImage";
import { CUSTOM_THEME, DEFAULT_THEME, PRESETS, applyTheme, colorsOf, parseHex, type CustomColors, type ThemeSetting } from "./theme";
import type { Report, SettingsState } from "./types";
import styles from "./Settings.module.css";

const DEFAULT_SETTING: ThemeSetting = { theme: DEFAULT_THEME, custom: null };

const CUSTOM_ROWS: [keyof CustomColors, string][] = [
  ["accent", "Destaque"],
  ["background", "Fundo"],
  ["surface", "Superfície"],
];

/** The Mac's "Cores": the presets, "Personalizado" with three colours, and "Restaurar padrão". The choice is applied at once and saved under `theme` / `custom`. */
export function ThemeGroup({ initial }: { initial?: ThemeSetting | null }) {
  const api = useSettingsApi();
  const notify = useSettingsNotice();
  const [setting, setSetting] = useState<ThemeSetting>(initial ?? DEFAULT_SETTING);
  useEffect(() => {
    if (initial) return;
    let live = true;
    void api.get<ThemeSetting>("/theme").then((saved) => live && setSetting(saved)).catch(() => {});
    return () => {
      live = false;
    };
  }, [api, initial]);

  const save = async (next: ThemeSetting, body: object) => {
    const before = setting;
    setSetting(next);
    applyTheme(next);
    try {
      const answer = await api.post<{ ok: boolean; error?: string | null }>("/theme", body);
      if (!answer.ok) throw new Error(answer.error ?? "tema recusado");
      notify(null);
    } catch (error) {
      setSetting(before);
      applyTheme(before);
      notify(saveFailed(error));
    }
  };
  const current = colorsOf(setting);
  const isCustom = setting.theme === CUSTOM_THEME && setting.custom !== null;
  const asCustom = (): CustomColors => setting.custom ?? { accent: current.accent, background: current.background, surface: current.surface };
  const pickPreset = (id: string) => save({ theme: id, custom: setting.custom }, { theme: id });
  const pickCustom = () => {
    const custom = asCustom();
    return save({ theme: CUSTOM_THEME, custom }, { theme: CUSTOM_THEME, custom });
  };
  const setColor = (name: keyof CustomColors, hex: string) => {
    const custom = { ...asCustom(), [name]: hex };
    return save({ theme: CUSTOM_THEME, custom }, { theme: CUSTOM_THEME, custom });
  };
  const atDefault = setting.theme === DEFAULT_THEME && setting.custom === null;

  return (
    <Group title="Cores">
      <div className={styles.swatches} role="radiogroup" aria-label="Tema">
        {PRESETS.map((preset) => (
          <Swatch key={preset.id} name={preset.name} color={preset.accent} selected={setting.theme === preset.id} onPick={() => void pickPreset(preset.id)} />
        ))}
        <Swatch name="Personalizado" color={isCustom ? current.accent : "var(--surface-hi)"} selected={isCustom} onPick={() => void pickCustom()} />
      </div>
      {isCustom && (
        <div className={styles.customColors}>
          {CUSTOM_ROWS.map(([name, label]) => (
            <ColorRow key={name} label={label} value={asCustom()[name]} onChange={(hex) => void setColor(name, hex)} />
          ))}
        </div>
      )}
      <Row title="" detail={null}>
        <Button
          disabled={atDefault}
          onClick={() => {
            const before = setting;
            setSetting(DEFAULT_SETTING);
            applyTheme(DEFAULT_SETTING);
            api.post("/theme", { reset: true }).then(
              () => notify(null),
              (error) => {
                setSetting(before);
                applyTheme(before);
                notify(saveFailed(error));
              },
            );
          }}
        >
          Restaurar padrão
        </Button>
      </Row>
    </Group>
  );
}

function Swatch({ name, color, selected, onPick }: { name: string; color: string; selected: boolean; onPick: () => void }) {
  return (
    <button type="button" role="radio" aria-checked={selected} aria-label={name} title={name} className={cx(styles.swatch, selected && styles.swatchOn)} onClick={onPick}>
      <span className={styles.swatchDot} style={{ background: color }} />
      <span className={styles.swatchName}>{name}</span>
    </button>
  );
}

function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (hex: string) => void }) {
  const [draft, setDraft] = useState(value);
  const [invalid, setInvalid] = useState(false);
  useEffect(() => setDraft(value), [value]);
  const typed = (text: string) => {
    setDraft(text);
    const parsed = parseHex(text);
    setInvalid(parsed === null && text !== "");
    if (parsed && parsed !== value) onChange(parsed);
  };
  return (
    <div className={styles.colorRow}>
      <span className={styles.colorLabel}>{label}</span>
      <input type="color" aria-label={`${label} (seletor)`} className={styles.colorPicker} value={value.toLowerCase()} onChange={(e) => onChange(e.target.value.toUpperCase())} />
      <TextInput aria-label={label} placeholder="#RRGGBB" value={draft} onChange={(e) => typed(e.target.value)} />
      {invalid && <span className={styles.error}>Use o formato #RRGGBB</span>}
    </div>
  );
}

/** The Mac's "Ordem": puts the Início cards (settings.json `dashboardOrder`) and the Conversa topics (`telegramOrder`) back in their default order. */
export function OrderGroup() {
  const home = useRichApi("home");
  const settings = useSettingsApi();
  const { info, fetchImpl } = useShell();
  const chat = useMemo(() => createRequester(info, fetchImpl), [info, fetchImpl]);
  const [order, setOrder] = useState<unknown>(null);
  const [topics, setTopics] = useState<number | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    void home.get<{ order: unknown }>("/order").then((answer) => live && setOrder(answer.order)).catch(() => {});
    void settings.get<{ order: unknown[] }>("/topic-order").then((answer) => live && setTopics(Array.isArray(answer.order) ? answer.order.length : null)).catch(() => {});
    return () => {
      live = false;
    };
  }, [home, settings]);
  const isDefault = JSON.stringify(normalizeOrder(order)) === JSON.stringify(normalizeOrder(null));
  const restore = async (what: "cards" | "topics") => {
    setDone(null);
    setFailed(false);
    try {
      if (what === "cards") setOrder((await home.put<{ order: unknown }>("/order", { order: null })).order);
      else {
        await chat("PUT", "/telegram/order", { order: [] });
        setTopics(0);
      }
      setDone(what === "cards" ? "Cartões do Início na ordem de fábrica." : "Tópicos da Conversa na ordem de fábrica.");
    } catch {
      setFailed(true);
    }
  };
  return (
    <Group title="Ordem" caption="Arraste os cartões do Início e os tópicos da Conversa para reordenar.">
      <Row title="Cartões do Início">
        <Button disabled={isDefault} onClick={() => void restore("cards")}>Restaurar ordem</Button>
      </Row>
      <Divider />
      <Row title="Tópicos da Conversa">
        <Button disabled={topics === 0} onClick={() => void restore("topics")}>Restaurar ordem</Button>
      </Row>
      {done && <Detail text={done} />}
      {failed && <InlineError text="Não consegui restaurar a ordem." />}
    </Group>
  );
}

type Preview = { path: string; url: string | null; error: string | null };
const PREVIEW_DEBOUNCE_MS = 300;

export function ProfileGroup({ state, reload }: { state: SettingsState; reload: () => Promise<void> }) {
  const api = useSettingsApi();
  const action = useAction();
  const [name, setName] = useState(state.profile.name);
  const [user, setUser] = useState(state.profile.user);
  const [avatar, setAvatar] = useState(state.profile.avatar ?? "");
  const [message, setMessage] = useState<{ text: string; failed: boolean } | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const canSave = !action.busy && name.trim() !== "" && user.trim() !== "";

  // What the chosen file looks like, read by the sidecar with the same rules the profile applies; nothing shows for an empty field.
  const path = avatar.trim();
  useEffect(() => {
    if (!path) return;
    let live = true;
    const timer = setTimeout(() => {
      api
        .get<{ ok: boolean; data_url?: string; error?: string }>("/avatar-preview", { path })
        .then((answer) => live && setPreview({ path, url: answer.ok ? (answer.data_url ?? null) : null, error: answer.ok ? null : (answer.error ?? null) }))
        .catch(() => live && setPreview(null));
    }, PREVIEW_DEBOUNCE_MS);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [api, path]);
  const shown = path && preview?.path === path ? preview : null;

  const choose = useCallback(async () => {
    const chosen = await pickImage("Escolha a imagem do seu Wisp");
    if (chosen) setAvatar(chosen);
  }, []);

  const save = async () => {
    setMessage(null);
    const report = await action.run(
      "profile",
      () => api.post<Report>("/profile", { name, user_name: user, ...(avatar.trim() ? { avatar: avatar.trim() } : {}) }),
      "Não consegui salvar o perfil.",
    );
    if (report) setMessage({ text: sentence(report.summary), failed: report.status === "failed" });
    else setMessage({ text: "Não consegui salvar o perfil.", failed: true });
    await reload();
  };

  return (
    <Group title="Perfil" caption="O nome do seu Wisp, como ele chama você e a imagem dele.">
      <Row title="Nome do seu Wisp">
        <TextInput aria-label="Nome do seu Wisp" placeholder="Wisp" value={name} onChange={(e) => setName(e.target.value)} />
      </Row>
      <Divider />
      <Row title="Como o Wisp chama você">
        <TextInput aria-label="Como o Wisp chama você" placeholder="seu nome" value={user} onChange={(e) => setUser(e.target.value)} />
      </Row>
      <Divider />
      <Row title="Imagem" detail="PNG, JPEG, GIF ou WebP de até 5 MB.">
        <WispAvatar size={36} animates={false} imageUrl={shown?.url ?? undefined} />
        <TextInput aria-label="Imagem" placeholder="C:\Imagens\wisp.png" value={avatar} onChange={(e) => setAvatar(e.target.value)} />
        <Button onClick={() => void choose()}>Escolher imagem…</Button>
        {avatar && <Button onClick={() => setAvatar("")}>Usar a padrão</Button>}
      </Row>
      {shown?.error && <InlineError text={shown.error} />}
      <Divider />
      <Row title="" detail={null}>
        {message && <Detail text={message.text} />}
        <Button kind="accent" disabled={!canSave} onClick={() => void save()}>
          Salvar o meu Wisp
        </Button>
      </Row>
    </Group>
  );
}
