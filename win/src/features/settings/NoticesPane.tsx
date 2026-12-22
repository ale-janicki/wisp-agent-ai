import { Divider, Group, ToggleRow } from "./ui";
import { useSettingsApi } from "./hooks";
import { saveFailed, useSettingsNotice } from "./noticeContext";
import type { NoticeKey, SettingsState } from "./types";

const KINDS: [NoticeKey, string][] = [
  ["reply", "Respostas"], ["telegram", "Telegram"], ["reminder", "Lembretes"], ["update", "Atualizações"],
  ["approval", "Aprovações"], ["meeting", "Reuniões"], ["invite", "Convites"],
];

export function NoticesPane({ state, reload }: { state: SettingsState; reload: () => Promise<void> }) {
  const api = useSettingsApi();
  const notify = useSettingsNotice();
  const set = async (key: NoticeKey | "systemToasts", on: boolean) => {
    try {
      await api.post("/notices", { [key]: on });
      notify(null);
    } catch (error) {
      notify(saveFailed(error));
    }
    await reload();
  };
  const dnd = state.notices.doNotDisturb;
  return (
    <Group title="Avisos no painel" caption="O que acontece com o painel fechado aparece na pílula por alguns segundos. Clique para abrir.">
      <ToggleRow title="Não perturbe" detail="Nenhum aviso aparece enquanto estiver ligado." on={dnd} onChange={(on) => void set("doNotDisturb", on)} />
      {KINDS.map(([key, label]) => (
        <div key={key}>
          <Divider />
          <ToggleRow title={label} on={state.notices[key]} enabled={!dnd} onChange={(on) => void set(key, on)} />
        </div>
      ))}
      <Divider />
      <ToggleRow
        title="Também como notificação do Windows"
        detail="Os avisos de reunião, convite e lembrete descem da pílula. Ligado, o Windows também manda a própria notificação."
        on={state.notices.systemToasts !== false}
        enabled={!dnd}
        onChange={(on) => void set("systemToasts", on)}
      />
    </Group>
  );
}
