import { useEffect, useState } from "react";
import { Detail, Group } from "./ui";
import { useSettingsApi } from "./hooks";

type Hardware = { chip: string; memory: number | null; free_disk: number | null };

/** Decimal gigabytes with a comma, as the Mac's setup writes them ("16,0 GB"). */
export const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1).replace(".", ",")} GB`;

export const hardwareLine = (hardware: Hardware): string =>
  [hardware.chip, hardware.memory ? `${gigabytes(hardware.memory)} de memória` : null, hardware.free_disk !== null ? `${gigabytes(hardware.free_disk)} livres no disco` : null]
    .filter((part): part is string => part !== null)
    .join(" · ");

/** The setup's "Este PC": the processor, the memory and the free space where the Wisp folder lives (the Mac's "Este Mac"). Shows nothing if the PC cannot be read. */
export function ThisPc() {
  const api = useSettingsApi();
  const [hardware, setHardware] = useState<Hardware | null>(null);
  useEffect(() => {
    let live = true;
    void api.get<Hardware>("/hardware").then((answer) => live && setHardware(answer)).catch(() => {});
    return () => {
      live = false;
    };
  }, [api]);
  if (!hardware) return null;
  return (
    <Group title="Este PC">
      <Detail text={hardwareLine(hardware)} />
    </Group>
  );
}
