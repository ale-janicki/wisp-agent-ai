import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ScheduleView } from "./ScheduleView";

const NOW = new Date(2026, 11, 3, 10, 0);
const props = (over: Partial<Parameters<typeof ScheduleView>[0]> = {}) => ({
  anchor: new Date(2026, 11, 3),
  from: new Date(2026, 11, 3),
  to: new Date(2027, 0, 17),
  events: [],
  now: NOW,
  selectedId: null,
  calendarTitle: () => undefined,
  colorOf: () => "#4285f4",
  loading: false,
  onSelect: () => {},
  onJoin: () => {},
  onMoreLater: () => {},
  onMoreEarlier: () => {},
  ...over,
});

describe("ScheduleView: earlier days", () => {
  it("asks once for earlier days however many scroll events come before the range widens", async () => {
    const onMoreEarlier = vi.fn();
    const view = render(<ScheduleView {...props({ onMoreEarlier })} />);
    await waitFor(() => expect(onMoreEarlier).toHaveBeenCalledTimes(1));
    const list = screen.getByLabelText("quinta-feira, 3 de dezembro").parentElement!;
    for (let i = 0; i < 4; i++) fireEvent.scroll(list);
    fireEvent.wheel(list, { deltaY: -50 });
    expect(onMoreEarlier).toHaveBeenCalledTimes(1);

    view.rerender(<ScheduleView {...props({ onMoreEarlier, from: new Date(2026, 10, 3) })} />);
    fireEvent.scroll(list);
    fireEvent.scroll(list);
    expect(onMoreEarlier).toHaveBeenCalledTimes(2);
  });
});
