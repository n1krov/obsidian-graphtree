import { describe, expect, it, vi } from "vitest";
import {
  buildOrderedBatch,
  DebouncedEventQueue,
  type OrderedEventBatch,
} from "../src/domain/event-queue";
import { InternalOperationGuard } from "../src/services/internal-guard";

describe("domain/event-queue", () => {
  it("orders folder creates by ascending depth and deduplicates events", () => {
    const batch = buildOrderedBatch([
      { type: "file-create", path: "a/b/c/nota.md" },
      { type: "folder-create", path: "a/b/c" },
      { type: "folder-create", path: "a" },
      { type: "folder-create", path: "a/b" },
      { type: "folder-create", path: "a/b" },
    ]);

    expect(batch.folderCreates).toEqual(["a", "a/b", "a/b/c"]);
    expect(batch.fileCreates).toEqual(["a/b/c/nota.md"]);
  });

  it("chains consecutive renames and updates pending create paths inside the same batch", () => {
    const batch = buildOrderedBatch([
      { type: "folder-create", path: "Untitled" },
      { type: "folder-rename", oldPath: "Untitled", path: "Temp" },
      { type: "folder-rename", oldPath: "Temp", path: "Clientes" },
    ]);

    expect(batch.folderRenames).toEqual([
      { oldPath: "Untitled", path: "Clientes" },
    ]);
    expect(batch.folderCreates).toEqual(["Clientes"]);
  });

  it("debounces bursts (200ms) and serializes overlapping flushes via mutex", async () => {
    vi.useFakeTimers();
    const order: string[] = [];
    let releaseFirstFlush!: () => void;

    const onFlush = vi.fn(async (batch: OrderedEventBatch) => {
      const label = batch.folderCreates.join(",");
      order.push(`start:${label}`);
      if (label === "first") {
        await new Promise<void>((resolve) => {
          releaseFirstFlush = resolve;
        });
      }
      order.push(`end:${label}`);
    });

    const queue = new DebouncedEventQueue(200, onFlush);

    queue.enqueue({ type: "folder-create", path: "first" });
    vi.advanceTimersByTime(150);
    expect(onFlush).not.toHaveBeenCalled();

    vi.advanceTimersByTime(50);
    await Promise.resolve();
    expect(onFlush).toHaveBeenCalledTimes(1);

    // Enqueue second batch while first flush is still awaiting
    queue.enqueue({ type: "folder-create", path: "second" });
    vi.advanceTimersByTime(200);

    // Flush chain must NOT start second before first finishes
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(["start:first"]);

    releaseFirstFlush();
    await queue.flushNow();

    expect(order).toEqual([
      "start:first",
      "end:first",
      "start:second",
      "end:second",
    ]);

    queue.dispose();
    vi.useRealTimers();
  });

  it("cancels pending timer on dispose", () => {
    vi.useFakeTimers();
    const onFlush = vi.fn(async () => undefined);
    const queue = new DebouncedEventQueue(200, onFlush);

    queue.enqueue({ type: "folder-create", path: "proyectos" });
    queue.dispose();
    vi.advanceTimersByTime(500);

    expect(onFlush).not.toHaveBeenCalled();
    vi.useRealTimers();
  });
});

describe("services/internal-guard", () => {
  it("suppresses exact paths during execution and grace period, and cleans up on error", async () => {
    let now = 1000;
    const guard = new InternalOperationGuard(300, () => now);

    await expect(
      guard.withSuppressedPaths(["proyectos/proyectos.md"], async () => {
        expect(guard.isSuppressed("proyectos/proyectos.md")).toBe(true);
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    // Still suppressed within grace window
    now = 1200;
    expect(guard.isSuppressed("proyectos/proyectos.md")).toBe(true);

    // Expired after grace window
    now = 1301;
    expect(guard.isSuppressed("proyectos/proyectos.md")).toBe(false);
  });

  it("suppresses entire folder subtrees with withSuppressedPrefix", async () => {
    let now = 1000;
    const guard = new InternalOperationGuard(100, () => now);

    await guard.withSuppressedPrefix("proyectos", async () => {
      expect(guard.isSuppressed("proyectos")).toBe(true);
      expect(guard.isSuppressed("proyectos/proyectos.md")).toBe(true);
      expect(guard.isSuppressed("proyectos/backend/backend.md")).toBe(true);
      expect(guard.isSuppressed("proyectos2/proyectos2.md")).toBe(false);
    });

    now = 1200;
    expect(guard.isSuppressed("proyectos/backend/backend.md")).toBe(false);
  });
});
