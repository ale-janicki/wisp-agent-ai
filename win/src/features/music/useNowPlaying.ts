import { useCallback, useEffect, useState } from "react";
import { useRichApi } from "../home/richApi";
import type { Now } from "./types";

const POLL_MS = 1000;
/** A cover that was not ready is asked for again after this long (the Mac retries after 30 s). */
export const ARTWORK_RETRY_MS = 30_000;

export function useNowPlaying() {
  const api = useRichApi("music");
  const [now, setNow] = useState<Now | null>(null);
  const [art, setArt] = useState<{ key: string; url: string | null } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const key = now?.track?.key;

  const refresh = useCallback(() => api.get<Now>("/now").then(setNow).catch(() => {}), [api]);
  useEffect(() => {
    void refresh();
    const timer = setInterval(() => void refresh(), POLL_MS);
    return () => clearInterval(timer);
  }, [refresh]);

  useEffect(() => {
    if (!key) return;
    let alive = true;
    let retry: ReturnType<typeof setTimeout> | undefined;
    api
      .get<{ data_url: string | null }>("/artwork", { key })
      .then((r) => {
        if (!alive) return;
        setArt({ key, url: r.data_url });
        if (r.data_url === null) retry = setTimeout(() => setAttempt((n) => n + 1), ARTWORK_RETRY_MS);
      })
      .catch(() => {});
    return () => {
      alive = false;
      clearTimeout(retry);
    };
  }, [api, key, attempt]);

  const press = useCallback(
    (action: "previous" | "playpause" | "next") => void api.post("/control", { action }).then(refresh).catch(() => {}),
    [api, refresh],
  );
  const artwork = key && art?.key === key ? art.url : null;
  const artworkLoading = Boolean(key) && art?.key !== key;
  return { now, artwork, artworkLoading, press };
}
