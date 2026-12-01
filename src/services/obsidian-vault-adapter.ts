import {
  type App,
  Notice,
  type TAbstractFile,
  TFile,
  TFolder,
} from "obsidian";
import type {
  VaultFileNode,
  VaultFolderNode,
  VaultGateway,
  VaultNode,
} from "./tree-sync-service";

function toVaultNode(abstractFile: TAbstractFile): VaultNode | null {
  if (abstractFile instanceof TFile) {
    return {
      kind: "file",
      path: abstractFile.path,
      extension: abstractFile.extension,
      basename: abstractFile.basename,
      parentPath: abstractFile.parent?.path ?? "",
    };
  }
  if (abstractFile instanceof TFolder) {
    return toFolderNode(abstractFile);
  }
  return null;
}

function toFolderNode(folder: TFolder): VaultFolderNode {
  const children: Array<VaultFileNode | VaultFolderNode> = [];
  for (const child of folder.children) {
    const converted = toVaultNode(child);
    if (converted !== null) {
      children.push(converted);
    }
  }
  return {
    kind: "folder",
    path: folder.path,
    name: folder.name,
    parentPath: folder.parent?.path ?? "",
    isRoot: folder.isRoot(),
    children,
  };
}

export class ObsidianVaultAdapter implements VaultGateway {
  private readonly app: App;

  constructor(app: App) {
    this.app = app;
  }

  getNodeByPath(path: string): VaultNode | null {
    const file = this.app.vault.getAbstractFileByPath(path);
    if (!file) {
      return null;
    }
    return toVaultNode(file);
  }

  async createFile(path: string, content: string): Promise<VaultFileNode> {
    const created = await this.app.vault.create(path, content);
    return {
      kind: "file",
      path: created.path,
      extension: created.extension,
      basename: created.basename,
      parentPath: created.parent?.path ?? "",
    };
  }

  async renameNode(path: string, newPath: string): Promise<void> {
    const node = this.app.vault.getAbstractFileByPath(path);
    if (!node) {
      return;
    }
    await this.app.fileManager.renameFile(node, newPath);
  }

  async processFrontMatter(
    filePath: string,
    updater: (frontmatter: Record<string, unknown>) => void,
  ): Promise<void> {
    const node = this.app.vault.getAbstractFileByPath(filePath);
    if (!(node instanceof TFile)) {
      return;
    }
    await this.app.fileManager.processFrontMatter(node, (frontmatter) => {
      updater(frontmatter as Record<string, unknown>);
    });
  }

  async trashFolder(folderPath: string): Promise<void> {
    const node = this.app.vault.getAbstractFileByPath(folderPath);
    if (!(node instanceof TFolder)) {
      return;
    }
    await this.app.vault.trash(node, true);
  }

  notify(message: string): void {
    new Notice(message);
  }

  logError(message: string, error: unknown): void {
    console.error(`[GraphTree] ${message}`, error);
  }
}
