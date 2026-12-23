import { ConnectGoogle } from "./ConnectGoogle";
import { ConnectICloud } from "./ConnectICloud";
import { ConnectMicrosoft } from "./ConnectMicrosoft";
import type { Status } from "./types";
import styles from "./AgendaTab.module.css";

/** Every calendar service that can be connected, one card each, in a grid that follows the window width. */
export function ConnectAccounts({ status, reload, page = false }: { status: Status; reload: () => Promise<unknown>; page?: boolean }) {
  return (
    <div className={page ? `${styles.connectGrid} ${styles.connectPage}` : styles.connectGrid}>
      <ConnectGoogle status={status} reload={reload} />
      <ConnectICloud status={status} reload={reload} />
      <ConnectMicrosoft status={status} reload={reload} />
    </div>
  );
}
