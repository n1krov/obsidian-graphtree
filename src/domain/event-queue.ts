import { getPathDepth, normalizeVaultPath } from "./paths";

export type VaultQueueEvent =
  | { type: "folder-create"; path: string }
  | { type: "folder-rename"; path: string; oldPath: string }
  | { type: "file-create"; path: string }
  | { type: "file-rename"; path: string; oldPath: string }
  | { type: "file-delete"; path: string };

export interface RenameEventItem {
  path: string;
  oldPath: string;
}

export interface OrderedEventBatch {
  folderRenames: RenameEventItem[];
  folderCreates: string[];
  fileRenames: RenameEventItem[];
  fileCreates: string[];
  fileDeletes: string[];
}

export function buildOrderedBatch(events: readonly VaultQueueEvent[]): OrderedEventBatch {
  const folderRenameMap = new Map<string, RenameEventItem>();
  const folderCreateSet = new Set<string>();
  const fileRenameMap = new Map<string, RenameEventItem>();
  const fileCreateSet = new Set<string>();
  const fileDeleteSet = new Set<string>();

  for (const event of events) {
    switch (event.type) {
      case "folder-rename": {
        const path = normalizeVaultPath(event.path);
        const oldPath = normalizeVaultPath(event.oldPath);
        if (path === oldPath) {
          break;
        }
        const chained = folderRenameMap.get(oldPath);
        if (chained) {
          folderRenameMap.delete(oldPath);
          folderRenameMap.set(path, { path, oldPath: chained.oldPath });
        } else {
          folderRenameMap.set(path, { path, oldPath });
        }
        if (folderCreateSet.has(oldPath)) {
          folderCreateSet.delete(oldPath);
          folderCreateSet.add(path);
        }
        break;
      }
      case "folder-create": {
        folderCreateSet.add(normalizeVaultPath(event.path));
        break;
      }
      case "file-rename": {
        const path = normalizeVaultPath(event.path);
        const oldPath = normalizeVaultPath(event.oldPath);
        if (path === oldPath) {
          break;
        }
        const chained = fileRenameMap.get(oldPath);
        if (chained) {
          fileRenameMap.delete(oldPath);
          fileRenameMap.set(path, { path, oldPath: chained.oldPath });
        } else {
          fileRenameMap.set(path, { path, oldPath });
        }
        if (fileCreateSet.has(oldPath)) {
          fileCreateSet.delete(oldPath);
          fileCreateSet.add(path);
        }
        fileDeleteSet.delete(path);
        break;
      }
      case "file-create": {
        const path = normalizeVaultPath(event.path);
        fileCreateSet.add(path);
        fileDeleteSet.delete(path);
        break;
      }
      case "file-delete": {
        const path = normalizeVaultPath(event.path);
        fileDeleteSet.add(path);
        fileCreateSet.delete(path);
        break;
      }
    }
  }

  const byAscendingDepth = (a: string, b: string): number => {
    const depthDiff = getPathDepth(a) - getPathDepth(b);
    return depthDiff !== 0 ? depthDiff : a.localeCompare(b);
  };

  const folderRenames = Array.from(folderRenameMap.values()).sort((a, b) =>
    byAscendingDepth(a.path, b.path),
  );
  const folderCreates = Array.from(folderCreateSet).sort(byAscendingDepth);
  const fileRenames = Array.from(fileRenameMap.values()).sort((a, b) =>
    byAscendingDepth(a.path, b.path),
  );
  const fileCreates = Array.from(fileCreateSet).sort(byAscendingDepth);
  const fileDeletes = Array.from(fileDeleteSet).sort(byAscendingDepth);

  return {
    folderRenames,
    folderCreates,
    fileRenames,
    fileCreates,
    fileDeletes,
  };
}

export class DebouncedEventQueue {
  private readonly debounceMs: number;
  private readonly onFlush: (batch: OrderedEventBatch) => Promise<void>;
  private readonly onError?: (error: unknown) => void;
  private pendingEvents: VaultQueueEvent[] = [];
  private timer: ReturnType<typeof setTimeout> | null = null;
  private flushChain: Promise<void> = Promise.resolve();
  private disposed = false;

  constructor(
    debounceMs: number,
    onFlush: (batch: OrderedEventBatch) => Promise<void>,
    onError?: (error: unknown) => void,
  ) {
    this.debounceMs = debounceMs;
    this.onFlush = onFlush;
    this.onError = onError;
  }

  enqueue(event: VaultQueueEvent): void {
    if (this.disposed) {
      return;
    }
    this.pendingEvents.push(event);
    this.scheduleFlush();
  }

  private scheduleFlush(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
    }
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.triggerFlush();
    }, this.debounceMs);
  }

  private triggerFlush(): Promise<void> {
    if (this.disposed || this.pendingEvents.length === 0) {
      return this.flushChain;
    }

    const eventsToProcess = this.pendingEvents;
    this.pendingEvents = [];
    const batch = buildOrderedBatch(eventsToProcess);

    this.flushChain = this.flushChain
      .then(() => this.onFlush(batch))
      .catch((error: unknown) => {
        if (this.onError) {
          this.onError(error);
        }
      });

    return this.flushChain;
  }

  async flushNow(): Promise<void> {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    await this.triggerFlush();
  }

  dispose(): void {
    this.disposed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.pendingEvents = [];
  }
}
