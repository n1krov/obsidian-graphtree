import { isPathInside, normalizeVaultPath } from "../domain/paths";

interface GuardEntry {
  activeCount: number;
  expiresAt: number;
}

/**
 * Suppresses re-entrant Vault events triggered by the plugin's own mutations
 * (create, renameFile, trash). Supports exact paths and subtree prefixes.
 */
export class InternalOperationGuard {
  private readonly exactPaths = new Map<string, GuardEntry>();
  private readonly prefixes = new Map<string, GuardEntry>();
  private readonly gracePeriodMs: number;
  private readonly now: () => number;

  constructor(gracePeriodMs = 400, now: () => number = () => Date.now()) {
    this.gracePeriodMs = gracePeriodMs;
    this.now = now;
  }

  async withSuppressedPaths<T>(
    paths: readonly string[],
    operation: () => Promise<T>,
  ): Promise<T> {
    const normalizedPaths = paths
      .map((p) => normalizeVaultPath(p))
      .filter((p) => p !== "");

    for (const path of normalizedPaths) {
      this.acquire(this.exactPaths, path);
    }

    try {
      return await operation();
    } finally {
      for (const path of normalizedPaths) {
        this.release(this.exactPaths, path);
      }
    }
  }

  async withSuppressedPrefix<T>(
    folderPath: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const normalized = normalizeVaultPath(folderPath);
    if (normalized === "") {
      return operation();
    }

    this.acquire(this.prefixes, normalized);
    try {
      return await operation();
    } finally {
      this.release(this.prefixes, normalized);
    }
  }

  isSuppressed(path: string): boolean {
    const normalized = normalizeVaultPath(path);
    if (normalized === "") {
      return false;
    }

    const currentTime = this.now();
    this.pruneExpired(this.exactPaths, currentTime);
    this.pruneExpired(this.prefixes, currentTime);

    const exact = this.exactPaths.get(normalized);
    if (exact && (exact.activeCount > 0 || exact.expiresAt > currentTime)) {
      return true;
    }

    for (const [prefix, entry] of this.prefixes.entries()) {
      if (
        (entry.activeCount > 0 || entry.expiresAt > currentTime) &&
        isPathInside(normalized, prefix)
      ) {
        return true;
      }
    }

    return false;
  }

  clear(): void {
    this.exactPaths.clear();
    this.prefixes.clear();
  }

  private acquire(store: Map<string, GuardEntry>, key: string): void {
    const existing = store.get(key);
    if (existing) {
      existing.activeCount += 1;
    } else {
      store.set(key, { activeCount: 1, expiresAt: 0 });
    }
  }

  private release(store: Map<string, GuardEntry>, key: string): void {
    const existing = store.get(key);
    if (!existing) {
      return;
    }
    existing.activeCount = Math.max(0, existing.activeCount - 1);
    if (existing.activeCount === 0) {
      if (this.gracePeriodMs <= 0) {
        store.delete(key);
      } else {
        existing.expiresAt = this.now() + this.gracePeriodMs;
      }
    }
  }

  private pruneExpired(store: Map<string, GuardEntry>, currentTime: number): void {
    for (const [key, entry] of store.entries()) {
      if (entry.activeCount === 0 && entry.expiresAt <= currentTime) {
        store.delete(key);
      }
    }
  }
}
