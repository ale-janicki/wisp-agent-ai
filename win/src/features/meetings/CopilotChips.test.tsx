import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { CopilotPanel, NUDGE_LIFE_MS } from "./CopilotPanel";
import { copilot } from "./meetingsKit";

const chip = (n: number) => ({ id: `n${n}`, kind: "monologue", text: `Aviso ${n}` });
const panel = (list: ReturnType<typeof chip>[], onDismiss: (id: string) => void) => (
  <CopilotPanel copilot={copilot({ nudges: true, nudge_list: list })} brainSearch={false} onToggle={() => {}} onDismissNudge={onDismiss} onCheck={() => {}} onOpenHit={() => {}} />
);

afterEach(() => vi.useRealTimers());

describe("copilot chips", () => {
  it("each chip expires 30 s after it appeared, not after the last one did", async () => {
    vi.useFakeTimers();
    const dismissed: string[] = [];
    const view = render(panel([chip(1)], (id) => dismissed.push(id)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    view.rerender(panel([chip(1), chip(2)], (id) => dismissed.push(id)));
    expect(screen.getAllByRole("button", { name: "Dispensar aviso" })).toHaveLength(2);
    await act(async () => void (await vi.advanceTimersByTimeAsync(NUDGE_LIFE_MS - 20_000)));
    expect(dismissed).toEqual(["n1"]);
    await act(async () => void (await vi.advanceTimersByTimeAsync(20_000)));
    expect(dismissed).toEqual(["n1", "n2"]);
  });

  it("a chip dismissed early never fires its timer", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const dismissed: string[] = [];
    const view = render(panel([chip(1), chip(2)], (id) => dismissed.push(id)));
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    await user.click(screen.getAllByRole("button", { name: "Dispensar aviso" })[0]!);
    expect(dismissed).toEqual(["n1"]);
    view.rerender(panel([chip(2)], (id) => dismissed.push(id)));
    await act(async () => void (await vi.advanceTimersByTimeAsync(NUDGE_LIFE_MS + 100)));
    expect(dismissed).toEqual(["n1", "n2"]);
  });
});
