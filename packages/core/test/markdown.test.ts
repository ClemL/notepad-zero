// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderMarkdown } from "../src/viewers/markdown";

describe("work item links", () => {
  it("link nothing until an organization and a project are set", () => {
    expect(renderMarkdown("See AB#2242.", { linkWorkItems: true, organization: "", project: "" })).not.toContain("sp-workitem");
  });

  it("link #1234 and AB#1234 to the organization's project", () => {
    const html = renderMarkdown("See AB#2242.", { linkWorkItems: true, organization: "contoso", project: "Ops" });
    expect(html).toContain('href="https://dev.azure.com/contoso/Ops/_workitems/edit/2242"');
  });
});
