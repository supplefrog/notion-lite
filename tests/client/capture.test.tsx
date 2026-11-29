import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { QuickCaptureModal } from "../../src/components/QuickCaptureModal";
import { makePage, makeTree } from "./fixtures";

vi.mock("../../src/components/Modal", () => ({
  Modal: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

const tree = makeTree(makePage("active", "Active page"), makePage("target", "Target page"));

describe("capture destination", () => {
  afterEach(cleanup);

  it.each([
    { activePageId: "active", initialParentId: undefined, expected: "active" },
    { activePageId: null, initialParentId: undefined, expected: "inbox" },
    { activePageId: "active", initialParentId: "target", expected: "target" },
  ])("submits to $expected", ({ activePageId, initialParentId, expected }) => {
    const onCreate = vi.fn();
    render(<QuickCaptureModal tree={tree} activePageId={activePageId} initialParentId={initialParentId}
      open close={() => {}} onExited={() => {}} onCreate={onCreate} />);
    expect((screen.getByLabelText("Save to") as HTMLSelectElement).value).toBe(expected);
    fireEvent.click(screen.getByRole("button", { name: "Create note" }));
    expect(onCreate).toHaveBeenCalledWith({ parentId: expected, title: "", markdown: "" });
  });

  it("can switch to Inbox in one tap and hides the redundant chip", () => {
    render(<QuickCaptureModal tree={tree} activePageId="active" open close={() => {}} onExited={() => {}} onCreate={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Inbox" }));
    expect((screen.getByLabelText("Save to") as HTMLSelectElement).value).toBe("inbox");
    expect(screen.queryByRole("button", { name: "Inbox" })).toBeNull();
  });
});
