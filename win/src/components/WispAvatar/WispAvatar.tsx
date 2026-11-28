import { useId, type CSSProperties } from "react";
import styles from "./WispAvatar.module.css";

type Props = {
  size: number;
  busy?: boolean;
  animates?: boolean;
  imageUrl?: string;
};

const SHAPE =
  "M62 2C70 22 90 36 88 58C88 82 70 97 50 97C28 97 12 82 12 60C12 42 28 30 42 20C52 13 60 10 62 2Z";

const eyeWidth = (size: number) => (Math.max(1.6, size * 0.11) / size) * 100;
const eyeHeight = (size: number) => (Math.max(2.2, size * 0.17) / size) * 100;

export function WispAvatar({ size, busy = false, animates = true, imageUrl }: Props) {
  const id = useId();
  const gradient = `${id}-gradient`;
  const glowBlur = `${id}-glow`;
  const sheenBlur = `${id}-sheen`;
  const vars = { "--size": `${size}px`, "--rise": `${Math.min(1.5, size * 0.06)}px` } as CSSProperties;

  if (imageUrl) {
    return <img className={styles.image} style={vars} src={imageUrl} alt="" aria-hidden />;
  }

  const w = eyeWidth(size);
  const h = eyeHeight(size);
  const offset = (w + 10) / 2;
  const classes = [styles.root, animates && styles.animated, busy && styles.busy].filter(Boolean).join(" ");

  return (
    <span className={classes} style={vars} aria-hidden>
      <svg className={styles.figure} viewBox="0 0 100 100" focusable="false">
        <defs>
          <linearGradient id={gradient} x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" style={{ stopColor: "var(--accent)" }} />
            <stop offset="1" style={{ stopColor: "color-mix(in srgb, var(--accent) 60%, white)" }} />
          </linearGradient>
          <filter id={glowBlur} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="14" />
          </filter>
          <filter id={sheenBlur} x="-50%" y="-50%" width="200%" height="200%">
            <feGaussianBlur stdDeviation="4" />
          </filter>
        </defs>
        <path className={styles.glow} d={SHAPE} fill={`url(#${gradient})`} filter={`url(#${glowBlur})`} />
        <path d={SHAPE} fill={`url(#${gradient})`} />
        <ellipse cx="36" cy="48" rx="11" ry="7" transform="rotate(-30 36 48)" fill="white" fillOpacity="0.35" filter={`url(#${sheenBlur})`} />
        <g className={styles.glance}>
          <g className={styles.blink}>
            <ellipse cx={50 - offset} cy="63" rx={w / 2} ry={h / 2} fill="white" />
            <ellipse cx={50 + offset} cy="63" rx={w / 2} ry={h / 2} fill="white" />
          </g>
        </g>
      </svg>
    </span>
  );
}
