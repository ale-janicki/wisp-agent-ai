export type Machine = {
  name: string;
  /** What the BIOS calls the product ("" when it says nothing); the host name when empty is the title. */
  model: string;
  host: string;
  cpu: string;
  os: string;
  build: string;
  cores: number;
  threads: number;
  boot_time: number;
};

export type Pressure = "normal" | "warning" | "critical";

export type Memory = {
  total: number;
  used: number;
  available: number;
  swap_total: number;
  swap_used: number;
  /** The file cache Windows keeps (standby and modified pages); null or absent when the PC does not report it. */
  cached?: number | null;
  used_fraction: number;
  pressure: Pressure;
};

export type Volume = { id: string; name: string; total: number; available: number; is_boot: boolean };
export type BatteryState = "charging" | "charged" | "on_ac" | "discharging";
/** `cycles` and `health` (capacity against design, percent) are null when WMI has no reading; the tile then leaves the line out. */
export type Battery = { percent: number; state: BatteryState; minutes_to_empty: number | null; cycles: number | null; health: number | null; /** The battery's own temperature in Celsius; null when its driver does not give one. */ temperature?: number | null };
export type ProcessRow = { pid: number; name: string; cpu: number; rss: number };

export type Sample = {
  /** `load` is the 1, 5 and 15 minute load average, null when the system keeps none. */
  cpu: { total: number; load: number[] | null } | null;
  memory: Memory | null;
  network: { interface: string; address: string | null; rate: { down: number; up: number } | null } | null;
  volumes: Volume[];
  temperature: { average: number; max: number } | null;
  battery: Battery | null;
  top_cpu: ProcessRow[] | null;
  top_memory: ProcessRow[] | null;
};
