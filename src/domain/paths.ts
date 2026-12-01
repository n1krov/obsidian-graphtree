export const DEFAULT_IGNORED_FOLDERS = [".obsidian", ".git", ".trash"] as const;

const DEFAULT_IGNORED_SEGMENTS = new Set<string>(DEFAULT_IGNORED_FOLDERS);

export type ExpectedUpLinkAction =
  | { action: "ignore" }
  | { action: "remove" }
  | { action: "set"; value: string };

/**
 * Normalizes a vault-relative path to POSIX format without leading/trailing slashes.
 * Root path normalizes to "".
 */
export function normalizeVaultPath(rawPath: string): string {
  return rawPath
    .replace(/\\/g, "/")
    .replace(/\/+/g, "/")
    .replace(/^\/+|\/+$/g, "");
}

export function isRootPath(path: string): boolean {
  return normalizeVaultPath(path) === "";
}

/**
 * Returns nesting depth: "" -> 0, "a" -> 1, "a/b" -> 2.
 */
export function getPathDepth(path: string): number {
  const normalized = normalizeVaultPath(path);
  if (normalized === "") {
    return 0;
  }
  return normalized.split("/").length;
}

export function getParentPath(path: string): string {
  const normalized = normalizeVaultPath(path);
  const lastSlash = normalized.lastIndexOf("/");
  if (lastSlash === -1) {
    return "";
  }
  return normalized.slice(0, lastSlash);
}

export function getBaseName(path: string): string {
  const normalized = normalizeVaultPath(path);
  if (normalized === "") {
    return "";
  }
  const lastSlash = normalized.lastIndexOf("/");
  return lastSlash === -1 ? normalized : normalized.slice(lastSlash + 1);
}

/**
 * Returns filename without ".md" extension if Markdown, otherwise null.
 */
export function getMarkdownStem(filePath: string): string | null {
  const baseName = getBaseName(filePath);
  if (baseName.length <= 3 || !baseName.toLowerCase().endsWith(".md")) {
    return null;
  }
  return baseName.slice(0, -3);
}

export function isMarkdownPath(filePath: string): boolean {
  return getMarkdownStem(filePath) !== null;
}

/**
 * Checks whether a path is inside a default ignored folder (.obsidian, .git, .trash)
 * or a user-configured ignored folder (including any descendant).
 */
export function isIgnoredPath(
  targetPath: string,
  customIgnoredFolders: readonly string[],
): boolean {
  const normalized = normalizeVaultPath(targetPath);
  if (normalized === "") {
    return false;
  }

  const segments = normalized.split("/");
  for (const segment of segments) {
    if (DEFAULT_IGNORED_SEGMENTS.has(segment)) {
      return true;
    }
  }

  for (const rawRule of customIgnoredFolders) {
    const rule = normalizeVaultPath(rawRule.trim());
    if (rule === "") {
      continue;
    }
    if (normalized === rule || normalized.startsWith(`${rule}/`)) {
      return true;
    }
  }

  return false;
}

export function isValidFolderPath(
  folderPath: string,
  customIgnoredFolders: readonly string[],
): boolean {
  return !isRootPath(folderPath) && !isIgnoredPath(folderPath, customIgnoredFolders);
}

/**
 * Returns the canonical Folder Note path for a folder: "a/b" -> "a/b/b.md".
 * Returns null for vault root.
 */
export function getFolderNotePath(folderPath: string): string | null {
  const normalized = normalizeVaultPath(folderPath);
  if (normalized === "") {
    return null;
  }
  const folderName = getBaseName(normalized);
  return `${normalized}/${folderName}.md`;
}

/**
 * Determines if a file path is the Folder Note of a valid (non-root, non-ignored) folder.
 */
export function isFolderNotePath(
  filePath: string,
  customIgnoredFolders: readonly string[],
): boolean {
  const stem = getMarkdownStem(filePath);
  if (stem === null) {
    return false;
  }

  const parentPath = getParentPath(filePath);
  if (!isValidFolderPath(parentPath, customIgnoredFolders)) {
    return false;
  }

  return stem === getBaseName(parentPath);
}

/**
 * Builds an unambiguous wikilink with alias per ADR-004:
 * "proyectoA/docs" -> "[[proyectoA/docs/docs|docs]]"
 */
export function buildUpLink(targetFolderPath: string): string | null {
  const normalized = normalizeVaultPath(targetFolderPath);
  if (normalized === "") {
    return null;
  }
  const folderName = getBaseName(normalized);
  return `[[${normalized}/${folderName}|${folderName}]]`;
}

/**
 * Computes the expected frontmatter `up` mutation for any file path according to Spec 01.
 */
export function getExpectedUpLinkForFile(
  filePath: string,
  customIgnoredFolders: readonly string[],
): ExpectedUpLinkAction {
  const normalized = normalizeVaultPath(filePath);
  if (!isMarkdownPath(normalized)) {
    return { action: "ignore" };
  }

  // Strict non-intervention inside ignored folders (Spec 01 §6.8)
  if (isIgnoredPath(normalized, customIgnoredFolders)) {
    return { action: "ignore" };
  }

  const parentPath = getParentPath(normalized);
  if (isRootPath(parentPath)) {
    return { action: "remove" };
  }

  if (isFolderNotePath(normalized, customIgnoredFolders)) {
    const grandParentPath = getParentPath(parentPath);
    if (isRootPath(grandParentPath)) {
      return { action: "remove" };
    }
    if (!isValidFolderPath(grandParentPath, customIgnoredFolders)) {
      return { action: "ignore" };
    }
    const link = buildUpLink(grandParentPath);
    return link === null ? { action: "remove" } : { action: "set", value: link };
  }

  const link = buildUpLink(parentPath);
  return link === null ? { action: "remove" } : { action: "set", value: link };
}

/**
 * Parses multiline user settings text into a deduplicated list of normalized folder paths.
 */
export function parseIgnoredFoldersInput(raw: string): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const line of raw.split(/\r?\n/)) {
    const normalized = normalizeVaultPath(line.trim());
    if (normalized === "" || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    result.push(normalized);
  }

  return result;
}

/**
 * Checks if `childPath` is equal to or nested inside `parentPath`.
 */
export function isPathInside(childPath: string, parentPath: string): boolean {
  const child = normalizeVaultPath(childPath);
  const parent = normalizeVaultPath(parentPath);
  if (parent === "") {
    return child !== "";
  }
  return child === parent || child.startsWith(`${parent}/`);
}
