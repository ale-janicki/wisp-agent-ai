import { ConnectGoogle } from "./ConnectGoogle";
import { ConnectICloud } from "./ConnectICloud";
import { ConnectMicrosoft } from "./ConnectMicrosoft";
import type { Status } from "./types";

/** Every calendar service that can be connected, one block each. */
export function ConnectAccounts({ status, reload }: { status: Status; reload: () => Promise<unknown> }) {
  return (
    <>
      <ConnectGoogle status={status} reload={reload} />
      <ConnectICloud status={status} reload={reload} />
      <ConnectMicrosoft status={status} reload={reload} />
    </>
  );
}
