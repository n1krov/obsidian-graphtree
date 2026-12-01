import { describe, expect, it, vi } from "vitest";
import { DebouncedEventQueue } from "../src/domain/event-queue";
import {
  getBaseName,
  getParentPath,
  isPathInside,
  normalizeVaultPath,
} from "../src/domain/paths";
import { InternalOperationGuard } from "../src/services/internal-guard";
import {
  type DeleteFolderDecision,
  TreeSyncService,
  type VaultFileNode,
  type VaultFolderNode,
  type VaultGateway,
  type VaultNode,
} from "../src/services/tree-sync-service";

interface StoredFile {
  frontmatter: Record<string, unknown>;
  body: string;
  corruptYaml?: boolean;
}

function parseInitialMarkdown(content: string): StoredFile {
  const fmMatch = content.match(/^---\n([\s\S]*?)\n---\n?([\s\S]*)$/);
  if (!fmMatch) {
    return { frontmatter: {}, body: content };
  }
  const frontmatter: Record<string, unknown> = {};
  const yamlBlock = fmMatch[1] ?? "";
  for (const line of yamlBlock.split("\n")) {
    const colon = line.indexOf(":");
    if (colon === -1) {
      continue;
    }
    const key = line.slice(0, colon).trim();
    const rawVal = line.slice(colon + 1).trim();
    frontmatter[key] = rawVal.replace(/^"(.*)"$/, "$1");
  }
  return { frontmatter, body: fmMatch[2] ?? "" };
}

class FakeVault implements VaultGateway {
  readonly folders = new Set<string>([""]);
  readonly files = new Map<string, StoredFile>();
  readonly notices: string[] = [];
  readonly errors: Array<{ message: string; error: unknown }> = [];
  readonly trashedFolders: string[] = [];

  autoUpdateInternalLinks = false;

  private readonly queue: DebouncedEventQueue;
  private readonly guard: InternalOperationGuard;

  constructor(queue: DebouncedEventQueue, guard: InternalOperationGuard) {
    this.queue = queue;
    this.guard = guard;
  }

  // --- Helpers to simulate user / OS actions emitting Obsidian Vault events ---

  userCreateFolder(path: string, emitEvent = true): void {
    const normalized = normalizeVaultPath(path);
    this.ensureParentFolders(normalized);
    this.folders.add(normalized);
    if (emitEvent && !this.guard.isSuppressed(normalized)) {
      this.queue.enqueue({ type: "folder-create", path: normalized });
    }
  }

  userCreateFile(
    path: string,
    opts: {
      frontmatter?: Record<string, unknown>;
      body?: string;
      corruptYaml?: boolean;
      emitEvent?: boolean;
    } = {},
  ): void {
    const normalized = normalizeVaultPath(path);
    this.ensureParentFolders(getParentPath(normalized));
    this.files.set(normalized, {
      frontmatter: { ...(opts.frontmatter ?? {}) },
      body: opts.body ?? "",
      corruptYaml: opts.corruptYaml,
    });
    if ((opts.emitEvent ?? true) && !this.guard.isSuppressed(normalized)) {
      this.queue.enqueue({ type: "file-create", path: normalized });
    }
  }

  userRenameFile(oldPath: string, newPath: string): void {
    const from = normalizeVaultPath(oldPath);
    const to = normalizeVaultPath(newPath);
    const stored = this.files.get(from);
    if (!stored) {
      throw new Error(`File not found: ${from}`);
    }
    this.files.delete(from);
    this.ensureParentFolders(getParentPath(to));
    this.files.set(to, stored);

    if (!this.guard.isSuppressed(from) && !this.guard.isSuppressed(to)) {
      this.queue.enqueue({ type: "file-rename", oldPath: from, path: to });
    }
  }

  userRenameFolder(oldPath: string, newPath: string): void {
    const from = normalizeVaultPath(oldPath);
    const to = normalizeVaultPath(newPath);
    if (!this.folders.has(from)) {
      throw new Error(`Folder not found: ${from}`);
    }

    const folderMoves: Array<{ oldPath: string; newPath: string }> = [];
    for (const f of Array.from(this.folders)) {
      if (f === from || f.startsWith(`${from}/`)) {
        const updated = f === from ? to : `${to}${f.slice(from.length)}`;
        folderMoves.push({ oldPath: f, newPath: updated });
      }
    }
    for (const move of folderMoves) {
      this.folders.delete(move.oldPath);
      this.folders.add(move.newPath);
    }

    const fileMoves: Array<{ oldPath: string; newPath: string }> = [];
    for (const [fPath, data] of Array.from(this.files.entries())) {
      if (fPath.startsWith(`${from}/`)) {
        const updated = `${to}${fPath.slice(from.length)}`;
        this.files.delete(fPath);
        this.files.set(updated, data);
        fileMoves.push({ oldPath: fPath, newPath: updated });
      }
    }

    // Obsidian emits cascading rename events for folder and all descendants
    for (const move of folderMoves) {
      if (
        !this.guard.isSuppressed(move.oldPath) &&
        !this.guard.isSuppressed(move.newPath)
      ) {
        this.queue.enqueue({
          type: "folder-rename",
          oldPath: move.oldPath,
          path: move.newPath,
        });
      }
    }
    for (const move of fileMoves) {
      if (
        !this.guard.isSuppressed(move.oldPath) &&
        !this.guard.isSuppressed(move.newPath)
      ) {
        this.queue.enqueue({
          type: "file-rename",
          oldPath: move.oldPath,
          path: move.newPath,
        });
      }
    }
  }

  userDeleteFile(path: string): void {
    const normalized = normalizeVaultPath(path);
    this.files.delete(normalized);
    if (!this.guard.isSuppressed(normalized)) {
      this.queue.enqueue({ type: "file-delete", path: normalized });
    }
  }

  userDeleteFolder(path: string): void {
    const normalized = normalizeVaultPath(path);
    // Simulate Obsidian firing child file-delete events BEFORE removing the folder
    for (const fPath of Array.from(this.files.keys())) {
      if (isPathInside(fPath, normalized)) {
        this.files.delete(fPath);
        if (!this.guard.isSuppressed(fPath)) {
          this.queue.enqueue({ type: "file-delete", path: fPath });
        }
      }
    }
    for (const folder of Array.from(this.folders)) {
      if (isPathInside(folder, normalized)) {
        this.folders.delete(folder);
      }
    }
  }

  // --- VaultGateway implementation ---

  getNodeByPath(path: string): VaultNode | null {
    const normalized = normalizeVaultPath(path);
    if (this.files.has(normalized)) {
      return this.buildFileNode(normalized);
    }
    if (this.folders.has(normalized)) {
      return this.buildFolderNode(normalized);
    }
    return null;
  }

  async createFile(path: string, content: string): Promise<VaultFileNode> {
    const normalized = normalizeVaultPath(path);
    if (this.files.has(normalized)) {
      throw new Error(`File already exists: ${normalized}`);
    }
    this.files.set(normalized, parseInitialMarkdown(content));
    if (!this.guard.isSuppressed(normalized)) {
      this.queue.enqueue({ type: "file-create", path: normalized });
    }
    return this.buildFileNode(normalized);
  }

  async renameNode(path: string, newPath: string): Promise<void> {
    const from = normalizeVaultPath(path);
    const to = normalizeVaultPath(newPath);
    const stored = this.files.get(from);
    if (!stored) {
      throw new Error(`Cannot rename missing node: ${from}`);
    }
    if (this.files.has(to)) {
      throw new Error(`Target already exists: ${to}`);
    }
    this.files.delete(from);
    this.files.set(to, stored);

    if (this.autoUpdateInternalLinks && from.endsWith(".md") && to.endsWith(".md")) {
      const oldTarget = from.slice(0, -3);
      const newTarget = to.slice(0, -3);
      for (const file of this.files.values()) {
        if (typeof file.frontmatter.up === "string") {
          // Simulates real Obsidian behavior: updates path but leaves alias text unchanged
          file.frontmatter.up = file.frontmatter.up.replace(
            `[[${oldTarget}|`,
            `[[${newTarget}|`,
          );
        }
      }
    }

    if (!this.guard.isSuppressed(from) && !this.guard.isSuppressed(to)) {
      this.queue.enqueue({ type: "file-rename", oldPath: from, path: to });
    }
  }

  async processFrontMatter(
    filePath: string,
    updater: (frontmatter: Record<string, unknown>) => void,
  ): Promise<void> {
    const normalized = normalizeVaultPath(filePath);
    const stored = this.files.get(normalized);
    if (!stored) {
      return;
    }
    if (stored.corruptYaml) {
      throw new Error("Invalid YAML frontmatter");
    }
    updater(stored.frontmatter);
  }

  async trashFolder(folderPath: string): Promise<void> {
    const normalized = normalizeVaultPath(folderPath);
    this.trashedFolders.push(normalized);
    this.userDeleteFolder(normalized);
  }

  notify(message: string): void {
    this.notices.push(message);
  }

  logError(message: string, error: unknown): void {
    this.errors.push({ message, error });
  }

  private ensureParentFolders(folderPath: string): void {
    const normalized = normalizeVaultPath(folderPath);
    if (normalized === "") {
      return;
    }
    const parts = normalized.split("/");
    let current = "";
    for (const part of parts) {
      current = current === "" ? part : `${current}/${part}`;
      this.folders.add(current);
    }
  }

  private buildFileNode(path: string): VaultFileNode {
    const base = getBaseName(path);
    const dot = base.lastIndexOf(".");
    const extension = dot === -1 ? "" : base.slice(dot + 1);
    const basename = dot === -1 ? base : base.slice(0, dot);
    return {
      kind: "file",
      path,
      extension,
      basename,
      parentPath: getParentPath(path),
    };
  }

  private buildFolderNode(path: string): VaultFolderNode {
    const children: Array<VaultFileNode | VaultFolderNode> = [];
    for (const fPath of this.files.keys()) {
      if (getParentPath(fPath) === path) {
        children.push(this.buildFileNode(fPath));
      }
    }
    for (const folder of this.folders) {
      if (folder !== "" && getParentPath(folder) === path) {
        children.push(this.buildFolderNode(folder));
      }
    }
    return {
      kind: "folder",
      path,
      name: getBaseName(path),
      parentPath: getParentPath(path),
      isRoot: path === "",
      children,
    };
  }
}

function createHarness(options?: {
  ignoredFolders?: string[];
  onDeletePrompt?: (folderPath: string) => Promise<DeleteFolderDecision>;
}) {
  const ignoredFolders = options?.ignoredFolders ?? [];
  const promptSpy = vi.fn(
    options?.onDeletePrompt ?? (async () => "recreate" as DeleteFolderDecision),
  );
  const guard = new InternalOperationGuard(0);

  let service!: TreeSyncService;
  const queue = new DebouncedEventQueue(200, async (batch) => {
    await service.processBatch(batch);
  });

  const vault = new FakeVault(queue, guard);
  service = new TreeSyncService(vault, guard, () => ignoredFolders, promptSpy);

  return { vault, queue, guard, service, promptSpy };
}

describe("TreeSyncService — Spec 01 Acceptance Criteria", () => {
  it("AC-02 & AC-03: creates top-level Folder Note without `up` and nested Folder Note with parent `up`", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    await queue.flushNow();

    const topNote = vault.files.get("proyectos/proyectos.md");
    expect(topNote).toBeDefined();
    expect(topNote?.frontmatter).toEqual({});

    const childNote = vault.files.get("proyectos/backend/backend.md");
    expect(childNote).toBeDefined();
    expect(childNote?.frontmatter).toEqual({
      up: "[[proyectos/proyectos|proyectos]]",
    });
  });

  it("AC-04: links created Markdown notes to parent Folder Note without altering body and ignores non-Markdown", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFile("proyectos/backend/api.md", {
      frontmatter: { tags: ["rest"] },
      body: "# API\n\nContenido intacto.",
    });
    vault.userCreateFile("proyectos/backend/diagrama.png", {
      body: "binary",
    });
    await queue.flushNow();

    const api = vault.files.get("proyectos/backend/api.md");
    expect(api?.frontmatter).toEqual({
      tags: ["rest"],
      up: "[[proyectos/backend/backend|backend]]",
    });
    expect(api?.body).toBe("# API\n\nContenido intacto.");

    const png = vault.files.get("proyectos/backend/diagrama.png");
    expect(png?.frontmatter).toEqual({});
  });

  it("AC-05 & AC-06: updates `up` when moving between folders and removes `up` when moving to root", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFolder("proyectos/frontend");
    vault.userCreateFile("proyectos/backend/api.md", {
      frontmatter: { status: "draft" },
      body: "Body preserved",
    });
    await queue.flushNow();

    // AC-05: move backend -> frontend
    vault.userRenameFile("proyectos/backend/api.md", "proyectos/frontend/api.md");
    await queue.flushNow();

    expect(vault.files.get("proyectos/frontend/api.md")?.frontmatter).toEqual({
      status: "draft",
      up: "[[proyectos/frontend/frontend|frontend]]",
    });

    // AC-06: move frontend -> root
    vault.userRenameFile("proyectos/frontend/api.md", "api.md");
    await queue.flushNow();

    const rootApi = vault.files.get("api.md");
    expect(rootApi?.frontmatter).toEqual({ status: "draft" });
    expect("up" in (rootApi?.frontmatter ?? {})).toBe(false);
    expect(rootApi?.body).toBe("Body preserved");
  });

  it("AC-07: renames Folder Note and reconciles direct children + nested subfolders even with autoUpdateInternalLinks disabled", async () => {
    const { vault, queue } = createHarness();
    vault.autoUpdateInternalLinks = false;

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFolder("proyectos/backend/auth");
    vault.userCreateFile("proyectos/backend/api.md");
    vault.userCreateFile("proyectos/backend/auth/jwt.md");
    await queue.flushNow();

    vault.userRenameFolder("proyectos/backend", "proyectos/servicios");
    await queue.flushNow();

    expect(vault.files.has("proyectos/servicios/backend.md")).toBe(false);
    expect(vault.files.get("proyectos/servicios/servicios.md")?.frontmatter).toEqual({
      up: "[[proyectos/proyectos|proyectos]]",
    });
    expect(vault.files.get("proyectos/servicios/api.md")?.frontmatter).toEqual({
      up: "[[proyectos/servicios/servicios|servicios]]",
    });
    expect(
      vault.files.get("proyectos/servicios/auth/auth.md")?.frontmatter,
    ).toEqual({
      up: "[[proyectos/servicios/servicios|servicios]]",
    });
    expect(
      vault.files.get("proyectos/servicios/auth/jwt.md")?.frontmatter,
    ).toEqual({
      up: "[[proyectos/servicios/auth/auth|auth]]",
    });
  });

  it("AC-07 (top-level rename with deep nested subfolders): updates entire subtree without false Folder Note reverts", async () => {
    const { vault, queue } = createHarness();
    vault.autoUpdateInternalLinks = false;

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFolder("proyectos/backend/auth");
    vault.userCreateFile("proyectos/backend/auth/jwt.md");
    await queue.flushNow();

    vault.userRenameFolder("proyectos", "trabajo");
    await queue.flushNow();

    expect(vault.notices).toEqual([]);
    expect(vault.files.has("trabajo/proyectos.md")).toBe(false);
    expect(vault.files.get("trabajo/trabajo.md")?.frontmatter).toEqual({});
    expect(vault.files.get("trabajo/backend/backend.md")?.frontmatter).toEqual({
      up: "[[trabajo/trabajo|trabajo]]",
    });
    expect(
      vault.files.get("trabajo/backend/auth/auth.md")?.frontmatter,
    ).toEqual({
      up: "[[trabajo/backend/backend|backend]]",
    });
    expect(
      vault.files.get("trabajo/backend/auth/jwt.md")?.frontmatter,
    ).toEqual({
      up: "[[trabajo/backend/auth/auth|auth]]",
    });
  });

  it("AC-07 (collision edge case 6.4): does not overwrite existing file when folder rename collides with an existing note", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("carpeta1");
    vault.userCreateFile("carpeta1/nuevoNombre.md", {
      body: "User precious content",
    });
    await queue.flushNow();

    vault.userRenameFolder("carpeta1", "nuevoNombre");
    await queue.flushNow();

    expect(vault.files.get("nuevoNombre/nuevoNombre.md")?.body).toBe(
      "User precious content",
    );
    expect(vault.files.has("nuevoNombre/carpeta1.md")).toBe(true);
    expect(vault.notices.some((n) => n.includes("already exists"))).toBe(true);
  });

  it("AC-07 (interactive Untitled creation): handles folder create + rename inside the same debounce window", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("Untitled");
    vault.userRenameFolder("Untitled", "Clientes");
    await queue.flushNow();

    expect(vault.files.has("Clientes/Clientes.md")).toBe(true);
    expect(vault.files.get("Clientes/Clientes.md")?.frontmatter).toEqual({});
  });

  it("AC-08: reverts manual rename and manual move of a Folder Note without infinite loop and shows Notice", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("otros");
    await queue.flushNow();

    // Manual rename in same folder
    vault.userRenameFile("proyectos/proyectos.md", "proyectos/indice.md");
    await queue.flushNow();

    expect(vault.files.has("proyectos/proyectos.md")).toBe(true);
    expect(vault.files.has("proyectos/indice.md")).toBe(false);
    expect(vault.notices.length).toBe(1);

    // Manual move to another folder
    vault.userRenameFile("proyectos/proyectos.md", "otros/proyectos.md");
    await queue.flushNow();

    expect(vault.files.has("proyectos/proyectos.md")).toBe(true);
    expect(vault.files.has("otros/proyectos.md")).toBe(false);
    expect(vault.notices.length).toBe(2);
  });

  it("AC-09: prompts modal on Folder Note delete and recreates index when user cancels", async () => {
    const { vault, queue, promptSpy } = createHarness({
      onDeletePrompt: async () => "recreate",
    });

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFile("proyectos/backend/api.md", { body: "Keep me" });
    await queue.flushNow();

    vault.userDeleteFile("proyectos/backend/backend.md");
    await queue.flushNow();

    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(promptSpy).toHaveBeenCalledWith("proyectos/backend");
    expect(vault.files.get("proyectos/backend/backend.md")?.frontmatter).toEqual({
      up: "[[proyectos/proyectos|proyectos]]",
    });
    expect(vault.files.get("proyectos/backend/api.md")?.body).toBe("Keep me");
  });

  it("AC-10: trashes entire folder when user confirms deletion without triggering cascading modals for subfolders", async () => {
    const { vault, queue, promptSpy } = createHarness({
      onDeletePrompt: async () => "trash",
    });

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFolder("proyectos/frontend");
    vault.userCreateFile("proyectos/backend/api.md");
    await queue.flushNow();

    vault.userDeleteFile("proyectos/proyectos.md");
    await queue.flushNow();
    // Flush again in case any cascading delete slipped into queue
    await queue.flushNow();

    expect(promptSpy).toHaveBeenCalledTimes(1);
    expect(promptSpy).toHaveBeenCalledWith("proyectos");
    expect(vault.trashedFolders).toEqual(["proyectos"]);
    expect(vault.folders.has("proyectos")).toBe(false);
    expect(vault.folders.has("proyectos/backend")).toBe(false);
    expect(vault.files.size).toBe(0);
  });

  it("AC-11: normal folder deletion does NOT open any modal or recreate zombie files", async () => {
    const { vault, queue, promptSpy } = createHarness();

    vault.userCreateFolder("proyectos");
    vault.userCreateFolder("proyectos/backend");
    vault.userCreateFile("proyectos/backend/api.md");
    await queue.flushNow();

    vault.userDeleteFolder("proyectos");
    await queue.flushNow();

    expect(promptSpy).not.toHaveBeenCalled();
    expect(vault.folders.has("proyectos")).toBe(false);
    expect(vault.files.size).toBe(0);
  });

  it("AC-12: respects default and custom ignored folders with inheritance and strict non-intervention", async () => {
    const { vault, queue } = createHarness({
      ignoredFolders: ["Templates"],
    });

    vault.userCreateFolder(".obsidian/plugins");
    vault.userCreateFolder(".git/refs");
    vault.userCreateFolder(".trash/old");
    vault.userCreateFolder("Templates");
    vault.userCreateFolder("Templates/sub");
    vault.userCreateFile("Templates/sub/plantilla.md", {
      frontmatter: { custom: true },
    });
    vault.userCreateFolder("proyectos");
    vault.userCreateFile("proyectos/nota.md");
    await queue.flushNow();

    expect(vault.files.has(".obsidian/plugins/plugins.md")).toBe(false);
    expect(vault.files.has(".git/refs/refs.md")).toBe(false);
    expect(vault.files.has(".trash/old/old.md")).toBe(false);
    expect(vault.files.has("Templates/Templates.md")).toBe(false);
    expect(vault.files.has("Templates/sub/sub.md")).toBe(false);
    expect(vault.files.get("Templates/sub/plantilla.md")?.frontmatter).toEqual({
      custom: true,
    });

    // Moving a managed note into an ignored folder leaves its frontmatter untouched
    vault.userRenameFile("proyectos/nota.md", "Templates/nota.md");
    await queue.flushNow();
    expect(vault.files.get("Templates/nota.md")?.frontmatter).toEqual({
      up: "[[proyectos/proyectos|proyectos]]",
    });
  });

  it("AC-13: processes bulk out-of-order tree paste (4 levels, 24 notes) topologically with zero self-links", async () => {
    const { vault, queue } = createHarness();

    // Emit deepest files & folders FIRST (worst-case OS paste ordering)
    const dirs = ["a", "a/b", "a/b/c", "a/b/c/d"];
    for (const dir of [...dirs].reverse()) {
      for (let i = 1; i <= 6; i++) {
        vault.userCreateFile(`${dir}/nota-${i}.md`);
      }
      vault.userCreateFolder(dir);
    }
    await queue.flushNow();

    expect(vault.files.get("a/a.md")?.frontmatter).toEqual({});
    expect(vault.files.get("a/b/b.md")?.frontmatter).toEqual({
      up: "[[a/a|a]]",
    });
    expect(vault.files.get("a/b/c/c.md")?.frontmatter).toEqual({
      up: "[[a/b/b|b]]",
    });
    expect(vault.files.get("a/b/c/d/d.md")?.frontmatter).toEqual({
      up: "[[a/b/c/c|c]]",
    });

    for (let i = 1; i <= 6; i++) {
      expect(vault.files.get(`a/b/c/d/nota-${i}.md`)?.frontmatter).toEqual({
        up: "[[a/b/c/d/d|d]]",
      });
    }
  });

  it("AC-14: isolates YAML frontmatter parse errors so the rest of the batch still succeeds", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("proyectos");
    vault.userCreateFile("proyectos/rota.md", { corruptYaml: true });
    vault.userCreateFile("proyectos/sana.md");
    await queue.flushNow();

    expect(vault.files.get("proyectos/sana.md")?.frontmatter).toEqual({
      up: "[[proyectos/proyectos|proyectos]]",
    });
    expect(vault.errors.length).toBe(1);
    expect(vault.notices.some((n) => n.includes("proyectos/rota.md"))).toBe(true);
  });

  it("AC-15: generates unambiguous `up` links for homonymous folders in separate branches", async () => {
    const { vault, queue } = createHarness();

    vault.userCreateFolder("proyectoA");
    vault.userCreateFolder("proyectoA/docs");
    vault.userCreateFile("proyectoA/docs/guia.md");

    vault.userCreateFolder("proyectoB");
    vault.userCreateFolder("proyectoB/docs");
    vault.userCreateFile("proyectoB/docs/guia.md");

    await queue.flushNow();

    expect(vault.files.get("proyectoA/docs/guia.md")?.frontmatter).toEqual({
      up: "[[proyectoA/docs/docs|docs]]",
    });
    expect(vault.files.get("proyectoB/docs/guia.md")?.frontmatter).toEqual({
      up: "[[proyectoB/docs/docs|docs]]",
    });
    expect(vault.files.get("proyectoA/docs/docs.md")?.frontmatter).toEqual({
      up: "[[proyectoA/proyectoA|proyectoA]]",
    });
    expect(vault.files.get("proyectoB/docs/docs.md")?.frontmatter).toEqual({
      up: "[[proyectoB/proyectoB|proyectoB]]",
    });
  });
});
