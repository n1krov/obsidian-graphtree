import type { OrderedEventBatch, RenameEventItem } from "../domain/event-queue";
import {
  getBaseName,
  getExpectedUpLinkForFile,
  getFolderNotePath,
  getParentPath,
  isFolderNotePath,
  isMarkdownPath,
  isValidFolderPath,
  normalizeVaultPath,
} from "../domain/paths";
import { InternalOperationGuard } from "./internal-guard";

export interface VaultFileNode {
  kind: "file";
  path: string;
  extension: string;
  basename: string;
  parentPath: string;
}

export interface VaultFolderNode {
  kind: "folder";
  path: string;
  name: string;
  parentPath: string;
  isRoot: boolean;
  children: Array<VaultFileNode | VaultFolderNode>;
}

export type VaultNode = VaultFileNode | VaultFolderNode;

export interface VaultGateway {
  getNodeByPath(path: string): VaultNode | null;
  createFile(path: string, content: string): Promise<VaultFileNode>;
  renameNode(path: string, newPath: string): Promise<void>;
  processFrontMatter(
    filePath: string,
    updater: (frontmatter: Record<string, unknown>) => void,
  ): Promise<void>;
  trashFolder(folderPath: string): Promise<void>;
  notify(message: string): void;
  logError(message: string, error: unknown): void;
}

export type DeleteFolderDecision = "recreate" | "trash";

export type DeleteFolderPrompter = (
  folderPath: string,
) => Promise<DeleteFolderDecision>;

export class TreeSyncService {
  private readonly gateway: VaultGateway;
  private readonly guard: InternalOperationGuard;
  private readonly getIgnoredFolders: () => readonly string[];
  private readonly promptDeleteFolder: DeleteFolderPrompter;

  constructor(
    gateway: VaultGateway,
    guard: InternalOperationGuard,
    getIgnoredFolders: () => readonly string[],
    promptDeleteFolder: DeleteFolderPrompter,
  ) {
    this.gateway = gateway;
    this.guard = guard;
    this.getIgnoredFolders = getIgnoredFolders;
    this.promptDeleteFolder = promptDeleteFolder;
  }

  async processBatch(batch: OrderedEventBatch): Promise<void> {
    // 1. Folder renames / moves (ascending depth)
    for (const folderRename of batch.folderRenames) {
      await this.handleFolderRename(folderRename);
    }

    // 2. Folder creations (ascending depth)
    for (const folderPath of batch.folderCreates) {
      await this.ensureFolderNote(folderPath);
    }

    // 3. File renames / moves (protect Folder Notes first, otherwise sync `up`)
    const processedFilePaths = new Set<string>();
    for (const fileRename of batch.fileRenames) {
      const handledPath = await this.handleFileRename(
        fileRename,
        batch.folderRenames,
      );
      if (handledPath !== null) {
        processedFilePaths.add(handledPath);
      }
    }

    // 4. File creations (deduplicated against files already synced in step 3)
    for (const filePath of batch.fileCreates) {
      if (processedFilePaths.has(filePath)) {
        continue;
      }
      await this.handleFileCreate(filePath);
    }

    // 5. Folder Note deletion protection
    for (const deletedPath of batch.fileDeletes) {
      await this.handleFileDelete(deletedPath);
    }
  }

  private async ensureFolderNote(folderPath: string): Promise<void> {
    const normalized = normalizeVaultPath(folderPath);
    const ignored = this.getIgnoredFolders();
    if (!isValidFolderPath(normalized, ignored)) {
      return;
    }

    const folderNode = this.gateway.getNodeByPath(normalized);
    if (!folderNode || folderNode.kind !== "folder") {
      return;
    }

    // Ensure ancestor Folder Notes exist first (top-down invariant)
    const parentPath = getParentPath(normalized);
    if (isValidFolderPath(parentPath, ignored)) {
      const parentNotePath = getFolderNotePath(parentPath);
      if (parentNotePath && !this.gateway.getNodeByPath(parentNotePath)) {
        await this.ensureFolderNote(parentPath);
      }
    }

    const folderNotePath = getFolderNotePath(normalized);
    if (!folderNotePath) {
      return;
    }

    const existing = this.gateway.getNodeByPath(folderNotePath);
    if (!existing) {
      const expected = getExpectedUpLinkForFile(folderNotePath, ignored);
      const initialContent =
        expected.action === "set" ? `---\nup: "${expected.value}"\n---\n` : "";

      try {
        await this.guard.withSuppressedPaths([folderNotePath], () =>
          this.gateway.createFile(folderNotePath, initialContent),
        );
      } catch (error) {
        this.gateway.logError(
          `Failed to create folder note "${folderNotePath}"`,
          error,
        );
        this.gateway.notify(
          `GraphTree: Could not create folder note "${folderNotePath}".`,
        );
      }
      return;
    }

    if (existing.kind === "file") {
      await this.syncFileUpLink(folderNotePath);
    }
  }

  private async handleFolderRename(item: RenameEventItem): Promise<void> {
    const newPath = normalizeVaultPath(item.path);
    const oldPath = normalizeVaultPath(item.oldPath);
    const ignored = this.getIgnoredFolders();

    if (!isValidFolderPath(newPath, ignored)) {
      // Moved into ignored folder -> strict non-intervention
      return;
    }

    const folderNode = this.gateway.getNodeByPath(newPath);
    if (!folderNode || folderNode.kind !== "folder") {
      return;
    }

    const oldName = getBaseName(oldPath);
    const newName = getBaseName(newPath);
    const targetFolderNotePath = getFolderNotePath(newPath);
    if (!targetFolderNotePath) {
      return;
    }

    if (oldName !== newName) {
      const oldFolderNoteAtNewDir = `${newPath}/${oldName}.md`;
      const oldNoteNode = this.gateway.getNodeByPath(oldFolderNoteAtNewDir);

      if (oldNoteNode && oldNoteNode.kind === "file") {
        const collisionNode = this.gateway.getNodeByPath(targetFolderNotePath);
        if (collisionNode) {
          this.gateway.notify(
            `GraphTree: Cannot rename "${oldFolderNoteAtNewDir}" to "${targetFolderNotePath}" because a file with that name already exists.`,
          );
        } else {
          try {
            await this.guard.withSuppressedPaths(
              [oldFolderNoteAtNewDir, targetFolderNotePath],
              () =>
                this.gateway.renameNode(
                  oldFolderNoteAtNewDir,
                  targetFolderNotePath,
                ),
            );
          } catch (error) {
            this.gateway.logError(
              `Failed to rename folder note "${oldFolderNoteAtNewDir}" -> "${targetFolderNotePath}"`,
              error,
            );
            this.gateway.notify(
              `GraphTree: Failed to rename folder note for "${newPath}".`,
            );
          }
        }
      } else if (!this.gateway.getNodeByPath(targetFolderNotePath)) {
        // Folder was created and renamed inside the same debounce window (e.g. Untitled -> RealName)
        await this.ensureFolderNote(newPath);
      }
    } else {
      await this.ensureFolderNote(newPath);
    }

    // Ensure parent Folder Note exists if moved under a new valid parent
    const newParentPath = getParentPath(newPath);
    if (isValidFolderPath(newParentPath, ignored)) {
      const parentNotePath = getFolderNotePath(newParentPath);
      if (parentNotePath && !this.gateway.getNodeByPath(parentNotePath)) {
        await this.ensureFolderNote(newParentPath);
      }
    }

    // Reconcile the Folder Note itself and all valid Markdown descendants in the renamed/moved subtree
    await this.reconcileSubtreeUpLinks(newPath);
  }

  private async reconcileSubtreeUpLinks(folderPath: string): Promise<void> {
    const ignored = this.getIgnoredFolders();
    if (!isValidFolderPath(folderPath, ignored)) {
      return;
    }

    const folderNode = this.gateway.getNodeByPath(folderPath);
    if (!folderNode || folderNode.kind !== "folder") {
      return;
    }

    for (const child of folderNode.children) {
      if (child.kind === "file" && isMarkdownPath(child.path)) {
        await this.syncFileUpLink(child.path);
      } else if (
        child.kind === "folder" &&
        isValidFolderPath(child.path, ignored)
      ) {
        await this.reconcileSubtreeUpLinks(child.path);
      }
    }
  }

  private async handleFileRename(
    item: RenameEventItem,
    folderRenames: readonly RenameEventItem[],
  ): Promise<string | null> {
    const newPath = normalizeVaultPath(item.path);
    const oldPath = normalizeVaultPath(item.oldPath);
    const ignored = this.getIgnoredFolders();

    // If this rename was emitted solely because an ancestor folder was renamed in the same batch,
    // the folder rename handler has already taken care of it.
    if (this.isCausedByFolderRename(item, folderRenames)) {
      return newPath;
    }

    // Detect manual rename or move of a Folder Note while its owning folder still exists
    if (isFolderNotePath(oldPath, ignored)) {
      const oldFolderPath = getParentPath(oldPath);
      const oldFolder = this.gateway.getNodeByPath(oldFolderPath);
      const currentFile = this.gateway.getNodeByPath(newPath);

      if (
        oldFolder &&
        oldFolder.kind === "folder" &&
        currentFile &&
        currentFile.kind === "file"
      ) {
        const collision = this.gateway.getNodeByPath(oldPath);
        if (collision) {
          this.gateway.notify(
            `GraphTree: Could not restore Folder Note "${oldPath}" because another file already exists there.`,
          );
          return newPath;
        }

        try {
          await this.guard.withSuppressedPaths([newPath, oldPath], () =>
            this.gateway.renameNode(newPath, oldPath),
          );
          this.gateway.notify(
            `GraphTree: Folder Note "${getBaseName(oldPath)}" is tied to folder "${oldFolderPath}". Rename the folder instead.`,
          );
        } catch (error) {
          this.gateway.logError(
            `Failed to revert manual Folder Note rename "${newPath}" -> "${oldPath}"`,
            error,
          );
        }
        return oldPath;
      }
    }

    await this.syncFileUpLink(newPath);
    return newPath;
  }

  private async handleFileCreate(filePath: string): Promise<void> {
    const normalized = normalizeVaultPath(filePath);
    await this.syncFileUpLink(normalized);
  }

  private async handleFileDelete(deletedPath: string): Promise<void> {
    const normalized = normalizeVaultPath(deletedPath);
    const ignored = this.getIgnoredFolders();

    if (!isFolderNotePath(normalized, ignored)) {
      return;
    }

    const folderPath = getParentPath(normalized);
    if (
      this.guard.isSuppressed(normalized) ||
      this.guard.isSuppressed(folderPath)
    ) {
      return;
    }

    const folderNode = this.gateway.getNodeByPath(folderPath);
    if (!folderNode || folderNode.kind !== "folder") {
      // The entire folder was deleted -> normal folder deletion, do nothing.
      return;
    }

    if (this.gateway.getNodeByPath(normalized)) {
      // Folder Note was already recreated before this event flushed.
      return;
    }

    const decision = await this.promptDeleteFolder(folderPath);

    // Re-verify folder still exists after user interacted with the modal
    const currentFolder = this.gateway.getNodeByPath(folderPath);
    if (!currentFolder || currentFolder.kind !== "folder") {
      return;
    }

    if (decision === "trash") {
      try {
        await this.guard.withSuppressedPrefix(folderPath, () =>
          this.gateway.trashFolder(folderPath),
        );
      } catch (error) {
        this.gateway.logError(
          `Failed to trash folder "${folderPath}"`,
          error,
        );
        this.gateway.notify(
          `GraphTree: Could not move folder "${folderPath}" to trash.`,
        );
      }
    } else {
      await this.ensureFolderNote(folderPath);
    }
  }

  private async syncFileUpLink(filePath: string): Promise<void> {
    const normalized = normalizeVaultPath(filePath);
    const ignored = this.getIgnoredFolders();
    const expected = getExpectedUpLinkForFile(normalized, ignored);

    if (expected.action === "ignore") {
      return;
    }

    const fileNode = this.gateway.getNodeByPath(normalized);
    if (!fileNode || fileNode.kind !== "file") {
      return;
    }

    try {
      await this.gateway.processFrontMatter(normalized, (frontmatter) => {
        if (expected.action === "set") {
          if (frontmatter.up !== expected.value) {
            frontmatter.up = expected.value;
          }
        } else if (expected.action === "remove") {
          if ("up" in frontmatter) {
            delete frontmatter.up;
          }
        }
      });
    } catch (error) {
      this.gateway.logError(
        `Failed to update frontmatter for "${normalized}"`,
        error,
      );
      this.gateway.notify(
        `GraphTree: Could not update frontmatter in "${normalized}" (check YAML syntax).`,
      );
    }
  }

  private isCausedByFolderRename(
    fileRename: RenameEventItem,
    folderRenames: readonly RenameEventItem[],
  ): boolean {
    const newPath = normalizeVaultPath(fileRename.path);
    const oldPath = normalizeVaultPath(fileRename.oldPath);

    for (const folderRename of folderRenames) {
      const oldDir = normalizeVaultPath(folderRename.oldPath);
      const newDir = normalizeVaultPath(folderRename.path);
      const oldPrefix = `${oldDir}/`;
      if (oldPath.startsWith(oldPrefix)) {
        const expectedMovedPath = `${newDir}/${oldPath.slice(oldPrefix.length)}`;
        if (newPath === expectedMovedPath) {
          return true;
        }
      }
    }

    return false;
  }
}
