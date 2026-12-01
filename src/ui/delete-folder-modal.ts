import { type App, Modal } from "obsidian";
import type { DeleteFolderDecision } from "../services/tree-sync-service";

export class DeleteFolderConfirmModal extends Modal {
  private readonly folderPath: string;
  private readonly onDecision: (decision: DeleteFolderDecision) => void;
  private resolved = false;

  constructor(
    app: App,
    folderPath: string,
    onDecision: (decision: DeleteFolderDecision) => void,
  ) {
    super(app);
    this.folderPath = folderPath;
    this.onDecision = onDecision;
  }

  onOpen(): void {
    const { contentEl } = this;
    contentEl.empty();

    contentEl.createEl("h2", { text: "Folder index deleted" });

    contentEl.createEl("p", {
      text: `You deleted the Folder Note for "${this.folderPath}". Deleting this index node will move the entire folder and all of its contents to the trash.`,
    });

    contentEl.createEl("p", {
      text: "If you cancel, GraphTree will recreate an empty index file (preserving the folder). Any previous body text can be recovered from the system trash or Obsidian File Recovery.",
    });

    const actionsEl = contentEl.createDiv({ cls: "modal-button-container" });

    const cancelBtn = actionsEl.createEl("button", {
      text: "Cancel (Recreate index)",
      cls: "mod-cta",
    });
    cancelBtn.addEventListener("click", () => {
      this.finish("recreate");
    });

    const deleteBtn = actionsEl.createEl("button", {
      text: "Delete entire folder",
      cls: "mod-warning",
    });
    deleteBtn.addEventListener("click", () => {
      this.finish("trash");
    });

    cancelBtn.focus();
  }

  onClose(): void {
    this.contentEl.empty();
    if (!this.resolved) {
      this.resolved = true;
      this.onDecision("recreate");
    }
  }

  private finish(decision: DeleteFolderDecision): void {
    if (this.resolved) {
      return;
    }
    this.resolved = true;
    this.onDecision(decision);
    this.close();
  }
}

/**
 * Serializes delete confirmation modals so external bursts (e.g. Git / Sync)
 * never stack multiple destructive dialogs on top of each other.
 */
export class DeleteFolderModalQueue {
  private readonly app: App;
  private chain: Promise<void> = Promise.resolve();

  constructor(app: App) {
    this.app = app;
  }

  prompt(folderPath: string): Promise<DeleteFolderDecision> {
    return new Promise<DeleteFolderDecision>((resolve) => {
      this.chain = this.chain.then(
        () =>
          new Promise<void>((done) => {
            const modal = new DeleteFolderConfirmModal(
              this.app,
              folderPath,
              (decision) => {
                resolve(decision);
                done();
              },
            );
            modal.open();
          }),
      );
    });
  }
}
