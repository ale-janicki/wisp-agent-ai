import { useEffect, useMemo, type ReactNode } from "react";
import { createFeatureBus, type FeatureBus } from "./api/featureEvents";
import type { SidecarInfo, TelegramView } from "./api/types";
import { useChat, type ChatDeps } from "./state/useChat";

type Session = ReturnType<typeof useChat>;

type Props = {
  info: SidecarInfo;
  deps?: ChatDeps;
  onSummary: (s: { pendingPermission: boolean; thinking: boolean; failed: boolean; currentId: string | null }) => void;
  /** How the persona calls the user, for the text written for attachments. */
  personaUser?: string;
  /** The chat's Telegram view each time it is read (it is the one source of it). */
  onTelegram?: (view: TelegramView | null) => void;
  children: (session: Session, bus: FeatureBus) => ReactNode;
};

export function WispSession({ info, deps, onSummary, personaUser, onTelegram, children }: Props) {
  const bus = useMemo(createFeatureBus, []);
  const session = useChat(info, { ...deps, onFeatureEvent: bus.emit, personaUser });
  const { state } = session;
  const pendingPermission = state.permissions.length > 0;
  const thinking = Object.values(state.status).includes("thinking");

  const failed = state.error !== null;
  const currentId = state.currentId;

  useEffect(() => {
    onSummary({ pendingPermission, thinking, failed, currentId });
  }, [pendingPermission, thinking, failed, currentId, onSummary]);

  const telegram = state.telegram;
  useEffect(() => {
    onTelegram?.(telegram);
  }, [telegram, onTelegram]);

  return <>{children(session, bus)}</>;
}
