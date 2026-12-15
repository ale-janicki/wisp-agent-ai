import { useEffect, useMemo, type ReactNode } from "react";
import { createFeatureBus, type FeatureBus } from "./api/featureEvents";
import type { SidecarInfo } from "./api/types";
import { useChat, type ChatDeps } from "./state/useChat";

type Session = ReturnType<typeof useChat>;

type Props = {
  info: SidecarInfo;
  deps?: ChatDeps;
  onSummary: (s: { pendingPermission: boolean; thinking: boolean; failed: boolean; currentId: string | null }) => void;
  children: (session: Session, bus: FeatureBus) => ReactNode;
};

export function WispSession({ info, deps, onSummary, children }: Props) {
  const bus = useMemo(createFeatureBus, []);
  const session = useChat(info, { ...deps, onFeatureEvent: bus.emit });
  const { state } = session;
  const pendingPermission = state.permissions.length > 0;
  const thinking = Object.values(state.status).includes("thinking");

  const failed = state.error !== null;
  const currentId = state.currentId;

  useEffect(() => {
    onSummary({ pendingPermission, thinking, failed, currentId });
  }, [pendingPermission, thinking, failed, currentId, onSummary]);

  return <>{children(session, bus)}</>;
}
