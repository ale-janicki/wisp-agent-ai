import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { Readiness } from "../../api/types";
import { Onboarding } from "./Onboarding";

const missing: Readiness = {
  state: "claudeMissing",
  title: "O Claude Code não está instalado",
  detail: "Instale o Claude Code para conversar com o Wisp.",
  action: "settings",
  blocks: true,
};

function mount(readiness: Readiness) {
  const onSettings = vi.fn();
  const onRecheck = vi.fn();
  render(<Onboarding readiness={readiness} onSettings={onSettings} onRecheck={onRecheck} />);
  return { onSettings, onRecheck };
}

describe("Conversa onboarding", () => {
  it("says what is missing and offers Ajustes and a new check", async () => {
    const { onSettings, onRecheck } = mount(missing);
    const region = screen.getByRole("region", { name: "Configuração do chat" });
    expect(region).toHaveTextContent("O Claude Code não está instalado");
    expect(region).toHaveTextContent("Instale o Claude Code para conversar com o Wisp.");
    await userEvent.click(screen.getByRole("button", { name: "Abrir Ajustes > Modelo" }));
    expect(onSettings).toHaveBeenCalledTimes(1);
    await userEvent.click(screen.getByRole("button", { name: "Verificar de novo" }));
    expect(onRecheck).toHaveBeenCalledTimes(1);
  });

  it("leaves out the Ajustes button when nothing there can fix it", () => {
    mount({ ...missing, state: "localChecking", title: "Verificando a IA local", detail: "Já volto.", action: null });
    expect(screen.queryByRole("button", { name: /Abrir Ajustes/ })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Verificar de novo" })).toBeInTheDocument();
  });
});
