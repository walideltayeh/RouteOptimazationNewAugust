import { describe, it, expect } from "vitest";
import { EditHistory, MAX_STEPS, type BlobStore, type EditStep } from "../server/edit-history";

function memoryStore() {
  const blobs = new Map<string, string>();
  const store: BlobStore = {
    load: async k => blobs.get(k) ?? null,
    save: async (k, v) => { blobs.set(k, v); },
    remove: async k => { blobs.delete(k); },
  };
  return { blobs, store };
}
const step = (n: number): Omit<EditStep<{ id: string }, { id: string }, { id: string }>, "id" | "at"> => ({
  kind: "delete", label: `Deleted ${n} outlets`, stamp: "plan-1", after: `after-${n}`,
  deleted: [{ id: `o${n}` }], outlets: [], repIds: ["r1"], schedules: [{ id: `s${n}` }], roleSchedules: [], pockets: {}, editCount: n, savedVersion: 0,
});

describe("the last ten edits", () => {
  it("keeps steps in order and hands back the newest in full", async () => {
    const { store } = memoryStore();
    const h = new EditHistory<{ id: string }, { id: string }, { id: string }>(store);
    expect(await h.list()).toEqual([]);
    expect(await h.top()).toBeNull();
    await h.push(step(1)); await h.push(step(2)); await h.push(step(3));
    expect((await h.list()).map(s => s.label)).toEqual(["Deleted 1 outlets", "Deleted 2 outlets", "Deleted 3 outlets"]);
    const top = (await h.top())!;
    expect(top).toMatchObject({ label: "Deleted 3 outlets", after: "after-3", editCount: 3, deleted: [{ id: "o3" }], schedules: [{ id: "s3" }] });
    expect(top.id).toBeTruthy();
    expect(new Date(top.at).getTime()).toBeGreaterThan(0);
    await h.pop();
    expect((await h.top())!.label).toBe("Deleted 2 outlets");
    await h.pop(); await h.pop(); await h.pop();      // one pop too many is harmless
    expect(await h.list()).toEqual([]);
  });

  it("forgets the oldest beyond ten, and its record with it", async () => {
    const { store, blobs } = memoryStore();
    const h = new EditHistory(store);
    for (let n = 1; n <= 13; n++) await h.push(step(n));
    const list = await h.list();
    expect(MAX_STEPS).toBe(10);
    expect(list).toHaveLength(10);
    expect(list[0].label).toBe("Deleted 4 outlets");
    expect(list[9].label).toBe("Deleted 13 outlets");
    // The index and one blob a step: nothing left of the three that fell off.
    expect(blobs.size).toBe(11);
    for (let n = 0; n < 10; n++) { expect((await h.top())!.label).toBe(`Deleted ${13 - n} outlets`); await h.pop(); }
    expect(await h.top()).toBeNull();
    expect(blobs.size).toBe(1);
  });

  it("survives a restart, and clears in one go", async () => {
    const { store, blobs } = memoryStore();
    const first = new EditHistory(store);
    await first.push(step(1)); await first.push(step(2));
    const second = new EditHistory(store);             // a new process on the same store
    expect((await second.list()).map(s => s.label)).toEqual(["Deleted 1 outlets", "Deleted 2 outlets"]);
    expect((await second.top())!.label).toBe("Deleted 2 outlets");
    expect(await second.clear()).toBe(2);
    expect(await second.list()).toEqual([]);
    expect(await second.clear()).toBe(0);
    expect(blobs.size).toBe(1);
    expect(await new EditHistory(store).list()).toEqual([]);
  });

  it("treats a lost or broken record as nothing to undo", async () => {
    const { store, blobs } = memoryStore();
    const h = new EditHistory(store);
    const info = await h.push(step(1));
    blobs.delete(`edit-history:${info.id}`);
    expect(await h.top()).toBeNull();
    blobs.set("edit-history", "not json");
    expect(await new EditHistory(store).list()).toEqual([]);
  });
});
