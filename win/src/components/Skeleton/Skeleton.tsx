import type { CSSProperties } from "react";
import styles from "./Skeleton.module.css";

type Props = {
  width?: number | string;
  height?: number | string;
  radius?: number;
  className?: string;
};

export function Skeleton({ width, height, radius = 10, className }: Props) {
  const style: CSSProperties = { width, height, borderRadius: radius };
  return <span className={[styles.root, className].filter(Boolean).join(" ")} style={style} aria-hidden />;
}

export function SkeletonLines({ count = 4, lineHeight = 12 }: { count?: number; lineHeight?: number }) {
  return (
    <div className={styles.lines} role="status" aria-label="Carregando">
      {Array.from({ length: count }, (_, index) => (
        <Skeleton key={index} radius={4} height={lineHeight} className={index === count - 1 ? styles.last : styles.line} />
      ))}
    </div>
  );
}
