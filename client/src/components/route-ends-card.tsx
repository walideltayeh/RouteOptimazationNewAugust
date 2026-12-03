import { useEffect, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { MapPin, Plus, Trash2, ClipboardPaste, Loader2, CheckCircle2, AlertTriangle, XCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { apiRequest } from "@/lib/queryClient";
import {
  parsePoint, parseBaseRows, formatPoint, samePoint,
  type GeoPoint, type RepEnds, type RouteEndsBase, type RouteEndsSetting,
} from "@shared/route-ends";

interface RouteEndsView {
  setting: RouteEndsSetting; problems: string[]; warnings: string[]; allowanceMinutes: number;
  plan: { fixedReps: number; reps: number } | null;
}

type Mode = RouteEndsSetting["mode"];
/** Where the day ends: back at the start point, at the last call (nothing fixed), or at another place. */
type EndKind = "start" | "open" | "other";
interface Row { id: number; label: string; start: string; endKind: EndKind; end: string; reps: string }

let nextRowId = 1;
const blankRow = (): Row => ({ id: nextRowId++, label: "", start: "", endKind: "start", end: "", reps: "1" });
const rowOf = (e: (RepEnds & { reps?: number }) | undefined): Row => {
  if (!e) return blankRow();
  const round = !!e.start && !!e.end && samePoint(e.start, e.end);
  return {
    id: nextRowId++, label: e.label ?? e.start?.label ?? e.end?.label ?? "",
    start: formatPoint(e.start), endKind: !e.end ? "open" : round ? "start" : "other",
    end: e.end && !round ? formatPoint(e.end) : "", reps: String(e.reps ?? 1),
  };
};

type RowProblem = "start" | "end" | "missing";
/** What a row says: its points, or which part cannot be read. A row with nothing in it is `blank`. */
function readRow(r: Row): { blank: boolean; problem: RowProblem | null; base: RouteEndsBase | null } {
  const startText = r.start.trim(), endText = r.end.trim(), label = r.label.trim().slice(0, 60);
  const start = startText ? parsePoint(startText) : null;
  if (startText && !start) return { blank: false, problem: "start", base: null };
  let end: GeoPoint | null = null;
  if (r.endKind === "start") end = start ? { ...start } : null;
  else if (r.endKind === "other") {
    end = endText ? parsePoint(endText) : null;
    if (endText && !end) return { blank: false, problem: "end", base: null };
  }
  if (!start && !end) {
    const blank = !label && !startText && !endText;
    return { blank, problem: blank ? null : "missing", base: null };
  }
  const reps = Math.max(1, Math.min(200, parseInt(r.reps, 10) || 1));
  return { blank: false, problem: null, base: { start, end, reps, ...(label ? { label } : {}) } };
}

const pt = (p: GeoPoint | null | undefined) => (p ? `${p.lat},${p.lng}` : "-");
const nameOf = (e: RepEnds | undefined) => e?.label ?? e?.start?.label ?? e?.end?.label ?? "";
/** One line that is the same for the same answer, wherever its name is kept and however its fields are ordered. */
function canon(s: RouteEndsSetting | null | undefined): string {
  if (!s || s.mode === "none") return "none";
  if (s.mode === "shared") return `shared|${pt(s.shared?.start)}|${pt(s.shared?.end)}|${nameOf(s.shared)}`;
  return `perRep|${(s.bases ?? []).map(b => `${pt(b.start)}|${pt(b.end)}|${nameOf(b)}|${b.reps}`).join(";")}`;
}

const PROBLEM_TEXT: Record<RowProblem, string> = {
  start: "The start is not a point this can read. Use coordinates such as 33.8938, 35.5018, or the long map link that has them in it.",
  end: "The end is not a point this can read. Use coordinates such as 33.8938, 35.5018, or the long map link that has them in it.",
  missing: "Give a start point, or choose where the day ends.",
};
const inputClass = "h-9 w-full rounded-lg border border-input bg-card px-2.5 text-sm shadow-xs placeholder:text-muted-foreground focus:border-primary/60 focus:outline-none focus:ring-4 focus:ring-primary/10 disabled:opacity-60";
const POINT_HINT = "33.8938, 35.5018 or a map link";

/** One start-and-end line: a place the day starts, and where it ends. */
function EndsFields({ row, onChange, disabled, withReps, onRemove, testid }: {
  row: Row; onChange: (next: Row) => void; disabled: boolean; withReps: boolean; onRemove?: () => void; testid: string;
}) {
  const read = readRow(row);
  // A pasted link is turned into the coordinates it carries, so the planner sees what was read.
  const tidy = (field: "start" | "end") => {
    const p = parsePoint(row[field]);
    if (p && row[field].trim() !== formatPoint(p)) onChange({ ...row, [field]: formatPoint(p) });
  };
  return (
    <div className="rounded-lg border bg-muted/30 p-2.5" data-testid={testid}>
      <div className="grid gap-2 sm:grid-cols-12">
        <label className="sm:col-span-3">
          <span className="mb-1 block text-xs text-muted-foreground">{withReps ? "Rep or depot" : "Name of the place"} <span className="opacity-70">(optional)</span></span>
          <input className={inputClass} value={row.label} disabled={disabled} maxLength={60} placeholder={withReps ? "Tripoli depot" : "Main depot"}
            onChange={e => onChange({ ...row, label: e.target.value })} data-testid={`${testid}-label`} />
        </label>
        <label className={withReps ? "sm:col-span-3" : "sm:col-span-4"}>
          <span className="mb-1 block text-xs text-muted-foreground">Start point</span>
          <input className={`${inputClass} ${read.problem === "start" ? "border-destructive/60" : ""}`} value={row.start} disabled={disabled} placeholder={POINT_HINT}
            onChange={e => onChange({ ...row, start: e.target.value })} onBlur={() => tidy("start")} data-testid={`${testid}-start`} />
        </label>
        <label className={row.endKind === "other" ? "sm:col-span-2" : withReps ? "sm:col-span-4" : "sm:col-span-5"}>
          <span className="mb-1 block text-xs text-muted-foreground">The day ends</span>
          <select className={inputClass} value={row.endKind} disabled={disabled} onChange={e => onChange({ ...row, endKind: e.target.value as EndKind })} data-testid={`${testid}-endkind`}>
            <option value="start">Back at the start point</option>
            <option value="open">At the last call</option>
            <option value="other">At another place</option>
          </select>
        </label>
        {row.endKind === "other" && (
          <label className={withReps ? "sm:col-span-2" : "sm:col-span-3"}>
            <span className="mb-1 block text-xs text-muted-foreground">End point</span>
            <input className={`${inputClass} ${read.problem === "end" ? "border-destructive/60" : ""}`} value={row.end} disabled={disabled} placeholder={POINT_HINT}
              onChange={e => onChange({ ...row, end: e.target.value })} onBlur={() => tidy("end")} data-testid={`${testid}-end`} />
          </label>
        )}
        {withReps && (
          <div className="flex items-end gap-1.5 sm:col-span-2">
            <label className="min-w-0 flex-1">
              <span className="mb-1 block text-xs text-muted-foreground">Reps</span>
              <input className={`${inputClass} tabular-nums`} type="number" min={1} max={200} value={row.reps} disabled={disabled}
                onChange={e => onChange({ ...row, reps: e.target.value.replace(/[^0-9]/g, "").slice(0, 3) })} data-testid={`${testid}-reps`} />
            </label>
            {onRemove && <Button type="button" variant="ghost" size="icon" className="h-9 w-9 shrink-0" disabled={disabled} onClick={onRemove} aria-label="Remove this line"><Trash2 className="h-4 w-4" /></Button>}
          </div>
        )}
      </div>
      {read.problem && <p className="mt-1.5 text-xs text-destructive" data-testid={`${testid}-problem`}>{PROBLEM_TEXT[read.problem]}</p>}
    </div>
  );
}

/**
 * Where the reps' days start and end, asked before the plan is built:
 * nothing fixed, one place for the whole team, or a place per rep or depot.
 * The answer is saved as it is given. It changes one thing in the plan: each
 * day's stops are driven from the start point to the end point, and that
 * drive is counted in the day's hours and kilometres. The team size, the
 * territories and which outlet falls on which day stay as with nothing fixed.
 */
export default function RouteEndsCard({ canEdit, teamSize, commute, onPending }: {
  canEdit: boolean;
  /** The team the plan will be built for, to say how a list of reps compares with it. */
  teamSize: number | null;
  /** What the blueprint makes of the saved points: minutes a day getting to the first call and back. */
  commute: { minutes: number; fromPoints: boolean } | null;
  /** True while the answer on screen is not the one saved: still being typed, being saved, or refused. */
  onPending: (pending: boolean) => void;
}) {
  const queryClient = useQueryClient();
  const { data: view } = useQuery<RouteEndsView>({ queryKey: ["/api/rtm/route-ends"], staleTime: 0 });
  const [mode, setMode] = useState<Mode>("none");
  const [shared, setShared] = useState<Row>(blankRow);
  const [rows, setRows] = useState<Row[]>([]);
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<{ key: string; message: string } | null>(null);
  const [notes, setNotes] = useState<string[]>([]);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState("");
  const [pasteEnd, setPasteEnd] = useState<"start" | "open">("start");
  const [pasteNote, setPasteNote] = useState<string | null>(null);

  const load = (s: RouteEndsSetting) => {
    setMode(s.mode);
    setShared(s.mode === "shared" ? rowOf(s.shared) : blankRow());
    setRows(s.mode === "perRep" ? (s.bases ?? []).map(rowOf) : []);
  };
  const loaded = useRef(false);
  useEffect(() => {
    if (view && !loaded.current) { loaded.current = true; load(view.setting); setNotes(view.warnings); }
  }, [view]);

  // What the screen says now: a whole answer, or null while it is still being typed.
  const draft = useMemo<RouteEndsSetting | null>(() => {
    if (mode === "none") return { mode: "none" };
    if (mode === "shared") {
      const r = readRow(shared);
      if (!r.base) return null;
      const { reps: _reps, ...ends } = r.base;
      return { mode: "shared", shared: ends };
    }
    const read = rows.map(readRow);
    if (read.some(r => r.problem)) return null;
    const bases = read.filter(r => r.base).map(r => r.base!);
    return bases.length > 0 ? { mode: "perRep", bases } : null;
  }, [mode, shared, rows]);
  const draftKey = draft ? canon(draft) : null;
  const savedKey = view ? canon(view.setting) : null;

  // Saved a moment after the planner stops typing; the blueprint is then worked out again.
  useEffect(() => {
    if (!canEdit || !view || !loaded.current || draft === null || draftKey === savedKey || refused?.key === draftKey) return;
    const timer = setTimeout(async () => {
      setSaving(true);
      try {
        const next = await (await apiRequest("PUT", "/api/rtm/route-ends", { setting: draft })).json() as RouteEndsView;
        queryClient.setQueryData(["/api/rtm/route-ends"], next);
        setNotes(next.warnings);
        setRefused(null);
        // The server put a point right (typed longitude first): show what it kept.
        if (canon(next.setting) !== draftKey) load(next.setting);
        queryClient.invalidateQueries({ queryKey: ["/api/rtm/blueprint"] });
        queryClient.invalidateQueries({ queryKey: ["/api/rtm/coverage"] });
      } catch (err) {
        setRefused({ key: draftKey!, message: (err as Error).message });
      } finally {
        setSaving(false);
      }
    }, 600);
    return () => clearTimeout(timer);
  }, [draftKey, savedKey, canEdit, refused?.key]);

  const problems = view?.problems ?? [];
  const pending = !!view && canEdit && (draftKey !== savedKey || saving);
  const blocked = pending || (draftKey === savedKey && problems.length > 0);
  useEffect(() => { onPending(blocked); }, [blocked]);
  useEffect(() => () => onPending(false), []);

  const named = useMemo(() => rows.map(readRow).reduce((n, r) => n + (r.base?.reps ?? 0), 0), [rows]);
  const pick = (m: Mode) => {
    setMode(m);
    if (m === "perRep" && rows.length === 0) setRows([blankRow()]);
  };
  const addPasted = (replace: boolean) => {
    const { bases, rejected } = parseBaseRows(pasteText, pasteEnd);
    if (bases.length === 0) { setPasteNote(rejected.length > 0 ? "None of these lines could be read. Each needs a latitude and a longitude after the name." : "Paste at least one line."); return; }
    const kept = replace ? [] : rows.filter(r => !readRow(r).blank);
    setRows([...kept, ...bases.map(rowOf)].slice(0, 300));
    setPasteNote(rejected.length > 0 ? `${bases.length} added. Not read: line${rejected.length === 1 ? "" : "s"} ${rejected.slice(0, 8).map(r => r.line).join(", ")}${rejected.length > 8 ? "…" : ""}.` : null);
    if (rejected.length === 0) { setPasteOpen(false); setPasteText(""); }
  };

  const MODES: { key: Mode; label: string; hint: string }[] = [
    { key: "none", label: "Not fixed", hint: `Each day starts at its first call and ends at its last. ${view?.allowanceMinutes ?? 40} minutes a day are allowed for getting there and home.` },
    { key: "shared", label: "One place for the team", hint: "Every rep leaves from the same place: a depot, a branch, the office." },
    { key: "perRep", label: "Different by rep", hint: "Reps leave from different places: each from home, or several depots with their own reps." },
  ];
  const disabled = !canEdit;

  return (
    <div className="rounded-xl border bg-card p-4 shadow-xs lg:col-span-5" data-testid="rtm-route-ends">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 text-sm font-medium"><MapPin className="h-4 w-4 text-muted-foreground" /> Where does the day start and end?</div>
        <span className="flex items-center gap-1.5 text-xs text-muted-foreground" data-testid="rtm-route-ends-state" aria-live="polite">
          {saving ? <><Loader2 className="h-3.5 w-3.5 animate-spin" /> Saving…</>
            : view && draftKey === savedKey && mode !== "none" && problems.length === 0 ? <><CheckCircle2 className="h-3.5 w-3.5 text-success" /> Saved</> : null}
        </span>
      </div>

      <div className="mt-2.5 inline-flex flex-wrap rounded-lg bg-muted p-1" role="radiogroup" aria-label="Where the day starts and ends" data-testid="rtm-route-ends-mode">
        {MODES.map(m => (
          <button key={m.key} type="button" role="radio" aria-checked={mode === m.key} disabled={disabled} onClick={() => pick(m.key)}
            className={`rounded-md px-3 py-1 text-sm ${mode === m.key ? "bg-card font-medium text-foreground shadow-xs" : "text-muted-foreground hover:text-foreground"}`}
            data-testid={`rtm-route-ends-${m.key}`}>
            {m.label}
          </button>
        ))}
      </div>
      <p className="mt-2 text-xs text-muted-foreground">{MODES.find(m => m.key === mode)!.hint}</p>

      {mode === "shared" && (
        <div className="mt-3">
          <EndsFields row={shared} onChange={setShared} disabled={disabled} withReps={false} testid="rtm-ends-shared" />
        </div>
      )}

      {mode === "perRep" && (
        <div className="mt-3 space-y-2">
          {rows.map((r, i) => (
            <EndsFields key={r.id} row={r} disabled={disabled} withReps testid={`rtm-ends-row-${i}`}
              onChange={next => setRows(list => list.map(x => (x.id === r.id ? next : x)))}
              onRemove={() => setRows(list => list.filter(x => x.id !== r.id))} />
          ))}
          {canEdit && (
            <div className="flex flex-wrap items-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={() => setRows(list => [...list, blankRow()])} data-testid="rtm-ends-add"><Plus className="h-4 w-4" /> Add a rep or depot</Button>
              <Button type="button" variant="ghost" size="sm" onClick={() => { setPasteOpen(v => !v); setPasteNote(null); }} data-testid="rtm-ends-paste-toggle"><ClipboardPaste className="h-4 w-4" /> Paste a list</Button>
            </div>
          )}
          {pasteOpen && (
            <div className="rounded-lg border bg-muted/30 p-3" data-testid="rtm-ends-paste">
              <p className="text-xs leading-relaxed text-muted-foreground">
                One rep or depot per line, copied from Excel or typed: <span className="text-foreground">name, start latitude, start longitude</span>, then the end latitude and longitude if the day ends somewhere else,
                and a last whole number if several reps start there.
              </p>
              <Textarea className="mt-2 min-h-[96px] font-mono text-xs" value={pasteText} onChange={e => setPasteText(e.target.value)}
                placeholder={"Tripoli depot, 34.4367, 35.8497, 3\nRami, 33.5571, 35.3729\nMaya, 33.8463, 35.9020, 33.8938, 35.5018"} data-testid="rtm-ends-paste-text" />
              <div className="mt-2 flex flex-wrap items-center gap-2 text-xs">
                <label className="flex items-center gap-1.5 text-muted-foreground">Where no end is given, the day ends
                  <select className="h-8 rounded-md border border-input bg-card px-2 text-xs text-foreground" value={pasteEnd} onChange={e => setPasteEnd(e.target.value as "start" | "open")}>
                    <option value="start">back at the start point</option>
                    <option value="open">at the last call</option>
                  </select>
                </label>
                <Button type="button" size="sm" variant="outline" onClick={() => addPasted(false)} data-testid="rtm-ends-paste-add">Add to the list</Button>
                {rows.some(r => !readRow(r).blank) && <Button type="button" size="sm" variant="ghost" onClick={() => addPasted(true)}>Replace the list</Button>}
              </div>
              {pasteNote && <p className="mt-2 text-xs text-warning">{pasteNote}</p>}
            </div>
          )}
          {named > 0 && teamSize !== null && (
            <p className="text-xs text-muted-foreground" data-testid="rtm-ends-count">
              {named} rep{named === 1 ? "" : "s"} listed.
              {named < teamSize ? ` The team is ${teamSize}: the other ${teamSize - named} start at their first call and end at their last.`
                : named > teamSize ? ` That is more than the team of ${teamSize}: the ${teamSize} whose places fit the territories best are used.`
                : " Each gets the territory nearest to where they start."}
            </p>
          )}
        </div>
      )}

      {mode !== "none" && canEdit && (
        <p className="mt-2 text-xs text-muted-foreground">
          To get a point: in Google Maps, right-click the place and click the coordinates at the top of the menu to copy them, then paste them here.
        </p>
      )}

      {/* What the answer does to the plan, and anything about it worth a second look. */}
      {refused && refused.key === draftKey && (
        <p className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-sm" role="alert" data-testid="rtm-route-ends-refused">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" /> <span>{refused.message}</span>
        </p>
      )}
      {draftKey === savedKey && problems.map(p => (
        <p key={p} className="mt-3 flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/[0.06] px-3 py-2 text-sm" role="alert" data-testid="rtm-route-ends-problem">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" /> <span>{p} Correct it, or choose "Not fixed".</span>
        </p>
      ))}
      {draftKey === savedKey && problems.length === 0 && notes.map(n => (
        <p key={n} className="mt-3 flex items-start gap-2 text-xs text-foreground" data-testid="rtm-route-ends-note">
          <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0 text-warning" /> <span>{n}</span>
        </p>
      ))}
      {mode !== "none" && draftKey === savedKey && problems.length === 0 && commute?.fromPoints && (
        <p className="mt-3 rounded-lg border border-primary/15 bg-primary/[0.04] px-3 py-2 text-sm leading-relaxed" data-testid="rtm-route-ends-effect">
          From {mode === "shared" ? "this place" : "these places"}, getting to the first call and back takes about <strong>{commute.minutes} minutes</strong> of an average day
          {view ? ` (the plan allows ${view.allowanceMinutes})` : ""}. The plan itself does not change: the same team, the same territories and the same outlets on the same days as with nothing fixed. Each day's route is driven from the start point to the end point, and that drive is counted in the day's hours and kilometres.
        </p>
      )}
    </div>
  );
}
