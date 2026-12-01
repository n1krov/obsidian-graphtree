import { describe, expect, it } from "vitest";
import {
  buildUpLink,
  getBaseName,
  getExpectedUpLinkForFile,
  getFolderNotePath,
  getMarkdownStem,
  getParentPath,
  getPathDepth,
  isFolderNotePath,
  isIgnoredPath,
  isValidFolderPath,
  normalizeVaultPath,
  parseIgnoredFoldersInput,
} from "../src/domain/paths";

describe("domain/paths", () => {
  it("normalizes vault paths consistently", () => {
    expect(normalizeVaultPath("/")).toBe("");
    expect(normalizeVaultPath("")).toBe("");
    expect(normalizeVaultPath("/proyectos/backend/")).toBe("proyectos/backend");
    expect(normalizeVaultPath("proyectos\\backend\\api.md")).toBe(
      "proyectos/backend/api.md",
    );
    expect(normalizeVaultPath("a//b///c")).toBe("a/b/c");
  });

  it("calculates path depth, parent, basename, and markdown stem", () => {
    expect(getPathDepth("")).toBe(0);
    expect(getPathDepth("proyectos")).toBe(1);
    expect(getPathDepth("proyectos/backend/api.md")).toBe(3);

    expect(getParentPath("proyectos/backend/api.md")).toBe("proyectos/backend");
    expect(getParentPath("proyectos")).toBe("");
    expect(getParentPath("")).toBe("");

    expect(getBaseName("proyectos/backend/api.md")).toBe("api.md");
    expect(getBaseName("proyectos/backend")).toBe("backend");

    expect(getMarkdownStem("proyectos/api.md")).toBe("api");
    expect(getMarkdownStem("proyectos/API.MD")).toBe("API");
    expect(getMarkdownStem("proyectos/diagram.png")).toBeNull();
    expect(getMarkdownStem(".md")).toBeNull();
  });

  it("ignores default folders (.obsidian, .git, .trash) and custom ignored folders with inheritance", () => {
    const custom = ["Templates/", "Archive/Old"];

    expect(isIgnoredPath(".obsidian/plugins/graphtree", custom)).toBe(true);
    expect(isIgnoredPath(".git/HEAD", custom)).toBe(true);
    expect(isIgnoredPath("subrepo/.git/config", custom)).toBe(true);
    expect(isIgnoredPath(".trash/old.md", custom)).toBe(true);

    expect(isIgnoredPath("Templates", custom)).toBe(true);
    expect(isIgnoredPath("Templates/daily/note.md", custom)).toBe(true);
    expect(isIgnoredPath("Archive/Old/2020/doc.md", custom)).toBe(true);

    expect(isIgnoredPath("Archive/New/doc.md", custom)).toBe(false);
    expect(isIgnoredPath("TemplatesExtra/doc.md", custom)).toBe(false);
    expect(isIgnoredPath("proyectos/Templates/doc.md", custom)).toBe(false);
  });

  it("identifies valid folders and Folder Notes", () => {
    const custom = ["Templates"];
    expect(isValidFolderPath("", custom)).toBe(false);
    expect(isValidFolderPath("Templates/sub", custom)).toBe(false);
    expect(isValidFolderPath("proyectos/backend", custom)).toBe(true);

    expect(getFolderNotePath("proyectos/backend")).toBe(
      "proyectos/backend/backend.md",
    );
    expect(getFolderNotePath("")).toBeNull();

    expect(isFolderNotePath("proyectos/proyectos.md", custom)).toBe(true);
    expect(isFolderNotePath("proyectos/backend/backend.md", custom)).toBe(true);
    expect(isFolderNotePath("proyectos/backend/api.md", custom)).toBe(false);
    expect(isFolderNotePath("proyectos.md", custom)).toBe(false);
    expect(isFolderNotePath("Templates/Templates.md", custom)).toBe(false);
  });

  it("builds unambiguous wikilinks with alias per ADR-004", () => {
    expect(buildUpLink("proyectos")).toBe("[[proyectos/proyectos|proyectos]]");
    expect(buildUpLink("proyectoA/docs")).toBe("[[proyectoA/docs/docs|docs]]");
    expect(buildUpLink("proyectoB/docs")).toBe("[[proyectoB/docs/docs|docs]]");
    expect(buildUpLink("")).toBeNull();
  });

  it("computes expected `up` action for every file category without self-links", () => {
    const custom = ["Templates"];

    // Regular markdown note inside nested folder
    expect(getExpectedUpLinkForFile("proyectoA/docs/guia.md", custom)).toEqual({
      action: "set",
      value: "[[proyectoA/docs/docs|docs]]",
    });

    // Nested Folder Note points to parent folder, never to itself
    expect(getExpectedUpLinkForFile("proyectoA/docs/docs.md", custom)).toEqual({
      action: "set",
      value: "[[proyectoA/proyectoA|proyectoA]]",
    });

    // Top-level Folder Note must NOT have `up`
    expect(getExpectedUpLinkForFile("proyectoA/proyectoA.md", custom)).toEqual({
      action: "remove",
    });

    // Root note must have `up` removed
    expect(getExpectedUpLinkForFile("suelta.md", custom)).toEqual({
      action: "remove",
    });

    // Non-markdown attachment ignored in v1
    expect(getExpectedUpLinkForFile("proyectoA/docs/spec.pdf", custom)).toEqual(
      { action: "ignore" },
    );

    // File in ignored folder -> strict non-intervention
    expect(getExpectedUpLinkForFile("Templates/nota.md", custom)).toEqual({
      action: "ignore",
    });
  });

  it("parses and deduplicates multiline ignored folders settings input", () => {
    expect(
      parseIgnoredFoldersInput(" Templates/ \n\nArchive\\Old/\nTemplates\n/"),
    ).toEqual(["Templates", "Archive/Old"]);
  });
});
