import type { IconProps } from "../../shell/icons";
import type { Battery } from "./types";

/** The Mac's battery glyph steps: empty under 13 %, then a quarter, half and three quarters up to full; charging draws a bolt. */
export function batteryLevel(percent: number): 0 | 1 | 2 | 3 | 4 {
  return percent < 13 ? 0 : percent < 38 ? 1 : percent < 63 ? 2 : percent < 88 ? 3 : 4;
}

export function BatteryLevelIcon({ size = 16, battery }: IconProps & { battery: Battery | null }) {
  const level = battery ? batteryLevel(battery.percent) : 4;
  const charging = battery?.state === "charging";
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      focusable="false"
      data-level={level}
      data-charging={charging || undefined}
    >
      <path d="M3 7h15v10H3zM21 11v2" />
      {charging ? <path d="M11 9l-2 3h4l-2 3" /> : level > 0 && <path d={`M6 10v4${level > 1 ? "M9 10v4" : ""}${level > 2 ? "M12 10v4" : ""}${level > 3 ? "M15 10v4" : ""}`} />}
    </svg>
  );
}
