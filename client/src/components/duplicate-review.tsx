import { useMemo, useState } from "react";
import { useMutation, useQuery } from "@tanstack/react-query";
import { CopyX, ChevronDown, ChevronUp, RotateCcw, CheckCircle2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { useToast } from "@/hooks/use-toast";
import { apiRequest } from "@/lib/queryClient";

interface DuplicateMember { id: string; name: string; code: string | null; address: string | null; latitude: number; longitude: number; visitFrequency: number }
type Confidence = "high" | "medium" | "low";
interface DuplicateCluster { confidence: Confidence; reason: string; maxDistanceM: number; keepId: string; members: DuplicateMember[]; suggestedRemoveIds: string[] }
interface DuplicateScan { radiusM: number; clusters: DuplicateCluster[]; counts: Record<Confidence, number> }

const RANK: Record<Confidence, number> = { high: 0, medium: 1, low: 2 };
const LEVELS: { key: Confidence; label: string }[] = [
  { key: "high", label: "Likely duplicates" },
  { key: "medium", label: "+ possible" },
  { key: "low", label: "+ everything at one location" },
];
const SHOWN = 150;

/**
 * The first thing after a file is read: outlets that sit on the same
 * location as another outlet, with the option to take the extra ones out
 * before anything is planned. Likely duplicates (same place, same name, or
 * one name in Arabic and one in English) are ticked; two different shops in
 * one building are listed but left for the planner to judge. What is
 * removed is held out of the plan, not deleted, and can be restored.
 */
export default function DuplicateReview({ canEdit, onChanged }: { canEdit: boolean; onChanged: () => void }) {
  const { toast } = useToast();
  const { data: scan } = useQuery<DuplicateScan>({ queryKey: ["/api/outlets/duplicates"], staleTime: 0 });
  const { data: heldOut } = useQuery<{ count: number }>({ queryKey: ["/api/outlets/excluded"], staleTime: 0 });
  const [open, setOpen] = useState(false);
  const [level, setLevel] = useState<Confidence>("high");
  // null until the planner ticks something: the likely duplicates then.
  const [picked, setPicked] = useState<Set<string> | null>(null);

  const clusters = scan?.clusters ?? [];
  const extraAt = (c: Confidence) => clusters.filter(x => x.confidence === c).reduce((n, x) => n + x.suggestedRemoveIds.length, 0);
  const likely = extraAt("high"), others = extraAt("medium") + extraAt("low");
  const suggested = useMemo(() => new Set(clusters.filter(c => c.confidence === "high").flatMap(c => c.suggestedRemoveIds)), [scan]);
  const ticked = picked ?? suggested;
  const shown = clusters.filter(c => RANK[c.confidence] <= RANK[level]);

  const remove = useMutation({
    mutationFn: async (outletIds: string[]) => (await apiRequest("POST", "/api/outlets/hold-out", { outletIds })).json() as Promise<{ heldOut: number; active: number }>,
    onSuccess: r => {
      setPicked(null); setOpen(false); onChanged();
      toast({ title: `${r.heldOut.toLocaleString()} duplicate${r.heldOut === 1 ? "" : "s"} removed`, description: `${r.active.toLocaleString()} outlets will be planned. Nothing was deleted: Restore puts them back.` });
    },
    onError: (e: Error) => toast({ title: "Could not remove the duplicates", description: e.message, variant: "destructive" }),
  });
  const restore = useMutation({
    mutationFn: async () => (await apiRequest("POST", "/api/outlets/restore", {})).json() as Promise<{ restored: number }>,
    onSuccess: r => { setPicked(null); onChanged(); toast({ title: `${r.restored.toLocaleString()} outlet${r.restored === 1 ? "" : "s"} restored` }); },
    onError: (e: Error) => toast({ title: "Could not restore", description: e.message, variant: "destructive" }),
  });

  const toggle = (id: string) => setPicked(prev => { const next = new Set(prev ?? suggested); if (next.has(id)) next.delete(id); else next.add(id); return next; });
  const tickShown = (on: boolean) => setPicked(prev => {
    const next = new Set(prev ?? suggested);
    for (const c of shown) for (const id of c.suggestedRemoveIds) { if (on) next.add(id); else next.delete(id); }
    return next;
  });

  const held = heldOut?.count ?? 0;
  if (clusters.length === 0 && held === 0) return null;

  return (
    <div className="lg:col-span-5 space-y-3" data-testid="duplicate-review">
      {clusters.length > 0 && (
        <div className="rounded-xl border border-warning/40 bg-warning/[0.07] p-4">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-warning/15 text-warning"><CopyX className="h-5 w-5" /></span>
            <div className="min-w-0 flex-1">
              <p className="text-[15px] font-semibold text-foreground" data-testid="duplicate-headline">
                {likely > 0
                  ? `${likely.toLocaleString()} outlet${likely === 1 ? " is" : "s are"} in this file twice: same location, same name.`
                  : `${others.toLocaleString()} outlet${others === 1 ? " shares" : "s share"} a location with another outlet.`}
              </p>
              <p className="mt-0.5 text-sm text-muted-foreground">
                {likely > 0 && others > 0 && `${others.toLocaleString()} more share a location under a different name: one shop entered twice, or two shops in one building. `}
                {likely === 0 && "Under different names: one shop entered twice, or two shops in one building. "}
                Remove them before you build, or keep them. Each would be visited, and counted in the team size.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {/* Nothing ticked (only "two shops in one building" cases are left): the list is where to choose. */}
              {canEdit && (ticked.size > 0 || remove.isPending) && (
                <Button variant="brand" disabled={remove.isPending} onClick={() => remove.mutate(Array.from(ticked))} data-testid="button-remove-duplicates">
                  {remove.isPending ? "Removing…" : `Remove ${ticked.size.toLocaleString()} duplicate${ticked.size === 1 ? "" : "s"}`}
                </Button>
              )}
              <Button variant="outline" onClick={() => { if (!open && likely === 0) setLevel("low"); setOpen(v => !v); }} data-testid="button-review-duplicates">
                {ticked.size === 0 && canEdit ? "Review and choose" : "Review"} {open ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
              </Button>
            </div>
          </div>

          {open && (
            <div className="mt-4 border-t border-warning/25 pt-3">
              <div className="mb-2 flex flex-wrap items-center gap-2 text-xs">
                <span className="text-muted-foreground">Show</span>
                {LEVELS.map(l => (
                  <button key={l.key} type="button" onClick={() => setLevel(l.key)} data-testid={`duplicate-level-${l.key}`}
                    className={`rounded-full border px-2.5 py-1 font-medium ${level === l.key ? "border-transparent bg-foreground text-background" : "border-border bg-card text-foreground"}`}>
                    {l.label} <span className="tabular-nums opacity-70">{clusters.filter(c => RANK[c.confidence] <= RANK[l.key]).length}</span>
                  </button>
                ))}
                {canEdit && <>
                  <button type="button" className="ml-2 text-primary underline-offset-2 hover:underline" onClick={() => tickShown(true)} data-testid="duplicate-tick-shown">Tick all shown</button>
                  <button type="button" className="text-muted-foreground underline-offset-2 hover:underline" onClick={() => tickShown(false)}>Untick</button>
                </>}
                <span className="ml-auto tabular-nums text-foreground">{ticked.size.toLocaleString()} ticked to remove</span>
              </div>
              <p className="mb-2 text-xs text-muted-foreground">Outlets within {scan?.radiusM ?? 10} m of each other. The ticked outlet leaves the plan; the other one stays.</p>
              <div className="max-h-80 space-y-1.5 overflow-y-auto pr-1">
                {shown.slice(0, SHOWN).map((c, i) => (
                  <div key={`${c.keepId}:${i}`} className="rounded-lg border bg-card px-3 py-2 text-sm" data-testid={`duplicate-group-${i}`}>
                    <p className="mb-1 flex items-center gap-2 text-xs text-muted-foreground">
                      <span className={`rounded px-1.5 py-0.5 font-medium ${c.confidence === "high" ? "bg-destructive/10 text-destructive" : c.confidence === "medium" ? "bg-warning/15 text-warning" : "bg-muted text-foreground/80"}`}>
                        {c.confidence === "high" ? "Likely duplicate" : c.confidence === "medium" ? "Possible duplicate" : "Same location"}
                      </span>
                      {c.reason}
                    </p>
                    <div className="grid gap-x-4 gap-y-0.5 md:grid-cols-2">
                      {c.members.map(m => (
                        <label key={m.id} className={`flex items-start gap-2 rounded px-1 py-0.5 ${canEdit ? "cursor-pointer hover:bg-muted/60" : ""}`}>
                          <input type="checkbox" className="mt-1" disabled={!canEdit} checked={ticked.has(m.id)} onChange={() => toggle(m.id)} data-testid={`duplicate-tick-${m.id}`} />
                          <span className="min-w-0">
                            <span className={ticked.has(m.id) ? "text-muted-foreground line-through" : "font-medium"}>{m.name}</span>
                            {m.code && <span className="ml-1.5 text-xs text-muted-foreground">{m.code}</span>}
                            {!ticked.has(m.id) && m.id === c.keepId && <span className="ml-1.5 text-xs font-medium text-success">stays</span>}
                            <span className="block truncate text-xs text-muted-foreground">{[m.address, `${m.latitude.toFixed(5)}, ${m.longitude.toFixed(5)}`].filter(Boolean).join(" · ")}</span>
                          </span>
                        </label>
                      ))}
                    </div>
                  </div>
                ))}
                {shown.length > SHOWN && <p className="px-1 py-1 text-xs text-muted-foreground">And {(shown.length - SHOWN).toLocaleString()} more groups, ticked the same way.</p>}
              </div>
            </div>
          )}
        </div>
      )}

      {held > 0 && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border bg-muted/40 px-4 py-2.5 text-sm" data-testid="duplicate-held-out">
          <CheckCircle2 className="h-4 w-4 text-success" />
          <span><strong className="tabular-nums">{held.toLocaleString()}</strong> outlet{held === 1 ? " is" : "s are"} held out of the plan{clusters.length === 0 ? ": no duplicates left in what will be planned" : ""}.</span>
          {canEdit && (
            <Button variant="ghost" size="sm" className="ml-auto h-8 text-muted-foreground" disabled={restore.isPending} onClick={() => restore.mutate()} data-testid="button-restore-held-out">
              <RotateCcw className="h-3.5 w-3.5" /> {restore.isPending ? "Restoring…" : "Restore them"}
            </Button>
          )}
        </div>
      )}
    </div>
  );
}
