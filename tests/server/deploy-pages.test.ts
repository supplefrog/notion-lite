import { describe, expect, it } from "vitest";
// @ts-expect-error The deploy entry point runs directly in Node as JavaScript.
import { selectDeploymentsToPrune } from "../../scripts/deploy-pages.mjs";

const production = { Id: "new-production", Environment: "Production", Status: "just now" };
const oldProduction = { Id: "old-production", Environment: "Production", Status: "2 days ago" };
const oldPreview = { Id: "old-preview", Environment: "Preview", Status: "1 day ago" };

describe("Pages deployment pruning", () => {
  it("keeps the new production deployment and returns older snapshots of either environment", () => {
    expect(selectDeploymentsToPrune([production, oldPreview, oldProduction], production.Id))
      .toEqual({ keepId: production.Id, pruneIds: [oldPreview.Id, oldProduction.Id] });
    expect(selectDeploymentsToPrune([production], production.Id)).toEqual({ keepId: production.Id, pruneIds: [] });
  });

  it("keeps a newer successful production and preserves newer previews and unconfirmed deployments", () => {
    const newerProduction = { ...production, Id: "newer-production", Status: "1 minute ago" };
    const inFlight = { ...production, Id: "in-flight", Status: "Active" };
    const newerPreview = { ...oldPreview, Id: "newer-preview" };
    expect(selectDeploymentsToPrune([inFlight, newerPreview, newerProduction, production, oldProduction], production.Id))
      .toEqual({ keepId: newerProduction.Id, pruneIds: [production.Id, oldProduction.Id] });
  });

  it("refuses to prune unless this run's successful production deployment is in the list", () => {
    for (const rows of [
      [oldProduction],
      [{ ...production, Status: "Active" }, oldProduction],
      [{ ...production, Status: "Failure" }, oldProduction],
      [{ ...production, Environment: "Preview" }, oldProduction],
    ]) {
      expect(() => selectDeploymentsToPrune(rows, production.Id)).toThrow("confirmed Production");
    }
    expect(() => selectDeploymentsToPrune([{ id: production.Id }], production.Id)).toThrow("list format");
  });
});
