// biome-ignore-all lint/a11y/noNoninteractiveTabindex: the item viewport is a named scroll region that must take keyboard focus
import type { ReactNode } from "react";

/** The capped, keyboard-reachable viewport for task item rows. */
export function ContentTaskItemList({ children }: { children: ReactNode }) {
  return (
    <section
      className="max-h-[32rem] overflow-y-auto overscroll-contain focus-visible:outline-2 focus-visible:outline-offset-2"
      aria-label="任务项列表，最多显示十行，可滚动"
      tabIndex={0}
      data-testid="content-task-items-scroll"
    >
      <ul className="space-y-2" data-testid="content-task-items">
        {children}
      </ul>
    </section>
  );
}
