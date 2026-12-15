import { useEffect, useState } from "react";
import { createClient } from "../api/client";
import type { Persona, SidecarInfo } from "../api/types";

const REFRESH_MS = 30_000;

export const defaultPersona: Persona = { name: "Wisp", user: "", avatar: null };

const same = (a: Persona, b: Persona) => a.name === b.name && a.user === b.user && a.avatar === b.avatar;

/**
 * The persona (name, how it calls the user, picture as a data URL) read from `/persona`, again every 30 s and when `refreshKey`
 * changes. The pill, the sidebar header, Início and Conversa all take it from here.
 */
export function usePersona(info: SidecarInfo | null, fetchImpl: typeof fetch | undefined, refreshKey?: unknown): Persona {
  const [persona, setPersona] = useState<Persona>(defaultPersona);

  useEffect(() => {
    if (!info) return;
    const client = createClient(info, fetchImpl);
    let alive = true;
    const load = () =>
      client.persona().then(
        (next) => alive && setPersona((old) => (same(old, next) ? old : next)),
        () => undefined,
      );
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [info, fetchImpl, refreshKey]);

  return persona;
}
