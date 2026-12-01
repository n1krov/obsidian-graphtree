import { Plugin, type TAbstractFile, TFile, TFolder } from "obsidian";
import { DebouncedEventQueue } from "./domain/event-queue";
import {
  DEFAULT_SETTINGS,
  type GraphTreeSettings,
  GraphTreeSettingTab,
} from "./settings";
import { InternalOperationGuard } from "./services/internal-guard";
import { ObsidianVaultAdapter } from "./services/obsidian-vault-adapter";
import { TreeSyncService } from "./services/tree-sync-service";
import { DeleteFolderModalQueue } from "./ui/delete-folder-modal";

const EVENT_DEBOUNCE_MS = 200;

export default class GraphTreePlugin extends Plugin {
  settings: GraphTreeSettings = { ...DEFAULT_SETTINGS };

  private eventQueue: DebouncedEventQueue | null = null;
  private guard: InternalOperationGuard | null = null;

  async onload(): Promise<void> {
    await this.loadSettings();
    this.addSettingTab(new GraphTreeSettingTab(this.app, this));

    const guard = new InternalOperationGuard();
    const adapter = new ObsidianVaultAdapter(this.app);
    const modalQueue = new DeleteFolderModalQueue(this.app);

    const syncService = new TreeSyncService(
      adapter,
      guard,
      () => this.settings.ignoredFolders,
      (folderPath) => modalQueue.prompt(folderPath),
    );

    const queue = new DebouncedEventQueue(
      EVENT_DEBOUNCE_MS,
      (batch) => syncService.processBatch(batch),
      (error) =>
        adapter.logError("Unhandled error while processing event batch", error),
    );

    this.guard = guard;
    this.eventQueue = queue;

    // Register Vault listeners only after layout is ready to avoid startup `create` storm (ADR-003)
    this.app.workspace.onLayoutReady(() => {
      this.registerVaultEvents(queue, guard);
    });
  }

  onunload(): void {
    this.eventQueue?.dispose();
    this.eventQueue = null;
    this.guard?.clear();
    this.guard = null;
  }

  async loadSettings(): Promise<void> {
    const saved = (await this.loadData()) as Partial<GraphTreeSettings> | null;
    this.settings = {
      ...DEFAULT_SETTINGS,
      ...saved,
      ignoredFolders: Array.isArray(saved?.ignoredFolders)
        ? saved.ignoredFolders
        : [],
    };
  }

  async saveSettings(): Promise<void> {
    await this.saveData(this.settings);
  }

  private registerVaultEvents(
    queue: DebouncedEventQueue,
    guard: InternalOperationGuard,
  ): void {
    this.registerEvent(
      this.app.vault.on("create", (file: TAbstractFile) => {
        if (guard.isSuppressed(file.path)) {
          return;
        }
        if (file instanceof TFolder) {
          queue.enqueue({ type: "folder-create", path: file.path });
        } else if (file instanceof TFile) {
          queue.enqueue({ type: "file-create", path: file.path });
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("rename", (file: TAbstractFile, oldPath: string) => {
        if (guard.isSuppressed(file.path) || guard.isSuppressed(oldPath)) {
          return;
        }
        if (file instanceof TFolder) {
          queue.enqueue({ type: "folder-rename", path: file.path, oldPath });
        } else if (file instanceof TFile) {
          queue.enqueue({ type: "file-rename", path: file.path, oldPath });
        }
      }),
    );

    this.registerEvent(
      this.app.vault.on("delete", (file: TAbstractFile) => {
        if (guard.isSuppressed(file.path)) {
          return;
        }
        if (file instanceof TFile) {
          queue.enqueue({ type: "file-delete", path: file.path });
        }
      }),
    );
  }
}
