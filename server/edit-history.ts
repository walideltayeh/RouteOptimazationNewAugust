/**
 * The last ten edits made on the Territory Map - outlets deleted with the
 * lasso, outlets moved to another rep, a rep's days cut again - each kept
 * with what it takes to put the plan back as it was before it.
 *
 * An edit does more than change the outlets it names: the reps it touches
 * are re-planned. So a step holds the rows of the outlets that were deleted,
 * what the outlets of the touched reps looked like, and those reps' routes
 * as they were. Undoing a step restores exactly that, newest step first.
 *
 * A step is only good for the plan it was taken on. It carries a stamp of
 * that plan and of what the touched reps looked like once the edit was done;
 * if either no longer matches - the plan was rebuilt, a file uploaded, the
 * same reps changed some other way - the history is dropped rather than
 * restored over something it does not fit.
 *
 * Kept in the blob store, one blob a step, so it survives a restart.
 */
import { randomUUID } from "crypto";

export const MAX_STEPS = 10;
const INDEX_KEY = "edit-history";
const stepKey = (id: string) => `edit-history:${id}`;

export type EditKind = "delete" | "move" | "recut";
export interface EditStepInfo {
  id: string; at: string; kind: EditKind;
  /** "Deleted 12 outlets", "Moved 25 outlets to Rep 3". */
  label: string;
  /** The file and the plan the step belongs to. */
  stamp: string;
  /** What the touched reps looked like once the edit was done. */
  after: string;
}
/** What an outlet that stayed could have had changed, by the edit or by the re-plan after it. */
export interface OutletBefore { id: string; repId: string | null; territory: string | null; cluster: number | null; pinnedRoute: string | null }
export interface EditStep<Outlet = unknown, Schedule = unknown, RoleSchedule = unknown> extends EditStepInfo {
  /** Rows of the outlets the edit deleted. */
  deleted: Outlet[];
  outlets: OutletBefore[];
  /** The reps whose routes the edit re-planned, and those routes before it. */
  repIds: string[];
  schedules: Schedule[];
  roleSchedules: RoleSchedule[];
  /** Days a rep spends on a pocket away from the rest of the territory, by rep: kept beside the routes. */
  pockets: Record<string, string[]>;
  /** What the edit added to the count of unsaved edits, and the saved version it was added on. */
  editCount: number; savedVersion: number;
}
export interface BlobStore {
  load(key: string): Promise<string | null>;
  save(key: string, value: string): Promise<void>;
  remove(key: string): Promise<void>;
}

export class EditHistory<Outlet = unknown, Schedule = unknown, RoleSchedule = unknown> {
  private index: EditStepInfo[] | null = null;
  constructor(private store: BlobStore, private max = MAX_STEPS) {}

  /** The steps that can be undone, oldest first. */
  async list(): Promise<EditStepInfo[]> {
    if (!this.index) {
      try { const raw = JSON.parse((await this.store.load(INDEX_KEY)) || "[]"); this.index = Array.isArray(raw) ? raw : []; }
      catch { this.index = []; }
    }
    return this.index;
  }
  private async saveIndex() { await this.store.save(INDEX_KEY, JSON.stringify(this.index ?? [])); }

  /** Add a step; beyond the limit the oldest is forgotten. */
  async push(step: Omit<EditStep<Outlet, Schedule, RoleSchedule>, "id" | "at"> & { at?: string }): Promise<EditStepInfo> {
    const list = await this.list();
    const full = { ...step, id: randomUUID(), at: step.at ?? new Date().toISOString() };
    await this.store.save(stepKey(full.id), JSON.stringify(full));
    list.push({ id: full.id, at: full.at, kind: full.kind, label: full.label, stamp: full.stamp, after: full.after });
    while (list.length > this.max) { const old = list.shift()!; await this.store.remove(stepKey(old.id)).catch(() => {}); }
    await this.saveIndex();
    return list[list.length - 1];
  }

  /** The newest step in full, or null: nothing to undo, or its record is gone. */
  async top(): Promise<EditStep<Outlet, Schedule, RoleSchedule> | null> {
    const list = await this.list();
    const info = list[list.length - 1];
    if (!info) return null;
    try { const text = await this.store.load(stepKey(info.id)); return text ? JSON.parse(text) : null; }
    catch { return null; }
  }

  /** Forget the newest step: it has been undone. */
  async pop(): Promise<void> {
    const list = await this.list();
    const info = list.pop();
    if (!info) return;
    await this.store.remove(stepKey(info.id)).catch(() => {});
    await this.saveIndex();
  }

  /** Forget every step: the plan they were taken on is gone. */
  async clear(): Promise<number> {
    const list = await this.list();
    const n = list.length;
    if (n === 0) return 0;
    for (const s of list) await this.store.remove(stepKey(s.id)).catch(() => {});
    this.index = [];
    await this.saveIndex();
    return n;
  }
}
