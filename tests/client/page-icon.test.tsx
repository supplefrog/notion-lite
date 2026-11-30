import { cleanup, fireEvent, render } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { PageIcon } from "../../src/components/Icons";

const page = { title: "Research", inbox: false, folder: false, expanded: false };

describe("PageIcon", () => {
  afterEach(cleanup);

  it.each(["https", "http"])("renders a decorative %s image", (protocol) => {
    const icon = `${protocol}://example.com/icon.svg`;
    const { container } = render(<PageIcon {...page} icon={icon} />);
    const image = container.querySelector<HTMLImageElement>("img.tree-icon-img");
    expect(image?.hasAttribute("data-notion")).toBe(false);
    expect(image?.getAttribute("src")).toBe(icon);
    expect(image?.getAttribute("alt")).toBe("");
    expect(image?.getAttribute("loading")).toBe("lazy");
    expect(image?.getAttribute("decoding")).toBe("async");
    expect(image?.getAttribute("referrerpolicy")).toBe("no-referrer");
    expect([image?.width, image?.height]).toEqual([19, 19]);
  });

  it.each([
    ["save_gray", "neutral"], ["lock_lightgray", "neutral"], ["inbox_blue", "color"],
    ["lock_orange", "color"], ["globe_green", "color"],
  ])("classifies Notion icon %s as %s", (name, tone) => {
    const { container } = render(<PageIcon {...page} icon={"https://www.notion.so/icons/" + name + ".svg?v=1"} />);
    expect(container.querySelector("img")?.getAttribute("data-notion")).toBe(tone);
  });

  it.each([
    ["Inbox", false, "blue"], ["Code snippets", false, "blue"],
    ["Private", true, "amber"], ["Journal", false, "amber"],
    ["Public", true, "green"], ["Checklist", false, "green"],
    ["Research", false, null], ["Research", true, null],
  ] as const)("renders the fallback for %s (folder: %s) with hue %s", (title, folder, hue) => {
    const { container } = render(<PageIcon {...page} title={title} folder={folder} icon={null} />);
    expect(container.querySelector("svg.page-icon")?.getAttribute("data-hue")).toBe(hue);
  });

  it("falls back after an expired image fails and loads a refreshed URL", () => {
    const expired = "https://example.com/icon.png?expired=1";
    const refreshed = "https://example.com/icon.png?refreshed=1";
    const { container, rerender } = render(<PageIcon {...page} icon={expired} />);
    fireEvent.error(container.querySelector("img")!);
    expect(container.querySelector("img")).toBeNull();
    expect(container.querySelector("svg.page-icon")).not.toBeNull();
    rerender(<PageIcon {...page} icon={refreshed} />);
    expect(container.querySelector("img.tree-icon-img")?.getAttribute("src")).toBe(refreshed);
  });

  it("renders Notion emoji as text and uses the fallback for absent icons", () => {
    const { container, rerender } = render(<PageIcon {...page} icon="📥" />);
    expect(container.querySelector(".tree-emoji")?.textContent).toBe("📥");
    rerender(<PageIcon {...page} icon={null} />);
    expect(container.querySelector("svg.page-icon")).not.toBeNull();
  });
});
