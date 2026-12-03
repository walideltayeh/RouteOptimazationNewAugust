import { useEffect, useMemo, useRef, useState } from "react";
import { Check, ChevronDown, ChevronRight, MapPin, Minus, Store, Users, UsersRound } from "lucide-react";

// ---- shapes of the server's coverage plan (server/coverage.ts)
export interface CoverageAreaView {
  id: string; city: string; name: string; kind: "town" | "district" | "outlying";
  outlets: number; visits: number; reps: number; repDays: number; sellingShare: number;
  awayKm: number; workedFrom: string | null;
  people: number; peoplePerRepDay: number; value: number | null; score: number; rank: number; selected: boolean;
  points: [number, number][];
}
export interface CoverageTotals { areas: number; outlets: number; visits: number; repDays: number; reps: number; people: number }
export interface CoveragePlanView {
  key: string; budgetReps: number; mode: "all" | "prioritise"; basis: "population" | "value" | "density";
  populationSource: "grid" | "towns" | "none"; cycleDays: number; minimumReps: number; hoursPerDayIfAll: number;
  all: CoverageTotals; covered: CoverageTotals; fixedEnds?: boolean; team: { city: string; reps: number }[]; areas: CoverageAreaView[]; cities: { name: string; note: string | null }[]; notes: string[];
}

const fmt = (n: number) => n.toLocaleString("en-US");
const people = (n: number) => n >= 1e6 ? `${(n / 1e6).toFixed(n >= 1e7 ? 0 : 1)}M` : n >= 1e4 ? `${Math.round(n / 1e3)}k` : fmt(Math.round(n));
const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
const token = (name: string, alpha = 1) => {
  const v = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return v ? `hsl(${v} / ${alpha})` : "#888";
};

/** The outlets on a plain canvas: the ones the team covers in colour, the rest in grey. */
function CoverageMap({ areas, ticked, lit }: { areas: CoverageAreaView[]; ticked: Set<string>; lit: string | null }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current?.parentElement; if (!el) return;
    const ro = new ResizeObserver(() => setWidth(el.clientWidth));
    ro.observe(el); setWidth(el.clientWidth);
    return () => ro.disconnect();
  }, []);
  useEffect(() => {
    const cv = ref.current; if (!cv || width === 0) return;
    const h = 300, dpr = window.devicePixelRatio || 1;
    cv.width = width * dpr; cv.height = h * dpr; cv.style.width = `${width}px`; cv.style.height = `${h}px`;
    const ctx = cv.getContext("2d"); if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, width, h);
    let minLat = Infinity, maxLat = -Infinity, minLng = Infinity, maxLng = -Infinity;
    for (const a of areas) for (const [la, lo] of a.points) { minLat = Math.min(minLat, la); maxLat = Math.max(maxLat, la); minLng = Math.min(minLng, lo); maxLng = Math.max(maxLng, lo); }
    if (!isFinite(minLat)) return;
    const k = Math.cos(((minLat + maxLat) / 2) * Math.PI / 180), pad = 14;
    const spanX = Math.max(1e-6, (maxLng - minLng) * k), spanY = Math.max(1e-6, maxLat - minLat);
    const scale = Math.min((width - 2 * pad) / spanX, (h - 2 * pad) / spanY);
    const ox = (width - spanX * scale) / 2, oy = (h - spanY * scale) / 2;
    const X = (lo: number) => ox + (lo - minLng) * k * scale, Y = (la: number) => h - oy - (la - minLat) * scale;
    const total = areas.reduce((s, a) => s + a.points.length, 0);
    const r = total > 3000 ? 1.1 : total > 800 ? 1.5 : 2.2;
    const draw = (list: CoverageAreaView[], colour: string, radius: number) => {
      ctx.fillStyle = colour; ctx.beginPath();
      for (const a of list) for (const [la, lo] of a.points) { const x = X(lo), y = Y(la); ctx.moveTo(x + radius, y); ctx.arc(x, y, radius, 0, Math.PI * 2); }
      ctx.fill();
    };
    draw(areas.filter(a => !ticked.has(a.id)), token("--muted-foreground", 0.38), r);
    draw(areas.filter(a => ticked.has(a.id)), token("--primary", 0.85), r);
    const on = areas.find(a => a.id === lit);
    if (on) {
      draw([on], token("--foreground", 1), r + 0.8);
      const cx = on.points.reduce((s, p) => s + X(p[1]), 0) / Math.max(1, on.points.length), cy = on.points.reduce((s, p) => s + Y(p[0]), 0) / Math.max(1, on.points.length);
      ctx.strokeStyle = token("--foreground", 0.9); ctx.lineWidth = 1.5; ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI * 2); ctx.stroke();
    }
  }, [areas, ticked, lit, width]);
  return (
    <div className="relative overflow-hidden rounded-xl border bg-muted/30" data-testid="coverage-map">
      <canvas ref={ref} role="img" aria-label="Map of the outlets the team covers and the ones left out" />
      <div className="absolute bottom-2 left-2 flex gap-3 rounded-md bg-card/90 px-2 py-1 text-[11px] text-muted-foreground shadow-xs">
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-primary" /> Covered</span>
        <span className="flex items-center gap-1"><span className="h-2 w-2 rounded-full bg-muted-foreground/50" /> Left out</span>
      </div>
    </div>
  );
}

/** A tick box that can also be half on: a town covered in part. */
function Tick({ state, label, disabled, onChange }: { state: "on" | "off" | "part"; label: string; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <button type="button" role="checkbox" aria-checked={state === "part" ? "mixed" : state === "on"} aria-label={label} disabled={disabled}
      onClick={e => { e.stopPropagation(); onChange(state !== "on"); }}
      className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border transition focus:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 disabled:opacity-50 ${state === "off" ? "border-input bg-card" : "border-primary bg-primary text-primary-foreground"}`}>
      {state === "on" ? <Check className="h-3 w-3" strokeWidth={3} /> : state === "part" ? <Minus className="h-3 w-3" strokeWidth={3} /> : null}
    </button>
  );
}

function Score({ value }: { value: number }) {
  return (
    <span className="inline-flex items-center justify-end gap-1.5 tabular-nums">
      <span className="hidden h-1.5 w-12 overflow-hidden rounded-full bg-muted sm:block">
        <span className={`block h-full rounded-full ${value >= 100 ? "bg-success" : value >= 60 ? "bg-warning" : "bg-muted-foreground/40"}`} style={{ width: `${Math.min(100, value / 2)}%` }} />
      </span>
      {value}
    </span>
  );
}

/**
 * Where a team smaller than the market needs should work: the towns and
 * areas ranked by what a rep-day there returns, the ones the budget covers
 * ticked. The planner can tick and untick; the bar says how much of the
 * team the ticked areas use.
 */
export default function CoveragePlan({ plan, picked, onPick, canEdit }: {
  plan: CoveragePlanView; picked: Set<string>; onPick: (next: Set<string>) => void; canEdit: boolean;
}) {
  const cities = useMemo(() => {
    const by = new Map<string, CoverageAreaView[]>();
    for (const a of plan.areas) { const l = by.get(a.city); if (l) l.push(a); else by.set(a.city, [a]); }
    // In the server's order: the towns the team works in first, then the rest by score.
    const listed = plan.cities.map(c => c.name).filter(n => by.has(n));
    for (const n of Array.from(by.keys())) if (!listed.includes(n)) listed.push(n);
    return listed.map(name => ({ name, areas: by.get(name)!, note: plan.cities.find(c => c.name === name)?.note ?? null }));
  }, [plan]);
  // Towns covered in part are open: that is where there is a choice to look at.
  const [open, setOpen] = useState<Set<string>>(new Set());
  useEffect(() => {
    setOpen(new Set(cities.filter(c => { const n = c.areas.filter(a => a.selected).length; return n > 0 && n < c.areas.length; }).map(c => c.name)));
  }, [plan.key]);
  const [lit, setLit] = useState<string | null>(null);

  const chosen = plan.areas.filter(a => picked.has(a.id));
  const used = chosen.reduce((s, a) => s + a.reps, 0);
  const outlets = chosen.reduce((s, a) => s + a.outlets, 0), served = chosen.reduce((s, a) => s + a.people, 0);
  const over = used > plan.budgetReps + 0.05;
  const townsIn = cities.filter(c => c.areas.some(a => picked.has(a.id))).length;
  const sum = (list: CoverageAreaView[], f: (a: CoverageAreaView) => number) => list.reduce((s, a) => s + f(a), 0);
  const setAreas = (ids: string[], on: boolean) => { const next = new Set(picked); for (const id of ids) { if (on) next.add(id); else next.delete(id); } onPick(next); };
  const returnWord = plan.basis === "value" ? "sales value" : plan.basis === "density" ? "selling time" : "people served";

  return (
    <div className="space-y-4" data-testid="coverage-plan">
      <p className="text-[15px] leading-relaxed text-foreground" data-testid="coverage-headline">
        <strong>{plan.budgetReps} rep{plan.budgetReps === 1 ? "" : "s"}</strong> cannot visit all {fmt(plan.all.outlets)} outlets: the average day would be {plan.hoursPerDayIfAll} hours.
        {" "}This is where {plan.budgetReps === 1 ? "one rep earns" : `${plan.budgetReps} reps earn`} the most:
        {" "}<strong>{fmt(outlets)} outlets</strong> in {townsIn} town{townsIn === 1 ? "" : "s"}
        {plan.all.people > 0 && <>, serving <strong>{people(served)}</strong> of {people(plan.all.people)} people ({pct(served, plan.all.people)}% of the people with {pct(outlets, plan.all.outlets)}% of the outlets)</>}.
      </p>

      {plan.team.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="coverage-team">
          <span className="text-muted-foreground">{plan.fixedEnds ? "Where the reps work:" : "Where the reps are based:"}</span>
          {plan.team.map(t => (
            <span key={t.city} className="rounded-md border bg-card px-2 py-0.5 shadow-xs"><strong className="tabular-nums">{t.reps}</strong> in {t.city}</span>
          ))}
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        {[
          { icon: Store, label: "Outlets covered", value: fmt(outlets), sub: `${pct(outlets, plan.all.outlets)}% of ${fmt(plan.all.outlets)}` },
          { icon: UsersRound, label: plan.all.people > 0 ? "People served" : "Visits a month", value: plan.all.people > 0 ? people(served) : fmt(sum(chosen, a => a.visits)), sub: plan.all.people > 0 ? `${pct(served, plan.all.people)}% of ${people(plan.all.people)}` : `${pct(sum(chosen, a => a.visits), plan.all.visits)}% of all` },
          { icon: MapPin, label: "Towns and areas", value: `${townsIn} · ${chosen.length}`, sub: `of ${cities.length} towns, ${plan.areas.length} areas` },
          { icon: Users, label: "Team used", value: `${used.toFixed(1)} of ${plan.budgetReps}`, sub: over ? "over the budget: days will run long" : `everything would take ${plan.all.reps.toFixed(1)}` },
        ].map(t => (
          <div key={t.label} className="rounded-xl border bg-card p-3 shadow-xs">
            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.05em] text-muted-foreground"><t.icon className="h-3.5 w-3.5" /> {t.label}</div>
            <div className={`mt-1 text-xl font-semibold tabular-nums tracking-tight ${t.label === "Team used" && over ? "text-warning" : "text-foreground"}`}>{t.value}</div>
            <div className="text-xs text-muted-foreground">{t.sub}</div>
          </div>
        ))}
      </div>
      <div className="h-2 overflow-hidden rounded-full bg-muted" role="progressbar" aria-valuemin={0} aria-valuemax={plan.budgetReps} aria-valuenow={Math.round(used * 10) / 10} aria-label="Share of the team the ticked areas use" data-testid="coverage-budget-bar">
        <div className={`h-full rounded-full transition-all ${over ? "bg-warning" : "bg-primary"}`} style={{ width: `${Math.min(100, (used / plan.budgetReps) * 100)}%` }} />
      </div>

      <div className="grid gap-4 lg:grid-cols-5">
        <div className="lg:col-span-2">
          <CoverageMap areas={plan.areas} ticked={picked} lit={lit} />
          <p className="mt-2 text-xs leading-relaxed text-muted-foreground">
            Areas are ranked by {returnWord} for each rep-day: where outlets are close together a rep sells instead of driving,
            {plan.basis === "population" ? " and where more people live around each outlet a call is worth more." : plan.basis === "value" ? " and where outlets sell more a call is worth more." : " so a day there holds more calls."}
            {" "}The score is against your whole universe: 100 is its average.
            {plan.notes.length > 0 && ` ${plan.notes.join(" ")}`}
          </p>
          <p className="mt-1 text-[11px] text-muted-foreground">
            {plan.populationSource === "grid" ? "Population: WorldPop 2020, 1 km grid. Place names: GeoNames. Both CC BY 4.0. Modelled estimates: good for towns and districts, not for single streets."
              : plan.populationSource === "towns" ? "Population and place names: GeoNames, CC BY 4.0." : "Place names: GeoNames, CC BY 4.0."}
          </p>
        </div>

        <div className="lg:col-span-3">
          <div className="max-h-[420px] overflow-auto rounded-xl border bg-card">
            <table className="w-full table-fixed text-sm" data-testid="coverage-table">
              <colgroup><col /><col className="w-[4.5rem]" /><col className="w-14" /><col className="hidden w-16 sm:table-column" /><col className="w-16" /><col className="w-[5.5rem] sm:w-28" /></colgroup>
              <thead className="sticky top-0 z-10 bg-muted/90 text-[11px] uppercase tracking-[0.05em] text-muted-foreground backdrop-blur">
                <tr>
                  <th className="px-3 py-2.5 text-left font-semibold">Town and area</th>
                  <th className="px-2 py-2.5 text-right font-semibold">Outlets</th>
                  <th className="px-2 py-2.5 text-right font-semibold">Reps</th>
                  <th className="hidden px-2 py-2.5 text-right font-semibold sm:table-cell">Selling</th>
                  <th className="px-2 py-2.5 text-right font-semibold">{plan.basis === "value" ? "Value" : "People"}</th>
                  <th className="px-3 py-2.5 text-right font-semibold">Score</th>
                </tr>
              </thead>
              <tbody>
                {cities.map(c => {
                  const inPlan = c.areas.filter(a => picked.has(a.id));
                  const all = inPlan.length === c.areas.length, none = inPlan.length === 0;
                  const cost = sum(c.areas, a => a.reps), isOpen = open.has(c.name);
                  const cityScore = cost > 0 ? Math.round(sum(c.areas, a => a.score * a.reps) / cost) : 0;
                  return [
                    <tr key={c.name} className={`border-t bg-muted/30 ${none ? "text-muted-foreground" : ""}`} data-testid={`coverage-city-${c.name}`}>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-2">
                          <Tick state={all ? "on" : none ? "off" : "part"} label={`Cover ${c.name}`} disabled={!canEdit} onChange={on => setAreas(c.areas.map(a => a.id), on)} />
                          <button type="button" className="flex min-w-0 items-center gap-1 text-left font-semibold hover:text-foreground" aria-expanded={isOpen}
                            onClick={() => setOpen(prev => { const next = new Set(prev); if (next.has(c.name)) next.delete(c.name); else next.add(c.name); return next; })}>
                            {c.areas.length > 1 ? (isOpen ? <ChevronDown className="h-3.5 w-3.5 shrink-0" /> : <ChevronRight className="h-3.5 w-3.5 shrink-0" />) : <span className="w-3.5" />}
                            <span className="truncate">{c.name}</span>
                          </button>
                          <span className="truncate text-xs font-normal text-muted-foreground">
                            {c.areas.length === 1 ? (all ? "covered" : "left out") : all ? `all ${c.areas.length} areas` : none ? `${c.areas.length} areas, left out` : `${inPlan.length} of ${c.areas.length} areas`}
                          </span>
                        </div>
                        {none && c.note && <p className="mt-0.5 pl-6 text-xs font-normal text-muted-foreground">{c.note}</p>}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {none || all ? fmt(sum(c.areas, a => a.outlets)) : <>{fmt(sum(inPlan, a => a.outlets))}<span className="block text-[11px] font-normal text-muted-foreground">of {fmt(sum(c.areas, a => a.outlets))}</span></>}
                      </td>
                      <td className="px-2 py-2 text-right tabular-nums">
                        {none || all ? cost.toFixed(1) : <>{sum(inPlan, a => a.reps).toFixed(1)}<span className="block text-[11px] font-normal text-muted-foreground">of {cost.toFixed(1)}</span></>}
                      </td>
                      <td className="hidden px-2 py-2 text-right tabular-nums sm:table-cell" />
                      <td className="px-2 py-2 text-right tabular-nums">{plan.basis === "value" ? fmt(sum(c.areas, a => a.value ?? 0)) : people(sum(c.areas, a => a.people))}</td>
                      <td className="px-3 py-2 text-right"><Score value={cityScore} /></td>
                    </tr>,
                    ...(isOpen && c.areas.length > 1 ? c.areas.map(a => (
                      <tr key={a.id} className={`border-t hover:bg-muted/40 ${picked.has(a.id) ? "" : "text-muted-foreground"}`}
                        onMouseEnter={() => setLit(a.id)} onMouseLeave={() => setLit(l => (l === a.id ? null : l))} data-testid={`coverage-area-${a.id}`}>
                        <td className="py-1.5 pl-9 pr-3">
                          <div className="flex items-center gap-2">
                            <Tick state={picked.has(a.id) ? "on" : "off"} label={`Cover ${a.name}`} disabled={!canEdit} onChange={on => setAreas([a.id], on)} />
                            <span className="truncate" title={a.name}>{a.name}</span>
                            {a.awayKm > 0 && <span className="shrink-0 text-xs text-muted-foreground">{Math.round(a.awayKm)} km {a.workedFrom && a.workedFrom !== a.city ? `from ${a.workedFrom}` : "out"}</span>}
                          </div>
                        </td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{fmt(a.outlets)}</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{a.reps.toFixed(2)}</td>
                        <td className="hidden px-2 py-1.5 text-right tabular-nums sm:table-cell">{Math.round(a.sellingShare * 100)}%</td>
                        <td className="px-2 py-1.5 text-right tabular-nums">{plan.basis === "value" ? fmt(a.value ?? 0) : people(a.people)}</td>
                        <td className="px-3 py-1.5 text-right"><Score value={a.score} /></td>
                      </tr>
                    )) : []),
                  ];
                })}
              </tbody>
            </table>
          </div>
          <p className="mt-2 text-xs text-muted-foreground">
            Tick or untick a town or an area to change what the team covers. Selling is the share of a rep's working time spent in outlets there, the rest is driving.
          </p>
        </div>
      </div>
    </div>
  );
}
