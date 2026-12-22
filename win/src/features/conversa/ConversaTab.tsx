import { useEffect } from "react";
import { useShell } from "../../shell/context";
import { GearIcon, SpinnerIcon } from "../../shell/icons";
import { SECTION_KEY } from "../settings/SettingsTab";
import { Composer } from "./Composer";
import { ConversationList } from "./ConversationList";
import { EnginePicker } from "./EnginePicker";
import { Onboarding, PendingSetupNote } from "./Onboarding";
import { PermissionCard } from "./PermissionCard";
import { Transcript } from "./Transcript";
import { UsageIndicator } from "./UsageIndicator";
import { useFileDrop } from "./useFileDrop";
import styles from "./ConversaTab.module.css";

export function ConversaTab() {
  const { session, draft, setDraft, focusComposer, navigate, persona: who, openTabSettings } = useShell();
  const chat = session.state;
  const mine = chat.permissions.filter((r) => r.conversationId === chat.currentId);
  const attention = new Set([...chat.permissions.map((r) => r.conversationId), ...chat.unseen]);
  const thinking = chat.currentId !== null && chat.status[chat.currentId] === "thinking";
  const request = mine[0];
  const notes = chat.currentId ? (chat.notes[chat.currentId] ?? []) : [];
  const empty = chat.messages.length === 0 && !thinking && !chat.streaming && notes.length === 0 && !chat.error;
  const { refreshEngines, attachPaths } = session;
  const dropping = useFileDrop(attachPaths, !chat.closed);
  const enginesKnown = chat.engines !== null;
  const persona = who?.name || "Wisp";
  const blocked = chat.readiness?.blocks === true ? chat.readiness : null;
  const telegramOn = chat.telegram?.enabled === true;
  const step = chat.currentId ? chat.steps[chat.currentId] : undefined;
  const line = chat.currentId ? chat.lines[chat.currentId] : undefined;
  const mirrored = chat.currentId ? chat.telegramNotice[chat.currentId] : undefined;
  const waitingPhone = chat.currentId ? chat.waiting[chat.currentId] === true : false;
  const current = chat.conversations.find((c) => c.id === chat.currentId);
  const canShare = telegramOn && current?.has_session === true && !thinking && session.sharingId === null;
  const typing = !thinking || request ? null : waitingPhone ? "Respondendo pelo Telegram…" : (step ?? `${persona} pensando…`);

  useEffect(() => {
    if (!enginesKnown) void refreshEngines();
  }, [enginesKnown, refreshEngines]);

  // Like the Mac's "Abrir Ajustes > Modelo": Ajustes opens on the Modelo section, not on the one last seen.
  const openModelSettings = () => {
    try {
      localStorage.setItem(SECTION_KEY, "model");
    } catch {}
    navigate("settings");
  };
  // A chat with history stays readable when the engine cannot run: the band under it says why. An empty one gets the full screen.
  if (blocked && chat.messages.length === 0) {
    return <Onboarding readiness={blocked} onSettings={openModelSettings} onRecheck={() => void session.recheck()} />;
  }

  return (
    <div className={`${styles.conversa} ${dropping ? styles.dropping : ""}`}>
      <ConversationList
        items={chat.conversations}
        currentId={chat.currentId}
        status={chat.status}
        attention={attention}
        pins={chat.pins}
        onOpen={(id) => void session.open(id)}
        onNew={session.newConversation}
        onDelete={(id) => void session.remove(id)}
        onRename={(id, title) => void session.rename(id, title)}
        onTogglePin={session.togglePin}
        onMovePin={session.movePin}
        telegram={chat.telegram}
        closing={session.closingTopics}
        sharing={session.sharingId}
        onOpenTopic={(topic) => void session.openTopic(topic)}
        onCloseTopic={(thread) => void session.closeTopic(thread)}
        onDragTopics={session.dragTopics}
        onShare={(id) => void session.shareToTelegram(id)}
        onPhone={(id) => void session.continueOnPhone(id)}
        onReturn={(id) => void session.returnToDesktop(id)}
        onConnectTelegram={() => navigate("settings")}
      />
      <section className={styles.chat}>
        <header className={styles.header}>
          <span className={styles.title}>{chat.title || "Nova conversa"}</span>
          {thinking ? (
            <span className={styles.step}>{request ? "esperando tua aprovação" : (step ?? "Pensando…")}</span>
          ) : (
            line && <span className={styles.step}>{line}</span>
          )}
          {mirrored && (
            <span className={styles.step} role="status" title={mirrored}>
              Telegram: {mirrored}
            </span>
          )}
          <span className={styles.spacer} />
          {telegramOn && current && !chat.closed && (
            <>
              {chat.away ? (
                <button type="button" className={styles.action} onClick={() => void session.returnToDesktop(current.id)}>
                  Voltar ao PC
                </button>
              ) : session.sharingId === current.id ? (
                <span className={styles.sharing} role="img" title="Compartilhando no Telegram…" aria-label="Compartilhando no Telegram…">
                  <SpinnerIcon size={14} />
                </span>
              ) : (
                <>
                  <button type="button" className={styles.action} disabled={!canShare} onClick={() => void session.shareToTelegram(current.id)}>
                    Compartilhar no Telegram
                  </button>
                  <button type="button" className={styles.action} disabled={!canShare} onClick={() => void session.continueOnPhone(current.id)}>
                    Continuar no celular
                  </button>
                </>
              )}
            </>
          )}
          <UsageIndicator usage={chat.usage} />
          <EnginePicker overview={chat.engines} onChoose={(engine) => void session.chooseEngine(engine)} />
          {openTabSettings && (
            <button type="button" className={styles.gear} title="Ajustes de Conversa" aria-label="Ajustes de Conversa" onClick={openTabSettings}>
              <GearIcon size={14} />
            </button>
          )}
        </header>
        {empty ? (
          <div className={styles.empty}>
            {who?.avatar && <img className={styles.avatar} src={who.avatar} alt="" />}
            <span>Pergunte qualquer coisa ao {persona}</span>
          </div>
        ) : (
          <Transcript
            messages={chat.messages}
            streaming={chat.streaming}
            liveTools={chat.liveTools}
            notes={notes}
            loadImage={session.imageUrl}
            loadInfo={session.fileInfo}
            loading={chat.loading}
            typing={typing}
            failure={chat.error ? { reason: chat.error, onRetry: session.retry } : null}
          />
        )}
        {request && (
          <div className={styles.permission}>
            <PermissionCard
              key={request.requestId}
              request={request}
              queued={mine.length - 1}
              onAnswer={(allow, always) => void session.answer(request.requestId, allow, undefined, always)}
            />
          </div>
        )}
        {blocked ? (
          <PendingSetupNote readiness={blocked} onSettings={openModelSettings} onRecheck={() => void session.recheck()} />
        ) : chat.closed && chat.currentId ? (
          <div className={styles.closedBar}>
            <span>Conversa encerrada — só leitura</span>
            <button type="button" onClick={() => void session.reopen(chat.currentId!)}>
              Reabrir
            </button>
          </div>
        ) : (
          <Composer
            value={draft}
            onChange={setDraft}
            onSend={(t) => void session.send(t)}
            onStop={() => void session.stop()}
            thinking={thinking}
            autoFocus={focusComposer}
            placeholder={`Pergunte ao ${persona}…`}
            loadImage={session.imageUrl}
            pending={chat.pending}
            notice={chat.attachNotice}
            onAttachFiles={(files) => void session.attachFiles(files)}
            onRemove={session.detach}
          />
        )}
      </section>
    </div>
  );
}
