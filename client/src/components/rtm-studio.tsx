import { useEffect, useMemo, useRef, useState } from "react";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import { useToast } from "@/hooks/use-toast";
import { runJob, type JobProgress } from "@/lib/jobs";
import DuplicateReview from "@/components/duplicate-review";
import CoveragePlan, { type CoveragePlanView } from "@/components/coverage-plan";
import RouteEndsCard from "@/components/route-ends-card";
import { apiRequest } from "@/lib/queryClient";
import {
  CloudUpload, Check, CheckCircle2, AlertTriangle, XCircle, Sparkles, MapPinned, Download, RotateCcw,
  Users, Store, CalendarDays, Route, Clock, Layers, Scale, ChevronDown, ChevronUp, Loader2, Map as MapIcon,
} from "lucide-react";

// ---- shapes of the server's blueprint and scorecard (server/blueprint.ts, server/scorecard.ts)
type Status = "pass" | "warn" | "fail";
interface Check { id: string; status: Status; title: string; detail?: string }
interface HeadcountOption { reps: number; visitsPerDay: number; fits: boolean }
interface Blueprint {
  market: { outlets: number; active: number; heldForReview: number; country: string | null; radiusKm: number; neighbourKm: number; character: string };
  frequency: { vf1: number; vf2: number; vf3: number; vf4: number; monthlyVisits: number; assumedRows: number };
  channels: { key: string; label: string; count: number; callMinutes: number }[];
  call: { avgMinutes: number; source: string };
  workload: {
    callMinutes: number; travelMinutesPerCall: number; sustainableCallsPerDay: number; dayHoursAtBand: number; shiftHours: number;
    commuteMinutes: number; commuteSource: "allowance" | "start and end points";
  };
  setup: {
    workingDays: number[]; weekLabel: string; weekSource: string; cycleWorkingDays: number; cycleMode: "fixed" | "calendarMonth";
    minVisitsPerDay: number; maxVisitsPerDay: number; bandSource: string; maxHopKm: number;
    distanceMode: "road" | "haversine"; balanceBy: "visits" | "time"; balanceReason: string;
  };
  headcount: HeadcountOption & { options: HeadcountOption[]; reason: string };
  checks: Check[];
}
// What covering everything takes, and the plan for a smaller team (server/coverage.ts).
interface Coverage {
  universe: { outlets: number; heldForBudget: number; cycleDays: number; recommendedReps: number; reason: string; visitsPerDay: number; minimumReps: number };
  savedBudget: number | null;
  plan: CoveragePlanView | null;
}
interface RepScore {
  repId: string; name: string; outlets: number; monthlyVisits: number;
  visitsPerDay: { min: number; avg: number; max: number };
  kmPerMonth: number; kmPerDay: number; hoursPerDay: number; maxHoursPerDay: number; longHops: number; overlapPct: number;
  /** Of kmPerDay, the drive from the fixed start point and back to the fixed end point; null when the rep has neither. */
  fixedKmPerDay?: number | null;
}
interface Scorecard {
  grade: "A" | "B" | "C" | "D"; score: number; headline: string;
  kpis: {
    reps: number; dayRoutes: number; outlets: number; planned: number; heldForReview: number; unplanned: number; coveragePct: number;
    visitsPerDay: { min: number; avg: number; max: number }; daysInBandPct: number; kmPerDay: number; kmPerMonth: number;
    drivingHoursPerDay: number; callHoursPerDay: number; workdayHours: number; maxWorkdayHours: number; overloadedDays: number; shiftHours: number;
    routeOverlapPct: number; territoryOverlapPct: number; repBalancePct: number; longHops: number; longestHopKm: number; avoidableLongHops: number;
    kmBasis: string; driveTimeBasis?: "road-time" | "average-speed"; evenDaysPct: number; balanceBy: "visits" | "time";
    fixedEnds?: { reps: number; kmPerDay: number; minutesPerDay: number; longestKm: number } | null;
  };
  checks: Check[];
  perRep: RepScore[];
}

const WEEK = [
  { iso: 6, short: "Sat" }, { iso: 7, short: "Sun" }, { iso: 1, short: "Mon" }, { iso: 2, short: "Tue" },
  { iso: 3, short: "Wed" }, { iso: 4, short: "Thu" }, { iso: 5, short: "Fri" },
];
const fmt = (n: number) => n.toLocaleString("en-US");
const GRADE_STYLE: Record<Scorecard["grade"], string> = {
  A: "from-emerald-500 to-emerald-700 shadow-[0_10px_24px_-10px_rgba(5,150,105,0.7)]",
  B: "from-lime-500 to-green-700 shadow-[0_10px_24px_-10px_rgba(77,124,15,0.7)]",
  C: "from-amber-400 to-orange-600 shadow-[0_10px_24px_-10px_rgba(217,119,6,0.7)]",
  D: "from-rose-500 to-red-700 shadow-[0_10px_24px_-10px_rgba(220,38,38,0.7)]",
};

function StatusIcon({ s }: { s: Status }) {
  if (s === "pass") return <CheckCircle2 className="mt-px h-4 w-4 shrink-0 text-success" aria-label="OK" />;
  if (s === "warn") return <AlertTriangle className="mt-px h-4 w-4 shrink-0 text-warning" aria-label="Review" />;
  return <XCircle className="mt-px h-4 w-4 shrink-0 text-destructive" aria-label="Problem" />;
}

function CheckList({ checks, testid }: { checks: Check[]; testid: string }) {
  return (
    <ul className="divide-y rounded-xl border bg-card" data-testid={testid}>
      {checks.map(c => (
        <li key={c.id} className="flex gap-2.5 px-3.5 py-2.5 text-sm">
          <StatusIcon s={c.status} />
          <div className="min-w-0">
            <p className="leading-snug text-foreground">{c.title}</p>
            {c.detail && <p className="mt-0.5 text-xs leading-snug text-muted-foreground">{c.detail}</p>}
          </div>
        </li>
      ))}
    </ul>
  );
}

interface PreviousPlan {
  id: string; name: string; createdAt: string; grade: string; score: number; reps: number; kmPerDay: number;
  workdayHours: number; maxWorkdayHours: number; overloadedDays: number; dayRoutes: number;
  routeOverlapPct: number; territoryOverlapPct: number; avoidableLongHops: number; visitsPerDay: number;
}

/**
 * This plan against the one before it: the same handful of figures, each
 * with where it came from and whether the change is for the better. Shown
 * once there are two plans to compare.
 */
function AgainstPrevious({ now, before }: { now: Scorecard; before: PreviousPlan }) {
  const k = now.kpis;
  const round = (n: number) => Math.round(n * 10) / 10;
  // label, before, now, unit, lower is better
  const rows: [string, number, number, string, boolean][] = [
    ["Score", before.score, now.score, "", false],
    ["Reps", before.reps, k.reps, "", true],
    ["Km a day", before.kmPerDay, k.kmPerDay, "", true],
    ["Days over the shift", before.overloadedDays, k.overloadedDays, "", true],
    ["Longest day", before.maxWorkdayHours, k.maxWorkdayHours, " h", true],
    ["Route overlap", before.routeOverlapPct, k.routeOverlapPct, "%", true],
    ["Avoidable long drives", before.avoidableLongHops, k.avoidableLongHops, "", true],
  ];
  const when = new Date(before.createdAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return (
    <div className="rounded-xl border bg-muted/30 px-4 py-3" data-testid="rtm-against-previous">
      <p className="mb-2 text-xs text-muted-foreground">
        <span className="font-semibold uppercase tracking-[0.08em]">Against the plan before</span>
        <span className="ml-2">{before.name} · {when} · grade {before.grade}</span>
      </p>
      <div className="flex flex-wrap gap-x-6 gap-y-2">
        {rows.map(([label, was, is, unit, lowerIsBetter]) => {
          const d = round(is - was);
          const better = d !== 0 && (d < 0) === lowerIsBetter;
          // More or fewer reps is a choice, not a result: it is shown without a verdict.
          const tone = d === 0 || label === "Reps" ? "text-muted-foreground" : better ? "text-success" : "text-destructive";
          return (
            <div key={label} className="min-w-[7.5rem]">
              <p className="text-[11px] text-muted-foreground">{label}</p>
              <p className="text-sm tabular-nums">
                <span className="text-muted-foreground">{was}{unit}</span>
                <span className="mx-1 text-muted-foreground">→</span>
                <span className="font-semibold text-foreground">{is}{unit}</span>
                <span className={`ml-1.5 text-xs font-medium ${tone}`}>{d === 0 ? "same" : `${d > 0 ? "+" : "−"}${Math.abs(d)}`}</span>
              </p>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function Tile({ icon: Icon, label, value, sub, testid }: { icon: typeof Users; label: string; value: string; sub?: string; testid?: string }) {
  return (
    <div className="rounded-xl border bg-card p-3.5 shadow-xs" data-testid={testid}>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground"><Icon className="h-3.5 w-3.5" />{label}</div>
      <div className="mt-2 text-[22px] font-semibold leading-none tracking-tight tabular-nums text-foreground">{value}</div>
      {sub && <div className="mt-1.5 text-xs leading-snug text-muted-foreground">{sub}</div>}
    </div>
  );
}

function StepDot({ n, label, state }: { n: number; label: string; state: "done" | "active" | "todo" }) {
  return (
    <div className="flex items-center gap-2">
      <span className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-semibold ${
        state === "done" ? "bg-success text-white" : state === "active" ? "bg-primary text-white ring-4 ring-primary/15" : "bg-muted text-muted-foreground ring-1 ring-inset ring-border"}`}>
        {state === "done" ? <Check className="h-3.5 w-3.5" strokeWidth={3} /> : n}
      </span>
      <span className={`text-sm ${state === "todo" ? "text-muted-foreground" : "font-medium text-foreground"}`}>{label}</span>
    </div>
  );
}

async function downloadFile(url: string, fallbackName: string) {
  const res = await fetch(url, { credentials: "include" });
  if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.message || "Download failed");
  const blob = await res.blob();
  const cd = res.headers.get("Content-Disposition") || "";
  const name = /filename="?([^";]+)"?/.exec(cd)?.[1] || fallbackName;
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob); a.download = name; document.body.appendChild(a); a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 0);
}

/**
 * RTM Studio: the plan in two clicks. Drop the outlet list (click one) and
 * the blueprint appears - what the data says, what to fix, and the setup the
 * planner would choose. Build my RTM (click two) runs the whole engine and
 * returns a graded plan with its findings and the journey plan to download.
 */
export default function RtmStudio({ canEdit }: { canEdit: boolean }) {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const fileInput = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState<{ pct: number; stage: string } | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [building, setBuilding] = useState<JobProgress | null>(null);
  const [replan, setReplan] = useState(false);
  const [showReps, setShowReps] = useState(false);
  // The planner's edits to the blueprint, applied as overrides on Build.
  const [edits, setEdits] = useState<Partial<{ reps: number; workingDays: number[]; minVisitsPerDay: number; maxVisitsPerDay: number; balanceBy: "visits" | "time"; maxHopKm: number }>>({});

  // The reps the budget holds, as typed: empty means the recommended team.
  const [budgetText, setBudgetText] = useState("");
  const budgetTouched = useRef(false);
  // The areas the planner ticked in the coverage plan; null until they change the app's choice.
  const [picked, setPicked] = useState<Set<string> | null>(null);
  // The start and end points on screen are not the ones saved yet (being typed, saved or refused): no build meanwhile.
  const [endsPending, setEndsPending] = useState(false);
  // A new file starts the start-and-end card afresh from what the server holds for it.
  const [uploads, setUploads] = useState(0);

  const { data: outlets = [] } = useQuery<{ id: string }[]>({ queryKey: ["/api/outlets"] });
  const { data: schedules = [] } = useQuery<{ id: string }[]>({ queryKey: ["/api/schedules"] });
  const hasOutlets = outlets.length > 0;
  const hasPlan = schedules.length > 0;
  // The blueprint is recomputed with the planner's edits (all but the team
  // size, which is chosen from what it offers), a moment after they stop typing.
  const choiceQs = useMemo(() => {
    const q = new URLSearchParams();
    if (edits.workingDays) q.set("days", edits.workingDays.join(","));
    if (edits.minVisitsPerDay || edits.maxVisitsPerDay) {
      q.set("min", String(edits.minVisitsPerDay ?? "")); q.set("max", String(edits.maxVisitsPerDay ?? ""));
    }
    if (edits.balanceBy) q.set("balanceBy", edits.balanceBy);
    if (edits.maxHopKm) q.set("hop", String(edits.maxHopKm));
    return q.toString();
  }, [edits.workingDays, edits.minVisitsPerDay, edits.maxVisitsPerDay, edits.balanceBy, edits.maxHopKm]);
  const [debouncedQs, setDebouncedQs] = useState("");
  useEffect(() => { const t = setTimeout(() => setDebouncedQs(choiceQs), 400); return () => clearTimeout(t); }, [choiceQs]);
  const { data: blueprint, isFetching: bpLoading } = useQuery<Blueprint>({
    queryKey: ["/api/rtm/blueprint", debouncedQs],
    queryFn: async () => {
      const res = await fetch(`/api/rtm/blueprint${debouncedQs ? `?${debouncedQs}` : ""}`, { credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.message || "Could not read the outlets");
      return res.json();
    },
    enabled: hasOutlets, staleTime: 0, placeholderData: keepPreviousData,
  });
  // The budget, a moment after the planner stops typing; then what it covers.
  const budget = useMemo(() => { const n = parseInt(budgetText, 10); return isFinite(n) && n >= 1 ? Math.min(n, 500) : null; }, [budgetText]);
  const [debouncedBudget, setDebouncedBudget] = useState<number | null>(null);
  useEffect(() => { const t = setTimeout(() => setDebouncedBudget(budget), 500); return () => clearTimeout(t); }, [budget]);
  const { data: coverage, isFetching: covLoading } = useQuery<Coverage>({
    queryKey: ["/api/rtm/coverage", debouncedQs, debouncedBudget],
    queryFn: async () => {
      const q = new URLSearchParams(debouncedQs);
      if (debouncedBudget) q.set("reps", String(debouncedBudget));
      const res = await fetch(`/api/rtm/coverage?${q.toString()}`, { credentials: "include" });
      if (!res.ok) throw new Error((await res.json().catch(() => ({})))?.message || "Could not work out the coverage");
      return res.json();
    },
    enabled: hasOutlets, staleTime: 0, placeholderData: keepPreviousData,
  });
  const plan = budget !== null && budget === debouncedBudget && coverage?.plan?.budgetReps === budget ? coverage.plan : null;
  const short = plan?.mode === "prioritise";
  useEffect(() => { setPicked(null); }, [plan?.key]);
  // A budget already in force is shown again, until the planner types another.
  useEffect(() => {
    if (coverage?.savedBudget && !budgetTouched.current && budgetText === "") setBudgetText(String(coverage.savedBudget));
  }, [coverage?.savedBudget]);
  const ticked = useMemo(() => picked ?? new Set((plan?.areas ?? []).filter(a => a.selected).map(a => a.id)), [picked, plan]);
  const tickedOutlets = useMemo(() => (plan?.areas ?? []).filter(a => ticked.has(a.id)).reduce((n, a) => n + a.outlets, 0), [plan, ticked]);
  const { data: scorecard } = useQuery<Scorecard>({ queryKey: ["/api/plan/scorecard"], enabled: hasPlan, staleTime: 0 });
  const { data: previous } = useQuery<PreviousPlan | null>({ queryKey: ["/api/plan/previous"], enabled: hasPlan, staleTime: 0 });

  const setup = useMemo(() => blueprint ? {
    reps: budget ?? edits.reps ?? blueprint.headcount.reps,
    workingDays: edits.workingDays ?? blueprint.setup.workingDays,
    minVisitsPerDay: edits.minVisitsPerDay ?? blueprint.setup.minVisitsPerDay,
    maxVisitsPerDay: edits.maxVisitsPerDay ?? blueprint.setup.maxVisitsPerDay,
    balanceBy: edits.balanceBy ?? blueprint.setup.balanceBy,
    maxHopKm: edits.maxHopKm ?? blueprint.setup.maxHopKm,
  } : null, [blueprint, edits, budget]);

  const refreshAll = () => {
    for (const key of ["/api/health", "/api/outlets", "/api/schedules", "/api/reps", "/api/dashboard/metrics", "/api/analysis", "/api/rtm/blueprint",
      "/api/rtm/coverage", "/api/rtm/route-ends", "/api/plan/scorecard", "/api/plan/previous", "/api/plan/calendar", "/api/plan/kpis", "/api/scenarios", "/api/outlets/excluded", "/api/outlets/duplicates", "/api/role-hierarchies", "/api/role-schedules"]) {
      queryClient.invalidateQueries({ queryKey: [key] });
    }
  };

  // ---- click one: upload
  const upload = (file: File) => {
    if (!canEdit) return;
    const form = new FormData();
    form.append("file", file);
    setUploading({ pct: 0, stage: "Uploading" });
    const xhr = new XMLHttpRequest();
    xhr.withCredentials = true;
    xhr.upload.onprogress = e => { if (e.lengthComputable) setUploading({ pct: Math.round((e.loaded / e.total) * 100), stage: "Uploading" }); };
    xhr.upload.onloadend = () => setUploading({ pct: 100, stage: "Reading outlets and checking the data" });
    xhr.onload = () => {
      setUploading(null);
      let data: any = null;
      try { data = JSON.parse(xhr.responseText); } catch { /* handled below */ }
      if (xhr.status >= 400 || !data?.success) {
        toast({ title: "Upload failed", description: data?.message || "The file could not be read.", variant: "destructive" });
        return;
      }
      setReplan(true);
      setEdits({});
      setBudgetText(""); budgetTouched.current = false; setPicked(null);
      setUploads(n => n + 1);
      refreshAll();
      toast({ title: `${fmt(data.analysis?.outlets ?? 0)} outlets loaded`, description: "Your RTM blueprint is ready below." });
    };
    xhr.onerror = () => { setUploading(null); toast({ title: "Upload failed", description: "Network error.", variant: "destructive" }); };
    xhr.open("POST", "/api/upload");
    xhr.send(form);
  };

  // ---- click two: build
  const build = async () => {
    if (!blueprint || !setup) return;
    setBuilding({ percent: 0, stage: "Starting", detail: "" });
    // Everything on screen, the team size included: the blueprint the planner
    // is looking at already carries their edits.
    let overrides: Record<string, unknown> = {
      workingDays: setup.workingDays, workingDaysPerWeek: setup.workingDays.length,
      minVisitsPerDay: Math.min(setup.minVisitsPerDay, setup.maxVisitsPerDay), maxVisitsPerDay: Math.max(setup.minVisitsPerDay, setup.maxVisitsPerDay),
      balanceBy: setup.balanceBy, maxHopKm: setup.maxHopKm, reps: setup.reps,
      cycleMode: blueprint.setup.cycleMode, cycleWorkingDays: blueprint.setup.cycleWorkingDays,
    };
    const body: Record<string, unknown> = {};
    if (budget !== null && plan) {
      // A budgeted team: the outlets it covers are settled first, and the band and
      // the rest are then read from those outlets. Only the planner's own changes go along.
      overrides = {
        reps: budget, cycleMode: blueprint.setup.cycleMode, cycleWorkingDays: blueprint.setup.cycleWorkingDays,
        ...(edits.workingDays ? { workingDays: setup.workingDays, workingDaysPerWeek: setup.workingDays.length } : {}),
        ...(edits.minVisitsPerDay && edits.maxVisitsPerDay ? { minVisitsPerDay: Math.min(setup.minVisitsPerDay, setup.maxVisitsPerDay), maxVisitsPerDay: Math.max(setup.minVisitsPerDay, setup.maxVisitsPerDay) } : {}),
        ...(edits.balanceBy ? { balanceBy: setup.balanceBy } : {}),
        ...(edits.maxHopKm ? { maxHopKm: setup.maxHopKm } : {}),
      };
      body.coverage = { reps: budget, key: plan.key, query: debouncedQs, ...(short ? { areaIds: Array.from(ticked) } : {}) };
    }
    body.overrides = overrides;
    try {
      const result: any = await runJob("/api/rtm/autopilot", body, p => setBuilding(p));
      if (result && (result.success === false || result.message?.startsWith?.("Failed"))) throw new Error(result.message);
      setReplan(false);
      refreshAll();
      const sc = result?.scorecard as Scorecard | undefined;
      toast({ title: sc ? `RTM built: grade ${sc.grade}` : "RTM built", description: sc?.headline });
    } catch (err) {
      toast({ title: "The plan could not be built", description: (err as Error).message, variant: "destructive" });
    } finally {
      setBuilding(null);
    }
  };

  // Put back what an earlier budget left out; the next build plans all of it.
  const bringBack = async () => {
    try {
      const r = await (await apiRequest("POST", "/api/outlets/restore", { scope: "budget" })).json() as { restored: number };
      budgetTouched.current = true; setBudgetText(""); setPicked(null);
      refreshAll();
      toast({ title: `${fmt(r.restored)} outlets are back`, description: "Build to put them in the plan." });
    } catch (err) {
      toast({ title: "Could not bring them back", description: (err as Error).message, variant: "destructive" });
    }
  };

  const onDrop = (e: React.DragEvent) => {
    e.preventDefault(); setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) upload(f);
  };

  const showBlueprint = hasOutlets && (!hasPlan || replan) && !building;
  const showResult = hasPlan && !replan && !building && !!scorecard;
  const stage = !hasOutlets ? 1 : !hasPlan || replan ? 2 : 3;

  return (
    <section className="overflow-hidden rounded-2xl border bg-card shadow-apple" data-testid="rtm-studio">
      <div className="flex flex-wrap items-center justify-between gap-3 border-b bg-gradient-to-r from-primary/[0.04] via-transparent to-transparent px-5 py-4">
        <div className="flex items-center gap-3">
          <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-[hsl(var(--brand-from))] to-[hsl(var(--brand-to))] shadow-[0_6px_16px_-6px_hsl(var(--primary)/0.6)]"><Sparkles className="h-5 w-5 text-white" /></div>
          <div>
            <h2 className="text-[17px] font-semibold tracking-tight text-foreground">RTM Studio</h2>
            <p className="text-sm text-muted-foreground">Your route-to-market plan in two clicks: drop the outlet list, then build.</p>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <StepDot n={1} label="Upload" state={stage > 1 ? "done" : "active"} />
          <span className={`hidden h-px w-6 sm:block ${stage > 1 ? "bg-success/50" : "bg-border"}`} aria-hidden />
          <StepDot n={2} label="Build" state={stage > 2 ? "done" : stage === 2 ? "active" : "todo"} />
          <span className={`hidden h-px w-6 sm:block ${stage > 2 ? "bg-success/50" : "bg-border"}`} aria-hidden />
          <StepDot n={3} label="Roll out" state={stage === 3 ? "active" : "todo"} />
        </div>
      </div>

      <div className="p-5">
        {/* ---------- empty: drop zone ---------- */}
        {!hasOutlets && (
          <div
            onDragOver={e => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => canEdit && !uploading && fileInput.current?.click()}
            className={`flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed px-6 py-14 text-center transition ${
              dragOver ? "border-primary bg-primary/5" : "border-input bg-muted/40 hover:border-primary/50 hover:bg-primary/[0.03]"}`}
            data-testid="rtm-dropzone"
          >
            {uploading ? (
              <div className="w-full max-w-sm">
                <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-primary" />
                <p className="text-sm font-medium">{uploading.stage}…</p>
                <Progress value={uploading.pct} className="mt-3" />
              </div>
            ) : (
              <>
                <span className="mb-4 flex h-12 w-12 items-center justify-center rounded-2xl border bg-card shadow-apple-md">
                  <CloudUpload className="h-6 w-6 text-primary" />
                </span>
                <p className="text-base font-semibold text-foreground">Drop your outlet list here</p>
                <p className="mt-1 max-w-md text-sm text-muted-foreground">
                  CSV or Excel with outlet name, latitude and longitude. Visit frequency, channel and call time are used when the file has them.
                </p>
                {canEdit ? <Button variant="brand" className="mt-5" data-testid="rtm-choose-file">Choose file</Button>
                  : <p className="mt-3 text-xs text-muted-foreground">Your account can view plans but not upload.</p>}
              </>
            )}
          </div>
        )}
        <input ref={fileInput} type="file" accept=".csv,.xlsx,.xls" className="hidden" data-testid="rtm-file-input"
          onChange={e => { const f = e.target.files?.[0]; if (f) upload(f); e.target.value = ""; }} />

        {/* ---------- building ---------- */}
        {building && (
          <div className="mx-auto max-w-xl py-10 text-center" data-testid="rtm-building">
            <Loader2 className="mx-auto mb-3 h-8 w-8 animate-spin text-primary" />
            <p className="text-base font-semibold">Building your RTM</p>
            <p className="mt-1 text-sm text-muted-foreground">{building.stage}{building.detail ? ` · ${building.detail}` : ""}</p>
            <Progress value={building.percent} className="mt-4" />
            <p className="mt-3 text-xs text-muted-foreground">Territories, days, weeks and the driving order of every route. Large universes take a few minutes.</p>
          </div>
        )}

        {/* ---------- blueprint ---------- */}
        {showBlueprint && (
          !blueprint ? (
            <div className="flex items-center gap-2 py-10 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Reading your outlets…</div>
          ) : (
            <div className="grid gap-5 lg:grid-cols-5" data-testid="rtm-blueprint">
              {/* First, what the file holds twice: removed here, before anything is planned. */}
              <DuplicateReview canEdit={canEdit} onChanged={refreshAll} />

              {/* Then where the days start and end: it sets how much of a day is left for calls, so it comes before the team. */}
              <RouteEndsCard key={uploads} canEdit={canEdit} teamSize={setup?.reps ?? null} onPending={setEndsPending}
                commute={{ minutes: blueprint.workload.commuteMinutes, fromPoints: blueprint.workload.commuteSource === "start and end points" }} />

              {/* Then the team: what everything takes, what the budget holds, and where a smaller team should work. */}
              <div className="rounded-xl border bg-card p-4 shadow-xs lg:col-span-5" data-testid="rtm-team">
                <div className="flex items-center gap-2 text-sm font-medium"><Users className="h-4 w-4 text-muted-foreground" /> Team size</div>
                <div className="mt-2 grid gap-5 lg:grid-cols-5">
                  <div className="lg:col-span-3">
                    <p className="text-[15px] leading-relaxed text-foreground" data-testid="rtm-full-coverage">
                      Covering all <strong>{fmt(coverage?.universe.outlets ?? blueprint.market.active)} outlets</strong> takes{" "}
                      <strong>{coverage?.universe.recommendedReps ?? blueprint.headcount.reps} reps</strong>.
                    </p>
                    <p className="mt-1 text-xs text-muted-foreground">{coverage?.universe.reason ?? blueprint.headcount.reason}</p>
                    {budget === null && !(coverage?.universe.heldForBudget) && (
                      <div className="mt-3 flex flex-wrap gap-2" data-testid="rtm-headcount-options">
                        {blueprint.headcount.options.map(o => (
                          <button key={o.reps} type="button" onClick={() => setEdits(e => ({ ...e, reps: o.reps }))}
                            className={`rounded-lg border px-3 py-1.5 text-left text-sm transition ${setup!.reps === o.reps ? "border-primary bg-primary/[0.06] font-semibold text-foreground ring-2 ring-primary/15" : "border-border bg-card hover:border-input hover:bg-muted/50"}`}
                            data-testid={`rtm-reps-${o.reps}`}>
                            {o.reps} rep{o.reps === 1 ? "" : "s"}
                            <span className="block text-xs font-normal text-muted-foreground">{o.visitsPerDay} visits a day{o.reps === blueprint.headcount.reps ? " · recommended" : ""}</span>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                  <div className="lg:col-span-2">
                    <label htmlFor="rtm-budget" className="text-sm font-medium text-foreground">How many reps are budgeted?</label>
                    <div className="mt-1.5 flex items-center gap-2 text-sm">
                      <input id="rtm-budget" type="number" min={1} max={500} inputMode="numeric" value={budgetText} disabled={!canEdit}
                        placeholder={String(coverage?.universe.recommendedReps ?? blueprint.headcount.reps)}
                        onChange={e => { budgetTouched.current = true; setBudgetText(e.target.value.replace(/[^0-9]/g, "").slice(0, 3)); }}
                        className="h-9 w-20 rounded-lg border border-input bg-card px-2.5 tabular-nums shadow-xs focus:border-primary/60 focus:outline-none focus:ring-4 focus:ring-primary/10" data-testid="rtm-budget" />
                      <span className="text-muted-foreground">reps</span>
                      {budgetText !== "" && <Button variant="ghost" size="sm" onClick={() => { budgetTouched.current = true; setBudgetText(""); }}>Clear</Button>}
                    </div>
                    <p className="mt-2 text-xs leading-relaxed text-muted-foreground" data-testid="rtm-budget-status">
                      {budget === null ? "Leave it empty to plan with the recommended team. With fewer reps than that, the app works out which towns and areas to cover first."
                        : !plan ? <span className="inline-flex items-center gap-1.5"><Loader2 className="h-3.5 w-3.5 animate-spin" /> Working out what {budget} rep{budget === 1 ? "" : "s"} can cover…</span>
                        : short ? `Not enough for everything. Below is what ${budget} rep${budget === 1 ? "" : "s"} can cover, where it returns the most.`
                        : budget > (coverage?.universe.recommendedReps ?? 0) ? `More than the work needs: every outlet is covered, with lighter days of about ${plan.hoursPerDayIfAll} hours.`
                        : budget === coverage?.universe.recommendedReps ? "That is the recommended team: every outlet is covered."
                        : `${budget} rep${budget === 1 ? "" : "s"} can still cover every outlet, with fuller days: about ${plan.hoursPerDayIfAll} hours on average.`}
                    </p>
                  </div>
                </div>
                {!!coverage?.universe.heldForBudget && !short && (
                  <div className="mt-3 flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning/[0.06] px-3 py-2 text-sm" data-testid="rtm-budget-held">
                    <span>
                      <strong>{fmt(coverage.universe.heldForBudget)} outlets</strong> are outside the plan{coverage.savedBudget ? ` from a budget of ${coverage.savedBudget} reps` : " from an earlier budget"}.
                      {budget !== null && plan ? " Building brings them back." : ""}
                    </span>
                    {canEdit && !(budget !== null && plan) && <Button variant="outline" size="sm" onClick={bringBack} data-testid="rtm-budget-restore">Bring them back</Button>}
                  </div>
                )}
                {short && plan && (
                  <div className="mt-4 border-t pt-4">
                    <CoveragePlan plan={plan} picked={ticked} onPick={setPicked} canEdit={canEdit} />
                  </div>
                )}
              </div>

              <div className="space-y-4 lg:col-span-2">
                <div>
                  <p className="eyebrow">Your market</p>
                  <p className="mt-1.5 text-[15px] leading-relaxed text-foreground" data-testid="rtm-market">
                    <strong>{fmt(blueprint.market.active)} outlets</strong>
                    {blueprint.market.country ? ` in ${blueprint.market.country}` : ""}, a {blueprint.market.character} market
                    {` reaching about ${Math.round(blueprint.market.radiusKm)} km from its centre`}. {fmt(blueprint.frequency.monthlyVisits)} visits a month.
                  </p>
                  {blueprint.channels.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {blueprint.channels.slice(0, 6).map(c => (
                        <span key={c.key} className="rounded-md border bg-card px-2 py-0.5 text-xs text-foreground shadow-xs">
                          {c.label} {fmt(c.count)} · {c.callMinutes} min
                        </span>
                      ))}
                    </div>
                  )}
                </div>
                <div>
                  <p className="eyebrow mb-2">Data checks</p>
                  <CheckList checks={blueprint.checks} testid="rtm-blueprint-checks" />
                </div>
              </div>

              <div className="space-y-4 lg:col-span-3">
                <p className="eyebrow">Recommended setup <span className="font-normal normal-case tracking-normal">· change anything before you build</span></p>

                <div className="grid gap-3 sm:grid-cols-2">
                  {/* working week */}
                  <div className="rounded-xl border bg-card p-3.5 shadow-xs">
                    <div className="flex items-center gap-2 text-sm font-medium"><CalendarDays className="h-4 w-4 text-muted-foreground" /> Working week</div>
                    <div className="mt-2 flex flex-wrap gap-1" data-testid="rtm-week">
                      {WEEK.map(d => {
                        const on = setup!.workingDays.includes(d.iso);
                        return (
                          <button key={d.iso} type="button"
                            onClick={() => setEdits(e => {
                              const cur = e.workingDays ?? blueprint.setup.workingDays;
                              const next = on ? cur.filter(x => x !== d.iso) : [...cur, d.iso];
                              const ordered = WEEK.map(w => w.iso).filter(x => next.includes(x));
                              return ordered.length ? { ...e, workingDays: ordered } : e;
                            })}
                            className={`h-7 w-9 rounded-md text-xs font-medium ${on ? "bg-foreground text-card shadow-xs" : "bg-muted text-muted-foreground hover:text-foreground"}`}>
                            {d.short}
                          </button>
                        );
                      })}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{blueprint.setup.weekLabel}, {blueprint.setup.weekSource}.</p>
                  </div>

                  {/* visits band */}
                  <div className="rounded-xl border bg-card p-3.5 shadow-xs">
                    <div className="flex items-center gap-2 text-sm font-medium"><Store className="h-4 w-4 text-muted-foreground" /> Visits a day</div>
                    <div className="mt-2 flex items-center gap-2 text-sm">
                      <input type="number" min={1} max={80} value={setup!.minVisitsPerDay} aria-label="Minimum visits a day"
                        onChange={e => setEdits(x => ({ ...x, minVisitsPerDay: Math.max(1, Number(e.target.value) || 1) }))}
                        className="h-9 w-16 rounded-lg border border-input bg-card px-2.5 tabular-nums shadow-xs focus:border-primary/60 focus:outline-none focus:ring-4 focus:ring-primary/10" data-testid="rtm-min-visits" />
                      <span>to</span>
                      <input type="number" min={1} max={80} value={setup!.maxVisitsPerDay} aria-label="Maximum visits a day"
                        onChange={e => setEdits(x => ({ ...x, maxVisitsPerDay: Math.max(1, Number(e.target.value) || 1) }))}
                        className="h-9 w-16 rounded-lg border border-input bg-card px-2.5 tabular-nums shadow-xs focus:border-primary/60 focus:outline-none focus:ring-4 focus:ring-primary/10" data-testid="rtm-max-visits" />
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">
                      {blueprint.setup.bandSource === "workload"
                        ? `From the workload: about ${blueprint.workload.sustainableCallsPerDay} calls fit an ${blueprint.workload.shiftHours}-hour day.`
                        : "As in your last plan."}
                    </p>
                  </div>

                  {/* balance */}
                  <div className="rounded-xl border bg-card p-3.5 shadow-xs sm:col-span-2">
                    <div className="flex items-center gap-2 text-sm font-medium"><Scale className="h-4 w-4 text-muted-foreground" /> Balance days by</div>
                    <div className="mt-2 inline-flex rounded-lg bg-muted p-1" data-testid="rtm-balance">
                      {(["time", "visits"] as const).map(b => (
                        <button key={b} type="button" onClick={() => setEdits(e => ({ ...e, balanceBy: b }))}
                          className={`rounded-md px-3 py-1 text-sm ${setup!.balanceBy === b ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}>
                          {b === "time" ? "Working time" : "Visit count"}
                        </button>
                      ))}
                    </div>
                    <p className="mt-2 text-xs text-muted-foreground">{blueprint.setup.balanceReason}</p>
                  </div>
                </div>

                {budget === null && <div className="flex items-start gap-3 rounded-xl border border-primary/15 bg-primary/[0.04] px-4 py-3 text-sm leading-relaxed" data-testid="rtm-workday">
                  <Clock className="mt-0.5 h-4 w-4 shrink-0 text-primary" />
                  <span>
                    A typical day: <strong>{blueprint.headcount.visitsPerDay}</strong> calls of about {Math.round(blueprint.workload.callMinutes)} min, plus driving
                    {blueprint.workload.commuteSource === "start and end points" ? ` (${blueprint.workload.commuteMinutes} min of it from the start point and back)` : ""},
                    is about <strong>{blueprint.workload.dayHoursAtBand} h</strong> of an {blueprint.workload.shiftHours}-hour shift.
                    {" "}Distances: {blueprint.setup.distanceMode === "road" ? "real roads" : "straight line"}; longest drive between calls {setup!.maxHopKm} km.
                  </span>
                </div>}

                <div className="flex flex-wrap items-center gap-3">
                  <Button variant="brand" size="lg" className="px-6" onClick={build} data-testid="rtm-build"
                    disabled={!canEdit || bpLoading || endsPending || choiceQs !== debouncedQs || (budget !== null && (!plan || covLoading)) || (short && tickedOutlets === 0)}>
                    <Sparkles className="h-4 w-4" /> {budget !== null && plan ? `Build for ${budget} rep${budget === 1 ? "" : "s"}${short ? ` · ${fmt(tickedOutlets)} outlets` : ""}` : "Build my RTM"}
                  </Button>
                  {hasPlan && <Button variant="ghost" className="" onClick={() => setReplan(false)}>Back to the current plan</Button>}
                  {canEdit && <Button variant="ghost" className="" onClick={() => fileInput.current?.click()}>Upload a different file</Button>}
                </div>
                {endsPending && canEdit && (
                  <p className="text-xs text-muted-foreground" data-testid="rtm-build-waits">
                    Finish the start and end points above, or set them to "Not fixed", to build.
                  </p>
                )}
              </div>
            </div>
          )
        )}

        {/* ---------- result ---------- */}
        {showResult && scorecard && (
          <div className="space-y-5" data-testid="rtm-result">
            <div className="flex flex-wrap items-center gap-4">
              <div className={`flex h-16 w-16 flex-col items-center justify-center rounded-2xl bg-gradient-to-br text-white ring-1 ring-inset ring-white/20 ${GRADE_STYLE[scorecard.grade]}`} data-testid="rtm-grade">
                <span className="text-3xl font-semibold leading-none tracking-tight">{scorecard.grade}</span>
                <span className="mt-1 text-[10px] font-medium tabular-nums opacity-90">{scorecard.score}/100</span>
              </div>
              <div className="min-w-0 flex-1">
                <p className="eyebrow">Your RTM</p>
                <p className="mt-1 text-[15px] font-medium leading-snug text-foreground" data-testid="rtm-headline">{scorecard.headline}</p>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button variant="brand" data-testid="rtm-download-pjp"
                  onClick={() => downloadFile("/api/export/pjp", "journey_plan.xlsx").catch(e => toast({ title: "Download failed", description: (e as Error).message, variant: "destructive" }))}>
                  <Download className="h-4 w-4" /> Download journey plan
                </Button>
                <Link href="/rep-map"><Button variant="outline" className=""><MapPinned className="h-4 w-4" /> Rep Map</Button></Link>
                <Link href="/territories"><Button variant="outline" className=""><MapIcon className="h-4 w-4" /> Territory Map</Button></Link>
                {canEdit && <Button variant="ghost" className="" onClick={() => setReplan(true)} data-testid="rtm-replan"><RotateCcw className="h-4 w-4" /> Re-plan</Button>}
              </div>
            </div>

            {!!coverage?.universe.heldForBudget && (
              <div className="flex flex-wrap items-center gap-3 rounded-xl border border-primary/15 bg-primary/[0.04] px-4 py-3 text-sm" data-testid="rtm-budget-note">
                <span>
                  A plan on a budget{coverage.savedBudget ? ` of ${coverage.savedBudget} reps` : ""}: it covers <strong>{fmt(coverage.universe.outlets - coverage.universe.heldForBudget)}</strong> of {fmt(coverage.universe.outlets)} outlets,
                  the towns and areas where the team returns the most. {fmt(coverage.universe.heldForBudget)} are outside it; covering everything takes {coverage.universe.recommendedReps} reps.
                </span>
                {canEdit && <Button variant="outline" size="sm" onClick={() => setReplan(true)}>Change the budget</Button>}
              </div>
            )}

            {previous && <AgainstPrevious now={scorecard} before={previous} />}

            <div className="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-7">
              <Tile icon={Users} label="Reps" value={fmt(scorecard.kpis.reps)} sub={`${fmt(scorecard.kpis.dayRoutes)} day routes`} testid="rtm-kpi-reps" />
              <Tile icon={Store} label="Outlets planned" value={`${scorecard.kpis.coveragePct}%`} sub={`${fmt(scorecard.kpis.planned)}${scorecard.kpis.heldForReview ? ` · ${scorecard.kpis.heldForReview} held` : ""}`} testid="rtm-kpi-coverage" />
              <Tile icon={CalendarDays} label="Visits a day" value={`${scorecard.kpis.visitsPerDay.avg}`} sub={`${scorecard.kpis.visitsPerDay.min} to ${scorecard.kpis.visitsPerDay.max}`} />
              <Tile icon={Route} label="Km a day" value={`${scorecard.kpis.kmPerDay}`} testid="rtm-kpi-km"
                sub={scorecard.kpis.fixedEnds ? `${scorecard.kpis.fixedEnds.kmPerDay} from the start point and back · ${scorecard.kpis.kmBasis === "road" ? "road" : "straight line"}`
                  : `${fmt(scorecard.kpis.kmPerMonth)} a month · ${scorecard.kpis.kmBasis === "road" ? "road" : "straight line"}`} />
              <Tile icon={Clock} label="Workday" value={`${scorecard.kpis.workdayHours} h`} sub={`longest ${scorecard.kpis.maxWorkdayHours} h of ${scorecard.kpis.shiftHours}${scorecard.kpis.driveTimeBasis === "road-time" ? " · road times" : ""}`} />
              <Tile icon={Layers} label="Overlap" value={`${scorecard.kpis.routeOverlapPct}%`} sub={`territories ${scorecard.kpis.territoryOverlapPct}%`} />
              <Tile icon={Scale} label="Balance" value={`±${(scorecard.kpis.repBalancePct / 2).toFixed(1)}%`} sub={scorecard.kpis.balanceBy === "time" ? "by working time" : "by visits"} />
            </div>

            <div className="grid gap-5 lg:grid-cols-2">
              <div>
                <p className="eyebrow mb-2">Checks before roll-out</p>
                <CheckList checks={scorecard.checks} testid="rtm-checks" />
              </div>
              <div>
                <button type="button" className="eyebrow mb-2 flex items-center gap-1 hover:text-foreground" onClick={() => setShowReps(v => !v)} data-testid="rtm-toggle-reps">
                  Reps ({scorecard.perRep.length}) {showReps ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
                </button>
                <div className={`overflow-auto rounded-xl border bg-card ${showReps ? "max-h-[420px]" : "max-h-[248px]"}`}>
                  <table className="w-full text-sm" data-testid="rtm-rep-table">
                    <thead className="sticky top-0 z-10 bg-muted/90 text-[11px] uppercase tracking-[0.05em] text-muted-foreground backdrop-blur">
                      <tr>
                        <th className="px-3 py-2.5 text-left font-semibold">Rep</th>
                        <th className="px-2 py-2.5 text-right font-semibold">Outlets</th>
                        <th className="px-2 py-2.5 text-right font-semibold">Visits/day</th>
                        <th className="px-2 py-2.5 text-right font-semibold">Km/day</th>
                        <th className="px-2 py-2.5 text-right font-semibold">Hours/day</th>
                        <th className="px-3 py-2.5 text-right font-semibold">Long drives</th>
                      </tr>
                    </thead>
                    <tbody>
                      {scorecard.perRep.map(r => (
                        <tr key={r.repId} className="border-t hover:bg-muted/40">
                          <td className="px-3 py-2 font-medium">{r.name}</td>
                          <td className="px-2 py-2 text-right tabular-nums">{fmt(r.outlets)}</td>
                          <td className="px-2 py-2 text-right tabular-nums">{r.visitsPerDay.avg} <span className="text-xs text-muted-foreground">({r.visitsPerDay.min}-{r.visitsPerDay.max})</span></td>
                          <td className="px-2 py-2 text-right tabular-nums">{r.kmPerDay}{r.fixedKmPerDay != null && <span className="text-xs text-muted-foreground" title="Of which from the start point and back to the end point"> ({r.fixedKmPerDay} start/end)</span>}</td>
                          <td className={`px-2 py-2 text-right tabular-nums ${r.maxHoursPerDay > scorecard.kpis.shiftHours + 0.25 ? "text-warning" : ""}`}>{r.hoursPerDay} <span className="text-xs text-muted-foreground">(max {r.maxHoursPerDay})</span></td>
                          <td className="px-3 py-2 text-right tabular-nums">{r.longHops}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          </div>
        )}

        {hasPlan && !replan && !building && !scorecard && (
          <div className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" /> Scoring the plan…</div>
        )}
      </div>
    </section>
  );
}
