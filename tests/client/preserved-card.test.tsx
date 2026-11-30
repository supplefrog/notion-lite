import { cleanup, render } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { PreservedBlockCard } from "../../src/components/PreservedBlockCard";

afterEach(cleanup);

it.each([
  ["callout", "amber"], ["child_database", "blue"], ["bookmark", "rose"],
  ["child_page", null], ["table", null],
])("renders the %s label with hue %s", (notionType, hue) => {
  const { container } = render(<PreservedBlockCard
    block={{ kind: "opaque", id: "block", notionType, hasChildren: false, reason: "unsupported_type" }}
    pageUrl={null}
    onOpenPage={() => {}}
  />);
  expect(container.querySelector(".preserved-label")?.getAttribute("data-hue")).toBe(hue);
});
