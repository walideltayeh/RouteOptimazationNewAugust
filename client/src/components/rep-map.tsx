import { useState, useMemo, useRef, useEffect } from "react";
import mapboxgl from 'mapbox-gl';
import { enableRtlText } from '@/lib/mapbox-rtl';
import 'mapbox-gl/dist/mapbox-gl.css';
import { useQuery } from "@tanstack/react-query";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
} from "@/components/ui/command";
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover";
import { Check, ChevronsUpDown, Zap, Save, Download, GripVertical, Edit2, Trash2, RefreshCw, MapPin, Upload, BarChart3, Search, Maximize2, Minimize2, ChevronUp, ChevronDown, Play } from "lucide-react";
import { useRoutePlayback, RoutePlaybackPanel } from "@/components/route-playback";
import { cn } from "@/lib/utils";
import { useToast } from "@/hooks/use-toast";
import { useTheme } from "@/lib/theme";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { apiRequest } from "@/lib/queryClient";
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter } from "@/components/ui/dialog";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Badge } from "@/components/ui/badge";
import RouteOrderEditor from "@/components/route-order-editor";
import type { Rep, Outlet, Schedule, RoleHierarchy, RoleSchedule } from "@shared/schema";
import type { RepEnds } from "@shared/route-ends";

const MAPBOX_TOKEN = import.meta.env.VITE_MAPBOX_TOKEN || import.meta.env.VITE_MAPBOX_PUBLIC_KEY;
if (MAPBOX_TOKEN && MAPBOX_TOKEN !== 'demo_token' && !MAPBOX_TOKEN.includes('your_') && MAPBOX_TOKEN.length > 10) {
  mapboxgl.accessToken = MAPBOX_TOKEN;
}

// Colours for the days of the week.
//
// These must be told apart at a glance on a dense map. The previous palette
// could not be: Monday and Saturday were both red (RGB distance 47) and
// Tuesday, Wednesday and Friday were three shades of the same cyan (27-43
// apart). A six-day plan therefore rendered in three visible colours, which
// made three tight, well-separated days look like one day scattered across the
// whole city - the grouping was fine, the map was lying about it.
//
// Maximally distinct hues, all readable on a light basemap.
const DAY_COLORS = [
  '#E6194B', // Monday - crimson
  '#3CB44B', // Tuesday - green
  '#4363D8', // Wednesday - blue
  '#F58231', // Thursday - orange
  '#911EB4', // Friday - purple
  '#00B8B8', // Saturday - teal
  '#9A6324'  // Sunday - brown
];

const daysOfWeek = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];

const ZONE_COLORS = [
  '#FF6B6B', '#4ECDC4', '#45B7D1', '#96CEB4', '#FFEAA7',
  '#DDA0DD', '#98D8C8', '#F7DC6F', '#BB8FCE', '#85C1E9',
  '#E74C3C', '#2ECC71', '#3498DB', '#9B59B6', '#F39C12'
];

// Visit Frequency colors. Cool→warm ramp matches frequency intensity:
// VF1 monthly (low) → slate, VF2 biweekly → blue, VF3 3-of-4 → amber,
// VF4 weekly (high) → brand dark red.
const VF_COLORS: Record<number, string> = {
  1: '#94A3B8',
  2: '#3B82F6',
  3: '#F59E0B',
  4: '#8B0000',
};
const VF_LABELS: Record<number, string> = {
  1: 'VF1 · Monthly',
  2: 'VF2 · Biweekly',
  3: 'VF3 · 3 of 4 weeks',
  4: 'VF4 · Weekly',
};
const vfColor = (vf: number | null | undefined) => VF_COLORS[vf ?? 1] || VF_COLORS[1];

// Module-level on purpose. This used to be a const inside the component,
// declared *below* the memos that call it; a memo runs during render, so the
// first time one had an outlet to measure (the moment Reassign was clicked)
// it hit the const before its initialisation and the whole page went white.
function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const dLat = (lat2 - lat1) * Math.PI / 180;
  const dLng = (lng2 - lng1) * Math.PI / 180;
  const a = Math.sin(dLat / 2) ** 2 +
    Math.cos(lat1 * Math.PI / 180) * Math.cos(lat2 * Math.PI / 180) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

// Mapbox cannot swap a base style under layers already drawn, so a theme
// switch remounts the map on the matching base map.
export function RepMap() {
  const theme = useTheme();
  return <RepMapView key={theme} />;
}

function RepMapView() {
  const mapContainer = useRef<HTMLDivElement>(null);
  const map = useRef<mapboxgl.Map | null>(null);
  const [selectedReps, setSelectedReps] = useState<string[]>([]);
  const [open, setOpen] = useState(false);
  const [viewMode, setViewMode] = useState<'schedule' | 'universe'>('schedule'); // Schedule view or Universe (all zones) view
  // All seven, not Mon-Fri: a six-day operation had its Saturday routes
  // silently hidden on first load, which looked like missing outlets.
  const [selectedDays, setSelectedDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7]);
  // One week at a time. Drawing all four at once stacks four copies of every
  // route on top of each other - the map reads as tangled spaghetti crossing
  // the city even when each day is a tight, sensible cluster. Week 1 shows a
  // realistic week's work; the week buttons add the rest on demand.
  const [selectedWeeks, setSelectedWeeks] = useState<number[]>([1]);
  const [selectedRoles, setSelectedRoles] = useState<string[]>(['rep']); // Default to Sales Rep, now multi-select
  const [selectedVfs, setSelectedVfs] = useState<number[]>([1, 2, 3, 4]); // VF filter
  const [colorBy, setColorBy] = useState<'day' | 'vf'>('day'); // Marker coloring mode
  const [showAllLinkedRoles, setShowAllLinkedRoles] = useState(false); // Show rep + all linked role routes
  const [isMapLoaded, setIsMapLoaded] = useState(false);
  const [isOptimizing, setIsOptimizing] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [isExporting, setIsExporting] = useState(false);
  const [editingSchedule, setEditingSchedule] = useState<{ schedule: Schedule; rep: Rep } | null>(null);
  const [editingOutlet, setEditingOutlet] = useState<{
    id: string;
    name: string;
    territory: string;
    currentRepId: string | null;
    lat: number;
    lng: number;
  } | null>(null);
  const [newZone, setNewZone] = useState<string>('');
  const [newRoute, setNewRoute] = useState<string>(''); // `${repId}|${week}|${dayOfWeek}` of the chosen day route
  const [newRepId, setNewRepId] = useState<string>('');
  // Rep reassignments queued on the map; nothing executes until the user
  // hits "Apply & Reoptimize", then affected reps' schedules rework in one
  // batch instead of once per edited outlet.
  const [pendingReassignments, setPendingReassignments] = useState<Record<string, { name: string; toRepId: string; toRepName: string; toTerritory?: string }>>({});
  const [needsReoptimization, setNeedsReoptimization] = useState(false);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [fullscreenFiltersOpen, setFullscreenFiltersOpen] = useState(true);
  const [misfitsOpen, setMisfitsOpen] = useState(false);
  const [fullscreenRepOpen, setFullscreenRepOpen] = useState(false);
  const [outletSearchOpen, setOutletSearchOpen] = useState(false);
  const [outletSearchQuery, setOutletSearchQuery] = useState("");
  const mapContainerWrapperRef = useRef<HTMLDivElement>(null);
  const markersRef = useRef<mapboxgl.Marker[]>([]);
  // Track GeoJSON layer IDs for cleanup
  const geoJSONLayersRef = useRef<{ circleLayerId: string; handlers: { click: any; mouseenter: any; mouseleave: any } }[]>([]);
  const createdLayersRef = useRef<Set<string>>(new Set());
  const { toast } = useToast();
  // Route playback: drive one rep's day from stop 1 to the end on the map.
  // Declared after isMapLoaded and toast on purpose: it reads both.
  const playback = useRoutePlayback(map, isMapLoaded, (message) => toast({ title: "Playback", description: message, variant: "destructive" }));
  const queryClient = useQueryClient();

  const { data: mapboxConfig } = useQuery<{ token?: string }>({
    queryKey: ["/api/config/mapbox"],
  });
  const resolvedMapboxToken = mapboxConfig?.token || MAPBOX_TOKEN;

  const { data: reps = [] } = useQuery<Rep[]>({ 
    queryKey: ["/api/reps"] 
  });

  // Auto-select the first rep when reps load so the map isn't blank after
  // upload+optimize. Selecting ALL reps by default painted thousands of
  // markers in 28+ colors at once - unreadable and slow; "Select All"
  // remains one click away for whoever wants the full picture.
  useEffect(() => {
    if (reps.length > 0 && selectedReps.length === 0) {
      setSelectedReps([reps[0].id]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reps.length]);

  const { data: outlets = [] } = useQuery<Outlet[]>({ 
    queryKey: ["/api/outlets"] 
  });

  const { data: schedules = [], isLoading: schedulesLoading, refetch: refetchSchedules } = useQuery<Schedule[]>({ 
    queryKey: ["/api/schedules"] 
  });

  const { data: roleHierarchies = [] } = useQuery<RoleHierarchy[]>({
    queryKey: ["/api/role-hierarchies"]
  });

  const { data: roleSchedules = [] } = useQuery<RoleSchedule[]>({
    queryKey: ["/api/role-schedules"]
  });
  
  // Force refetch schedules when component mounts
  useEffect(() => {
    refetchSchedules();
  }, []);

  // Get unique roles from hierarchies and role schedules for the filter dropdown
  const availableRoles = useMemo(() => {
    const roleMap = new Map<string, { role: string; roleName: string; colorHex: string }>();
    roleMap.set('rep', { role: 'rep', roleName: 'Sales Rep', colorHex: '#3B82F6' });
    
    // Check role hierarchies - include both template (global) and rep-specific hierarchies
    roleHierarchies.forEach(h => {
      // Exclude 'rep' base role and '_config' entries, include all active roles
      if (h.role !== 'rep' && h.role !== '_config' && h.isActive) {
        // If already exists, prefer rep-specific over template
        if (!roleMap.has(h.role) || h.repId !== 'template') {
          roleMap.set(h.role, { role: h.role, roleName: h.roleName, colorHex: h.colorHex });
        }
      }
    });
    
    // Also check role schedules for roles that might not be in hierarchies
    roleSchedules.forEach(rs => {
      if (rs.role !== 'rep' && !roleMap.has(rs.role)) {
        // Get color from template hierarchies if available
        const template = roleHierarchies.find(h => h.repId === 'template' && h.role === rs.role);
        roleMap.set(rs.role, { 
          role: rs.role, 
          roleName: rs.roleName || rs.role, 
          colorHex: template?.colorHex || '#3B82F6' 
        });
      }
    });
    
    return Array.from(roleMap.values());
  }, [roleHierarchies, roleSchedules]);


  // The weeks a cycle spans are a property of the plan, not a constant. Four was
  // hardcoded here; a 26-working-day cycle on a 6-day week runs into a fifth
  // week, and a shorter cycle into fewer, so both the chips and the filtering
  // read the range off the schedules themselves.
  const availableWeeks = useMemo(() => {
    let max = 0;
    for (const s of schedules) max = Math.max(max, s.week);
    for (const rs of roleSchedules) max = Math.max(max, rs.week);
    return Array.from({ length: Math.max(1, max || 4) }, (_, i) => i + 1);
  }, [schedules, roleSchedules]);

  // Show the whole plan by default, not week 1 alone. On a calendar-month
  // plan that starts mid-week, week 1 can be a single day - October 2026 on
  // a Saturday-to-Thursday week opens on Thursday the 1st - and the map came
  // up showing one route of one rep, which read as if the plan were empty.
  const weeksDefaulted = useRef(false);
  useEffect(() => {
    if (weeksDefaulted.current || schedules.length === 0) return;
    weeksDefaulted.current = true;
    setSelectedWeeks(availableWeeks);
  }, [schedules.length, availableWeeks]);

  // Older plans stored only weeks 1-2 and let weeks 3-4 mirror them. Newer ones
  // store every week, and mirroring them would show the wrong outlets.
  const mirrorsFortnight = useMemo(
    () => !schedules.some(s => s.week > 2) && !roleSchedules.some(rs => rs.week > 2),
    [schedules, roleSchedules],
  );

  // Filter schedules for selected reps, days, weeks, and roles (now multi-select)
  const filteredSchedules = useMemo(() => {
    const allSchedules: (Schedule & { _role?: string })[] = [];
    
    // If Sales Rep is selected, include regular schedules
    if (selectedRoles.includes('rep')) {
      const repSchedulesFiltered = schedules.filter(schedule => {
        if (!selectedReps.includes(schedule.repId)) return false;
        if (!selectedDays.includes(schedule.dayOfWeek)) return false;
        
        const matchingWeeks = selectedWeeks.some(selectedWeek =>
          schedule.week === selectedWeek
          || (mirrorsFortnight && selectedWeek > 2 && schedule.week === selectedWeek - 2));
        return matchingWeeks;
      });
      allSchedules.push(...repSchedulesFiltered.map(s => ({ ...s, _role: 'rep' })));
    }
    
    // Include other selected roles from role schedules
    const otherRoles = selectedRoles.filter(r => r !== 'rep');
    if (otherRoles.length > 0) {
      
      const filteredRoleSchedules = roleSchedules.filter(rs => {
        if (!otherRoles.includes(rs.role)) return false;
        if (!selectedReps.includes(rs.repId)) return false;
        if (!selectedDays.includes(rs.dayOfWeek)) return false;
        
        const matchingWeeks = selectedWeeks.some(selectedWeek =>
          rs.week === selectedWeek
          || (mirrorsFortnight && selectedWeek > 2 && rs.week === selectedWeek - 2));
        return matchingWeeks;
      });
      
      allSchedules.push(...filteredRoleSchedules.map(rs => ({
        id: rs.id,
        repId: rs.repId,
        week: rs.week,
        dayOfWeek: rs.dayOfWeek,
        outletIds: rs.outletIds,
        routeOrder: rs.routeOrder,
        totalDistance: rs.totalDistance,
        estimatedDuration: rs.estimatedDuration,
        createdAt: rs.createdAt,
        _role: rs.role
      } as Schedule & { _role?: string })));
    }
    
    return allSchedules;
  }, [schedules, roleSchedules, selectedReps, selectedDays, selectedWeeks, selectedRoles, mirrorsFortnight]);

  // Filter all linked role schedules for "Show All Linked Roles" mode (when only 'rep' selected)
  const linkedRoleSchedules = useMemo(() => {
    // Only show linked roles when exclusively 'rep' is selected and checkbox is checked
    if (!showAllLinkedRoles || selectedRoles.length !== 1 || !selectedRoles.includes('rep')) {
      return [];
    }
    
    return roleSchedules.filter(rs => {
      if (rs.role === 'rep') return false;
      if (!selectedReps.includes(rs.repId)) return false;
      if (!selectedDays.includes(rs.dayOfWeek)) return false;
      
      const matchingWeeks = selectedWeeks.some(selectedWeek =>
        rs.week === selectedWeek
        || (mirrorsFortnight && selectedWeek > 2 && rs.week === selectedWeek - 2));
      return matchingWeeks;
    });
  }, [roleSchedules, selectedReps, selectedDays, selectedWeeks, showAllLinkedRoles, selectedRoles, mirrorsFortnight]);

  // Group outlets by rep, day, and week for the selected days
  const repDayOutlets = useMemo(() => {
    const result: Record<string, { 
      rep: Rep; 
      daySchedules: Record<string, { 
        outlets: Outlet[]; 
        color: string; 
        dayOfWeek: number;
        week: number;
        schedule: Schedule;
        roleName?: string;
      }> 
    }> = {};
    
    if (schedulesLoading || !outlets.length) {
      return result;
    }

    const outletMap = new Map(outlets.map(o => [o.id, o]));
    
    // Check if we have any relevant data
    const hasRepRole = selectedRoles.includes('rep');
    const hasOtherRoles = selectedRoles.some(r => r !== 'rep');
    
    if (hasOtherRoles && roleSchedules.length === 0 && !hasRepRole) {
      return result;
    }
    
    if (hasRepRole && schedules.length === 0 && !hasOtherRoles) {
      return result;
    }
    
    filteredSchedules.forEach(schedule => {
      const rep = reps.find(r => r.id === schedule.repId);
      if (!rep) {
        return;
      }

      // Check if outletIds is an array or needs parsing
      const outletIdArray = Array.isArray(schedule.outletIds) 
        ? schedule.outletIds 
        : typeof schedule.outletIds === 'string' 
          ? JSON.parse(schedule.outletIds as string)
          : [];
      
      const scheduleOutlets = outletIdArray
        .map((id: string) => outletMap.get(id))
        .filter((o: Outlet | undefined): o is Outlet => o !== undefined)
        .filter((o: Outlet) => selectedVfs.includes(o.visitFrequency ?? 1));

      // If the VF filter eliminated every outlet on this schedule, skip it.
      if (scheduleOutlets.length === 0) return;

      if (!result[rep.id]) {
        result[rep.id] = {
          rep,
          daySchedules: {}
        };
      }

      // Get role from extended schedule object
      const scheduleRole = (schedule as Schedule & { _role?: string })._role || 'rep';
      const roleInfo = availableRoles.find(r => r.role === scheduleRole);
      
      // Create a unique key for each day-week-role combination
      const scheduleKey = `${schedule.dayOfWeek}-${schedule.week}-${scheduleRole}`;
      
      // Use role-specific color or day color based on role
      const displayColor = scheduleRole === 'rep' 
        ? DAY_COLORS[(schedule.dayOfWeek - 1) % DAY_COLORS.length]
        : (availableRoles.find(r => r.role === scheduleRole)?.colorHex || '#3B82F6');
      
      result[rep.id].daySchedules[scheduleKey] = {
        outlets: scheduleOutlets,
        color: displayColor,
        dayOfWeek: schedule.dayOfWeek,
        week: schedule.week,
        schedule,
        roleName: roleInfo?.roleName
      };
    });

    // If showing all linked roles, also add those schedules (only when exclusively rep is selected)
    if (showAllLinkedRoles && selectedRoles.length === 1 && selectedRoles.includes('rep')) {
      linkedRoleSchedules.forEach(roleSchedule => {
        const rep = reps.find(r => r.id === roleSchedule.repId);
        if (!rep) return;

        const outletIdArray = Array.isArray(roleSchedule.outletIds) 
          ? roleSchedule.outletIds 
          : typeof roleSchedule.outletIds === 'string' 
            ? JSON.parse(roleSchedule.outletIds as string)
            : [];
        
        const scheduleOutlets = outletIdArray
          .map((id: string) => outletMap.get(id))
          .filter((o: Outlet | undefined): o is Outlet => o !== undefined)
          .filter((o: Outlet) => selectedVfs.includes(o.visitFrequency ?? 1));

        if (scheduleOutlets.length === 0) return;

        if (!result[rep.id]) {
          result[rep.id] = {
            rep,
            daySchedules: {}
          };
        }

        // Create unique key including role to distinguish from rep schedule
        const scheduleKey = `${roleSchedule.dayOfWeek}-${roleSchedule.week}-${roleSchedule.role}`;
        
        // Get color from role hierarchy
        const roleColorInfo = availableRoles.find(r => r.role === roleSchedule.role);
        
        result[rep.id].daySchedules[scheduleKey] = {
          outlets: scheduleOutlets,
          color: roleColorInfo?.colorHex || '#9CA3AF',
          dayOfWeek: roleSchedule.dayOfWeek,
          week: roleSchedule.week,
          schedule: {
            id: roleSchedule.id,
            repId: roleSchedule.repId,
            week: roleSchedule.week,
            dayOfWeek: roleSchedule.dayOfWeek,
            outletIds: roleSchedule.outletIds,
            routeOrder: roleSchedule.routeOrder,
            totalDistance: roleSchedule.totalDistance,
            estimatedDuration: roleSchedule.estimatedDuration,
            createdAt: roleSchedule.createdAt
          } as Schedule,
          roleName: roleSchedule.roleName || roleSchedule.role
        };
      });
    }

    return result;
  }, [filteredSchedules, reps, outlets, selectedRoles, availableRoles, roleSchedules, schedules, schedulesLoading, showAllLinkedRoles, linkedRoleSchedules, selectedVfs]);

  const routeStats = useMemo(() => {
    let totalOutlets = 0;
    let totalDistance = 0;
    let totalDuration = 0;
    Object.values(repDayOutlets).forEach(repData => {
      Object.values(repData.daySchedules).forEach(dayData => {
        totalOutlets += dayData.outlets.length;
        // With the drive from the rep's fixed start point and back to the end point, when the plan has them.
        if (dayData.schedule.totalDistance) totalDistance += dayData.schedule.totalDistance + (dayData.schedule.startKm ?? 0) + (dayData.schedule.endKm ?? 0);
        if (dayData.schedule.estimatedDuration) totalDuration += dayData.schedule.estimatedDuration;
      });
    });
    return { totalOutlets, totalDistance, totalDuration };
  }, [repDayOutlets]);

  const filteredSearchOutlets = useMemo(() => {
    if (!outletSearchQuery.trim()) return [];
    const q = outletSearchQuery.toLowerCase();
    return outlets.filter(o => o.name.toLowerCase().includes(q)).slice(0, 20);
  }, [outlets, outletSearchQuery]);

  // Universe view: Group all outlets by zone for selected reps
  // Every route currently on the map, in one flat list, for the Play controls.
  const playableRoutes = useMemo(() => Object.entries(repDayOutlets).flatMap(([repId, repData]) =>
    Object.entries(repData.daySchedules).map(([scheduleKey, dayData]) => ({
      key: `${repId}-${scheduleKey}`,
      scheduleId: dayData.schedule.id,
      repId, scheduleKey, repName: repData.rep.name, color: dayData.color,
      dayLabel: `${daysOfWeek[dayData.dayOfWeek - 1] || `Day ${dayData.dayOfWeek}`} W${dayData.week}`,
      stops: (((dayData.schedule.routeOrder as string[]) || []).length > 0 ? (dayData.schedule.routeOrder as string[]) : dayData.outlets.map(o => o.id))
        .map(id => dayData.outlets.find(o => o.id === id)).filter((o): o is Outlet => !!o)
        .map(o => ({ id: o.id, name: o.name, lat: o.latitude, lng: o.longitude })),
    }))
  ), [repDayOutlets]);
  const playRoute = (key: string) => {
    const r = playableRoutes.find(x => x.key === key);
    if (r) playback.start({ key: r.key, scheduleId: r.scheduleId, repName: r.repName, dayLabel: r.dayLabel, color: r.color, stops: r.stops });
  };

  const universeViewData = useMemo(() => {
    if (viewMode !== 'universe' || selectedReps.length === 0) return null;
    
    // Get all outlets that belong to selected reps (via schedules)
    const repOutletIds = new Set<string>();
    schedules.forEach(schedule => {
      if (selectedReps.includes(schedule.repId)) {
        const ids = Array.isArray(schedule.outletIds) 
          ? schedule.outletIds 
          : typeof schedule.outletIds === 'string' 
            ? JSON.parse(schedule.outletIds as string)
            : [];
        ids.forEach((id: string) => repOutletIds.add(id));
      }
    });
    
    // Get outlet objects and group by territory (filtered by VF)
    const repOutlets = outlets
      .filter(o => repOutletIds.has(o.id))
      .filter(o => selectedVfs.includes(o.visitFrequency ?? 1));
    const zoneGroups: Record<string, { outlets: Outlet[]; color: string }> = {};
    const zoneList: string[] = [];
    
    repOutlets.forEach(outlet => {
      const zone = outlet.territory || 'Unassigned';
      if (!zoneGroups[zone]) {
        zoneList.push(zone);
        zoneGroups[zone] = {
          outlets: [],
          color: ZONE_COLORS[zoneList.length % ZONE_COLORS.length]
        };
      }
      zoneGroups[zone].outlets.push(outlet);
    });
    
    return { zoneGroups, zoneList, totalOutlets: repOutlets.length };
  }, [viewMode, selectedReps, schedules, outlets, selectedVfs]);

  // Get all unique zones from outlets
  const allZones = useMemo(() => {
    const zones = new Set<string>();
    outlets.forEach(o => {
      if (o.territory) zones.add(o.territory);
    });
    return Array.from(zones).sort();
  }, [outlets]);

  // Calculate zone centers for recommendations
  const zoneCenters = useMemo(() => {
    const centers: Record<string, { lat: number; lng: number; outlets: number }> = {};
    outlets.forEach(o => {
      if (!o.territory) return;
      if (!centers[o.territory]) {
        centers[o.territory] = { lat: 0, lng: 0, outlets: 0 };
      }
      centers[o.territory].lat += o.latitude;
      centers[o.territory].lng += o.longitude;
      centers[o.territory].outlets += 1;
    });
    Object.keys(centers).forEach(zone => {
      const c = centers[zone];
      c.lat = c.lat / c.outlets;
      c.lng = c.lng / c.outlets;
    });
    return centers;
  }, [outlets]);

  // Get rep territories (zones assigned to each rep via schedules)
  const repTerritories = useMemo(() => {
    const outletMap = new Map(outlets.map(o => [o.id, o]));
    const repZones: Record<string, Set<string>> = {};
    schedules.forEach(schedule => {
      if (!repZones[schedule.repId]) {
        repZones[schedule.repId] = new Set();
      }
      const outletIds = Array.isArray(schedule.outletIds) 
        ? schedule.outletIds 
        : typeof schedule.outletIds === 'string' 
          ? JSON.parse(schedule.outletIds as string)
          : [];
      outletIds.forEach((id: string) => {
        const outlet = outletMap.get(id);
        if (outlet?.territory) {
          repZones[schedule.repId].add(outlet.territory);
        }
      });
    });
    return repZones;
  }, [schedules, outlets]);

  // Recommendation algorithm: find closest zones and reps
  // Zones ranked by how close they actually are to this outlet.
  //
  // This used to score a zone by the straight-line gap to its CENTROID, in raw
  // degrees of latitude and longitude. Both halves were wrong. Degrees are not
  // distance - at Damascus's latitude a degree of longitude is 93km against
  // 111km for a degree of latitude, so east-west gaps were over-weighted by a
  // fifth - and a centroid is not where the route runs: a long thin zone along
  // a main road has its centre nowhere near either end, so the zone whose
  // outlets are literally next door could rank behind one whose middle happens
  // to sit closer.
  //
  // Rank on the distance to the NEAREST OUTLET in the zone, in kilometres.
  // That is the question being asked: which route already passes by here.
  const rankedZones = useMemo(() => {
    if (!editingOutlet) return [];
    const byZone = new Map<string, Outlet[]>();
    for (const o of outlets) {
      if (!o.territory || o.territory === 'Excluded' || o.territory === editingOutlet.territory) continue;
      if (!byZone.has(o.territory)) byZone.set(o.territory, []);
      byZone.get(o.territory)!.push(o);
    }
    const repNameById = new Map(reps.map(r => [r.id, r.name]));
    return Array.from(byZone.entries())
      .map(([zone, zoneOutlets]) => {
        let nearestKm = Infinity;
        for (const o of zoneOutlets) {
          const d = haversineKm(editingOutlet.lat, editingOutlet.lng, o.latitude, o.longitude);
          if (d < nearestKm) nearestKm = d;
        }
        // Whoever owns most of the zone owns the zone, for labelling purposes.
        const owners = new Map<string, number>();
        for (const o of zoneOutlets) {
          if (o.repId) owners.set(o.repId, (owners.get(o.repId) ?? 0) + 1);
        }
        let ownerId = '';
        let best = 0;
        for (const [rid, n] of Array.from(owners.entries())) if (n > best) { best = n; ownerId = rid; }
        return {
          zone,
          nearestKm,
          outlets: zoneOutlets.length,
          ownerId,
          ownerName: repNameById.get(ownerId) ?? '',
        };
      })
      .sort((a, b) => a.nearestKm - b.nearestKm);
  }, [editingOutlet, outlets, reps]);

  // Reassignment mutation
  const reassignMutation = useMutation({
    mutationFn: async (data: { outletId: string; newTerritory: string; newRepId?: string }) => {
      await apiRequest("POST", "/api/outlets/bulk-reassign", { 
        updates: [{
          id: data.outletId,
          territory: data.newTerritory,
          repId: data.newRepId || null
        }]
      });
    },
    onSuccess: (_r, data) => {
      queryClient.invalidateQueries({ queryKey: ['/api/outlets'] });
      queryClient.invalidateQueries({ queryKey: ['/api/schedules'] });
      queryClient.invalidateQueries({ queryKey: ['/api/reps'] });
      queryClient.invalidateQueries({ queryKey: ['/api/reps/misfit-outlets'] });
      const toRep = data.newRepId ? reps.find(r => r.id === data.newRepId)?.name : undefined;
      toast({ title: "Outlet moved", description: `Now in ${data.newTerritory}${toRep ? ` with ${toRep}` : ''}; the routes involved were rebuilt.` });
      setEditingOutlet(null);
      setNewZone('');
      setNewRepId('');
      setNeedsReoptimization(true);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to reassign outlet", variant: "destructive" });
    }
  });

  // Delete outlet mutation
  const deleteMutation = useMutation({
    mutationFn: async (outletId: string) => {
      await apiRequest("DELETE", `/api/outlets/${outletId}`);
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/outlets'] });
      queryClient.invalidateQueries({ queryKey: ['/api/schedules'] });
      toast({ title: "Success", description: "Outlet deleted successfully" });
      setEditingOutlet(null);
      setShowDeleteConfirm(false);
      setNeedsReoptimization(true);
    },
    onError: () => {
      toast({ title: "Error", description: "Failed to delete outlet", variant: "destructive" });
    }
  });

  const handleDeleteOutlet = () => {
    if (!editingOutlet) return;
    deleteMutation.mutate(editingOutlet.id);
  };

  // The rep who owns the chosen zone. Moving an outlet into a zone means
  // moving it to that rep's routes; a zone label on its own changes nothing
  // the map draws. This used to send the zone alone with no rep, the server
  // (rightly) kept the old owner, and the outlet stayed put in the old
  // rep's colour and route days while the toast said it had moved.
  const zoneOwnerId = (zone: string) => rankedZones.find(z => z.zone === zone)?.ownerId || '';

  const handleReassignOutlet = () => {
    if (!editingOutlet || !newZone) return;
    const explicitRep = newRepId === 'keep-current' || newRepId === '' ? '' : newRepId;
    const owner = zoneOwnerId(newZone);
    const resolvedRepId = explicitRep || (owner && owner !== editingOutlet.currentRepId ? owner : undefined);
    reassignMutation.mutate({
      outletId: editingOutlet.id,
      newTerritory: newZone,
      newRepId: resolvedRepId
    });
  };

  // --- Rep reassignment queue + misfit detection ---

  // Territory centers per rep (mean of owned outlets)
  const repCentroids = useMemo(() => {
    const acc = new Map<string, { lat: number; lng: number; n: number }>();
    for (const o of outlets) {
      if (!o.repId || o.territory === 'Excluded') continue;
      const c = acc.get(o.repId) || { lat: 0, lng: 0, n: 0 };
      c.lat += o.latitude; c.lng += o.longitude; c.n++;
      acc.set(o.repId, c);
    }
    const out = new Map<string, { lat: number; lng: number }>();
    acc.forEach((c, id) => out.set(id, { lat: c.lat / c.n, lng: c.lng / c.n }));
    return out;
  }, [outlets]);

  // Reps ranked by distance from the outlet being edited - answers "which
  // rep's territory is this outlet actually closest to?" with numbers.
  // Reps ranked by their NEAREST outlet, for the same reason as the zones: a
  // rep whose territory sprawls can have a distant centroid and a shop across
  // the street, and it is the shop across the street that makes the move cheap.
  const rankedRepOptions = useMemo(() => {
    if (!editingOutlet) return [];
    const nearest = new Map<string, number>();
    for (const o of outlets) {
      if (!o.repId || o.id === editingOutlet.id) continue;
      const d = haversineKm(editingOutlet.lat, editingOutlet.lng, o.latitude, o.longitude);
      const cur = nearest.get(o.repId);
      if (cur === undefined || d < cur) nearest.set(o.repId, d);
    }
    return reps
      .map(rep => ({ rep, distKm: nearest.get(rep.id) ?? Infinity }))
      .filter(r => r.distKm !== Infinity)
      .sort((a, b) => a.distKm - b.distKm);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingOutlet, reps, outlets]);

  // Day routes the outlet could move to, nearest first. A "route" is a rep's
  // day-group: the cell and the cells that repeat it (W1+W3 for a fortnightly
  // pattern), found by shared outlets. The outlet's own route is left out.
  const rankedRoutes = useMemo(() => {
    if (!editingOutlet) return [] as { key: string; repId: string; repName: string; dayOfWeek: number; dayName: string; weeks: number[]; stops: number; nearestKm: number }[];
    const byId = new Map(outlets.map(o => [o.id, o]));
    const repById = new Map(reps.map(r => [r.id, r]));
    type G = { key: string; repId: string; dayOfWeek: number; weeks: number[]; ids: Set<string>; stops: number };
    const groups: G[] = [];
    const overlap = (a: Set<string>, b: string[]) => {
      let shared = 0; for (const id of b) if (a.has(id)) shared++;
      return shared / Math.max(1, Math.min(a.size, b.length));
    };
    for (const c of [...schedules].sort((a, b) => a.week - b.week)) {
      const ids = (c.outletIds as string[]) || [];
      if (ids.length === 0) continue;
      let g = groups.find(g => g.repId === c.repId && g.dayOfWeek === c.dayOfWeek && overlap(g.ids, ids) >= 0.4);
      if (!g) { g = { key: `${c.repId}|${c.week}|${c.dayOfWeek}`, repId: c.repId, dayOfWeek: c.dayOfWeek, weeks: [], ids: new Set(), stops: ids.length }; groups.push(g); }
      g.weeks.push(c.week); ids.forEach(id => g.ids.add(id));
    }
    return groups
      .filter(g => !g.ids.has(editingOutlet.id))
      .map(g => {
        let nearestKm = Infinity;
        g.ids.forEach(id => {
          const o = byId.get(id);
          if (!o) return;
          const d = haversineKm(editingOutlet.lat, editingOutlet.lng, o.latitude, o.longitude);
          if (d < nearestKm) nearestKm = d;
        });
        return { key: g.key, repId: g.repId, repName: repById.get(g.repId)?.name ?? 'Rep', dayOfWeek: g.dayOfWeek, dayName: daysOfWeek[g.dayOfWeek - 1] ?? `Day ${g.dayOfWeek}`, weeks: g.weeks, stops: g.stops, nearestKm };
      })
      .sort((a, b) => a.nearestKm - b.nearestKm);
  }, [editingOutlet, schedules, outlets, reps]);

  // Where the outlet is right now, as "Rep 1 · Saturday W1+W3".
  const currentRouteLabel = useMemo(() => {
    if (!editingOutlet) return '';
    const cells = schedules.filter(c => ((c.outletIds as string[]) || []).includes(editingOutlet.id)).sort((a, b) => a.week - b.week);
    if (cells.length === 0) return 'Not on any route';
    const rep = reps.find(r => r.id === cells[0].repId)?.name ?? 'Rep';
    const byDay = new Map<number, number[]>();
    cells.forEach(c => byDay.set(c.dayOfWeek, [...(byDay.get(c.dayOfWeek) ?? []), c.week]));
    return `${rep} · ` + Array.from(byDay.entries()).map(([d, ws]) => `${daysOfWeek[d - 1]} W${ws.join('+')}`).join(', ');
  }, [editingOutlet, schedules, reps]);

  const fmtKm = (km: number) => !Number.isFinite(km) ? '' : km < 1 ? `${Math.round(km * 1000)} m` : `${km.toFixed(1)} km`;

  // Put the outlet on the chosen route now. The server takes it out of its
  // current cells, adds it to the route and its repeats, re-sequences those
  // days, and pins it there so per-rep rebuilds keep it.
  const moveToRouteMutation = useMutation({
    mutationFn: async ({ outletId, key }: { outletId: string; key: string }) => {
      const [repId, week, dayOfWeek] = key.split('|');
      const res = await apiRequest("POST", `/api/outlets/${outletId}/move-to-route`, { repId, week: Number(week), dayOfWeek: Number(dayOfWeek) });
      return res.json() as Promise<{ message: string }>;
    },
    onSuccess: (r) => {
      queryClient.invalidateQueries({ queryKey: ['/api/outlets'] });
      queryClient.invalidateQueries({ queryKey: ['/api/schedules'] });
      queryClient.invalidateQueries({ queryKey: ['/api/reps'] });
      queryClient.invalidateQueries({ queryKey: ['/api/reps/misfit-outlets'] });
      toast({ title: "Outlet moved", description: r.message });
      setEditingOutlet(null); setNewRoute(''); setNewZone(''); setNewRepId('');
    },
    onError: (e: Error) => toast({ title: "Move failed", description: e.message, variant: "destructive" }),
  });

  // Open the dialog on the answer, not on a blank: the nearest route and the
  // nearest zone are what the user almost always wants.
  useEffect(() => {
    if (!editingOutlet) return;
    if (rankedZones.length > 0) setNewZone(rankedZones[0].zone);
    setNewRoute(rankedRoutes[0]?.key ?? '');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editingOutlet?.id]);

  // What a rebuild will actually run with. Shown next to the Reoptimize button
  // so the settings in force are visible before it is pressed, rather than
  // being a property of a form on another page.
  interface PlanSettings {
    configured: boolean;
    minVisitsPerDay?: number; maxVisitsPerDay?: number;
    cycleDays?: number; workingDayNames?: string[]; daysOffNames?: string[];
    distanceMode?: string; planStart?: string | null; planEnd?: string | null;
  }
  const { data: planSettings } = useQuery<PlanSettings>({ queryKey: ["/api/plan-settings"] });
  const planSummary = planSettings?.configured
    ? `${planSettings.minVisitsPerDay}-${planSettings.maxVisitsPerDay} visits/day · ${planSettings.cycleDays}-day cycle · ${planSettings.workingDayNames?.[0]}-${planSettings.workingDayNames?.[planSettings.workingDayNames.length - 1]}${planSettings.planStart ? ` · ${planSettings.planStart} to ${planSettings.planEnd}` : ''}`
    : null;

  interface MisfitOutlet {
    outletId: string; name: string;
    currentRepId: string; currentRepName: string; distCurrentKm: number;
    suggestedRepId: string; suggestedRepName: string; distSuggestedKm: number;
    savingsKm: number;
  }
  const { data: misfitData } = useQuery<{ misfits: MisfitOutlet[]; total: number }>({
    queryKey: ["/api/reps/misfit-outlets"],
    enabled: reps.length > 0,
  });
  const misfits = (misfitData?.misfits || []).filter(m => !pendingReassignments[m.outletId]);

  // A full re-optimization DELETES every rep and creates new ones with new ids,
  // so anything queued beforehand points at a rep that no longer exists.
  // Applying it returned 404 "Target rep not found" - and because the queue was
  // never cleared, every later attempt failed the same way with no way out but
  // Discard. Drop the dead entries as soon as the rep list changes and say so.
  useEffect(() => {
    if (reps.length === 0) return;
    const live = new Set(reps.map(r => r.id));
    const stale = Object.entries(pendingReassignments).filter(([, p]) => !live.has(p.toRepId));
    if (stale.length === 0) return;
    setPendingReassignments(Object.fromEntries(
      Object.entries(pendingReassignments).filter(([, p]) => live.has(p.toRepId)),
    ));
    toast({
      title: "Queued reassignments dropped",
      description: `${stale.length} queued move${stale.length === 1 ? '' : 's'} pointed at reps that the last optimization replaced. Re-queue them on the new plan.`,
      variant: "destructive",
    });
  }, [reps, pendingReassignments, toast]);

  const queueReassignment = (outletId: string, name: string, toRepId: string, toTerritory?: string) => {
    const toRep = reps.find(r => r.id === toRepId);
    if (!toRep) return;
    setPendingReassignments(prev => ({ ...prev, [outletId]: { name, toRepId, toRepName: toRep.name, toTerritory } }));
  };

  const handleQueueFromDialog = () => {
    if (!editingOutlet || !newRepId || newRepId === 'keep-current') return;
    // Carry the zone too. Queueing used to drop it on the floor: pick a new
    // zone AND a new rep and the button became "Queue Reassignment", which
    // queued only the rep and cleared the zone without a word.
    const zone = newZone && newZone !== editingOutlet.territory ? newZone : undefined;
    queueReassignment(editingOutlet.id, editingOutlet.name, newRepId, zone);
    toast({ title: "Queued", description: `${editingOutlet.name} → ${reps.find(r => r.id === newRepId)?.name}${zone ? ` (${zone})` : ''}. Apply & Reoptimize when ready.` });
    setEditingOutlet(null);
    setNewZone('');
    setNewRepId('');
  };

  // Execute the whole queue: one reassignment call per target rep, so the
  // affected reps' schedules rework once each instead of per outlet.
  const applyPendingMutation = useMutation({
    mutationFn: async () => {
      const byRep = new Map<string, string[]>();
      Object.entries(pendingReassignments).forEach(([outletId, p]) => {
        if (!byRep.has(p.toRepId)) byRep.set(p.toRepId, []);
        byRep.get(p.toRepId)!.push(outletId);
      });
      const warnings: string[] = [];
      let moved = 0;

      // Zone moves first, in one call, so an outlet that changed both zone and
      // rep lands in the right zone before the schedules are rebuilt.
      const zoneUpdates = Object.entries(pendingReassignments)
        .filter(([, p]) => p.toTerritory)
        .map(([outletId, p]) => ({ id: outletId, territory: p.toTerritory, repId: p.toRepId }));
      if (zoneUpdates.length > 0) {
        await apiRequest("POST", "/api/outlets/bulk-reassign", { updates: zoneUpdates });
      }

      for (const [toRepId, outletIds] of Array.from(byRep.entries())) {
        const repName = reps.find(r => r.id === toRepId)?.name ?? 'the selected rep';
        let data: { movedOutlets?: number; warnings?: string[] };
        try {
          const res = await apiRequest("POST", "/api/reps/reassign-outlets", { outletIds, toRepId });
          data = await res.json();
        } catch (err) {
          // Name the rep. "Apply failed: 404: {...}" told the user nothing about
          // which of several queued moves broke, or why.
          throw new Error(`Could not move ${outletIds.length} outlet(s) to ${repName}. ${(err as Error).message}`);
        }
        moved += data.movedOutlets ?? 0;
        warnings.push(...(data.warnings || []));
      }
      return { moved, warnings };
    },
    onSuccess: (r) => {
      setPendingReassignments({});
      queryClient.invalidateQueries({ queryKey: ['/api/outlets'] });
      queryClient.invalidateQueries({ queryKey: ['/api/schedules'] });
      queryClient.invalidateQueries({ queryKey: ['/api/reps'] });
      queryClient.invalidateQueries({ queryKey: ['/api/reps/misfit-outlets'] });
      queryClient.invalidateQueries({ queryKey: ['/api/dashboard/metrics'] });
      toast({
        title: "Reoptimized",
        description: `${r.moved} outlet(s) moved and schedules reworked.${r.warnings.length > 0 ? ' ' + r.warnings.join(' ') : ''}`,
        variant: r.warnings.length > 0 ? "destructive" : "default",
      });
    },
    onError: (e: Error) => toast({ title: "Apply failed", description: e.message, variant: "destructive" }),
  });

  const pendingCount = Object.keys(pendingReassignments).length;

  // Initialize map
  useEffect(() => {
    if (!mapContainer.current || !resolvedMapboxToken || map.current) return;
    mapboxgl.accessToken = resolvedMapboxToken;
    enableRtlText();   // Arabic place names joined and right to left

    try {
      const mapInstance = new mapboxgl.Map({
        container: mapContainer.current,
        style: document.documentElement.classList.contains('dark') ? 'mapbox://styles/mapbox/dark-v11' : 'mapbox://styles/mapbox/light-v11',
        // No home city: the render effect fits the map to whatever data is
        // loaded. Until then, the world.
        center: [20, 20],
        zoom: 1.5
      });

      mapInstance.on('load', () => {
        setIsMapLoaded(true);
      });

      map.current = mapInstance;
    } catch (error) {
      console.error('Error initializing map:', error);
    }

    return () => {
      if (map.current) {
        map.current.remove();
        map.current = null;
      }
    };
  }, [resolvedMapboxToken]);

  // Expanding the map is deliberately NOT the browser's Fullscreen API.
  //
  // Under native fullscreen the browser paints only the fullscreen element's
  // subtree. Radix portals popovers and dialogs to document.body, which sits
  // outside it, so the rep picker opened into nothing: ten items and a 300x384
  // box present in the DOM, zero pixels on screen. The same went for the outlet
  // search, the reassignment dialog and the route editor - everything portalled
  // inside the expanded map. Fixing it per component would mean threading a
  // portal container through each one, and breaking again on the next one added.
  //
  // A fixed inset-0 overlay fills the viewport just as well, keeps the markup in
  // the normal document so portals land where they are expected, and behaves
  // the same inside an embedded preview frame (where the Fullscreen API is
  // blocked outright) as in a standalone tab. The only thing given up is hiding
  // the browser's own chrome.
  useEffect(() => {
    if (!isFullscreen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // One Escape closes one thing: with a dropdown or dialog open it belongs
      // to that, not to the map.
      if (document.querySelector('[data-radix-popper-content-wrapper], [role="dialog"]')) return;
      setIsFullscreen(false);
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [isFullscreen]);

  // Mapbox has to be told when its container changes size.
  useEffect(() => {
    const t = setTimeout(() => { map.current?.resize(); }, 120);
    return () => clearTimeout(t);
  }, [isFullscreen]);

  const toggleFullscreen = () => setIsFullscreen(v => !v);

  // The rep picker, shared by the toolbar and the fullscreen panel.
  //
  // Each caller passes its own open state: both copies stay mounted (the
  // fullscreen overlay covers the toolbar rather than unmounting it), and a
  // shared flag would open both popovers at once - two identical listboxes
  // portalled onto the page.
  const renderRepSelector = (
    isOpen: boolean,
    setIsOpen: (v: boolean) => void,
    /**
     * Extra classes for the dropdown panel. The fullscreen copy needs a
     * z-index above the fullscreen overlay: popovers portal to the end of the
     * document at z-50, so against an overlay at z-60 the list rendered behind
     * it - visible through nothing, and every click on a rep swallowed by the
     * overlay.
     */
    contentClassName?: string,
  ) => (
          <Popover open={isOpen} onOpenChange={setIsOpen}>
            <PopoverTrigger asChild>
              <Button
                variant="outline"
                role="combobox"
                aria-expanded={isOpen}
                className="w-full justify-between"
              >
                {selectedReps.length === 0
                  ? "Select reps..."
                  : `${selectedReps.length} rep${selectedReps.length === 1 ? "" : "s"} selected`}
                <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
              </Button>
            </PopoverTrigger>
            <PopoverContent className={cn("w-[300px] p-0", contentClassName)}>
              <Command>
                <CommandInput placeholder="Search reps..." />
                <div className="flex items-center justify-between gap-2 px-2 py-1.5 border-b">
                  <span className="text-xs text-muted-foreground">
                    {selectedReps.length} of {reps.length} selected
                  </span>
                  <div className="flex gap-1">
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => setSelectedReps(reps.map(r => r.id))}
                      data-testid="button-reps-select-all"
                    >
                      Select all
                    </Button>
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-6 px-2 text-xs"
                      onClick={() => setSelectedReps([])}
                      data-testid="button-reps-select-none"
                    >
                      Select none
                    </Button>
                  </div>
                </div>
                <CommandEmpty>No rep found.</CommandEmpty>
                <CommandGroup className="max-h-[300px] overflow-y-auto">
                  {reps.map((rep) => {
                    return (
                      <CommandItem
                        key={rep.id}
                        value={rep.name}
                        onSelect={() => toggleRep(rep.id)}
                      >
                        <Check
                          className={cn(
                            "mr-2 h-4 w-4",
                            selectedReps.includes(rep.id) ? "opacity-100" : "opacity-0"
                          )}
                        />
                        <div className="flex items-center gap-2 flex-1">
                          <span>{rep.name} - {rep.territory}</span>
                        </div>
                      </CommandItem>
                    );
                  })}
                </CommandGroup>
              </Command>
            </PopoverContent>
          </Popover>
  );

  // The day/week/frequency filters, rendered both in the card header and as a
  // floating panel over the fullscreen map. Fullscreen only expands the map
  // element, so without this the filters are left behind in the collapsed card
  // and there is no way to change day or week without exiting fullscreen -
  // which is exactly when you most want to flick between days.
  //
  // A plain function rather than a component: called inline it keeps the same
  // element identity across renders, so the checkboxes do not remount and lose
  // focus on every toggle.
  const renderMapFilters = () => (
    <>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Days</label>
              <div className="flex items-center gap-1">
                <button type="button" className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setSelectedDays([1, 2, 3, 4, 5, 6, 7])}>All</button>
                <span className="text-xs text-muted-foreground">·</span>
                <button type="button" className="text-xs text-muted-foreground hover:text-foreground"
                  onClick={() => setSelectedDays([])}>None</button>
              </div>
            </div>
            {/* The filter IS the legend: each chip carries its own day's route
                colour, so there is no separate swatch list to cross-reference
                and no way for the two to drift apart. Filled = showing. */}
            <div className="flex flex-wrap gap-1.5">
              {daysOfWeek.map((day, index) => {
                const dayNumber = index + 1;
                const on = selectedDays.includes(dayNumber);
                return (
                  <button
                    key={day}
                    type="button"
                    onClick={() => setSelectedDays(
                      on ? selectedDays.filter(d => d !== dayNumber) : [...selectedDays, dayNumber],
                    )}
                    aria-pressed={on}
                    title={day}
                    data-testid={`chip-day-${dayNumber}`}
                    className={cn(
                      "rounded-full border px-2.5 py-1 text-xs font-medium transition-colors",
                      on ? "border-transparent text-white" : "border-border text-muted-foreground hover:bg-muted",
                    )}
                    style={on ? { backgroundColor: DAY_COLORS[index] } : undefined}
                  >
                    {day.slice(0, 3)}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Weeks</label>
            {/* A cycle is a sequence, so it reads as a segmented row rather than
                a column of checkboxes. */}
            <div className="flex flex-wrap gap-1.5">
              {availableWeeks.map((week) => {
                const on = selectedWeeks.includes(week);
                return (
                  <button
                    key={week}
                    type="button"
                    onClick={() => setSelectedWeeks(
                      on ? selectedWeeks.filter(w => w !== week) : [...selectedWeeks, week],
                    )}
                    aria-pressed={on}
                    data-testid={`chip-week-${week}`}
                    className={cn(
                      "flex-1 rounded-lg border px-2 py-1.5 text-xs font-medium transition-colors",
                      on ? "border-transparent bg-foreground text-background"
                         : "border-border text-muted-foreground hover:bg-muted",
                    )}
                  >
                    W{week}
                  </button>
                );
              })}
            </div>
            <div className="flex flex-wrap gap-2">
              {availableWeeks.length >= 4 && (
                <>
                  <button type="button" className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setSelectedWeeks([1, 3])}>Weeks 1 &amp; 3</button>
                  <button type="button" className="text-xs text-muted-foreground hover:text-foreground"
                    onClick={() => setSelectedWeeks([2, 4])}>Weeks 2 &amp; 4</button>
                </>
              )}
              <button type="button" className="text-xs text-muted-foreground hover:text-foreground"
                onClick={() => setSelectedWeeks(availableWeeks)}>All</button>
            </div>
          </div>

    </>
  );

  // Visit frequency and colour-by are useful but not per-glance controls, so
  // they live behind "More options" and the primary rail fits one screen.
  const renderSecondaryFilters = () => (
    <>
          {/* Visit Frequency Filter */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-sm font-medium">Visit Frequency</label>
              <div className="flex gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedVfs([1, 2, 3, 4])}
                  className="h-6 px-2 text-xs"
                  data-testid="button-vf-all"
                >
                  All
                </Button>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedVfs([])}
                  className="h-6 px-2 text-xs"
                  data-testid="button-vf-none"
                >
                  None
                </Button>
              </div>
            </div>
            <div className="grid grid-cols-2 gap-2">
              {[1, 2, 3, 4].map((vf) => (
                <label key={vf} className="flex items-center space-x-2" data-testid={`checkbox-vf-${vf}`}>
                  <input
                    type="checkbox"
                    checked={selectedVfs.includes(vf)}
                    onChange={(e) => {
                      if (e.target.checked) setSelectedVfs([...selectedVfs, vf].sort());
                      else setSelectedVfs(selectedVfs.filter(x => x !== vf));
                    }}
                    className="rounded border-input"
                  />
                  <div className="flex items-center gap-1.5">
                    <div
                      className="w-3 h-3 rounded-full"
                      style={{ backgroundColor: VF_COLORS[vf] }}
                    />
                    <span className="text-sm">{VF_LABELS[vf]}</span>
                  </div>
                </label>
              ))}
            </div>
          </div>

          {/* Color By toggle */}
          <div className="space-y-2">
            <label className="text-sm font-medium">Color outlets by</label>
            <div className="flex gap-2">
              <Button
                size="sm"
                variant={colorBy === 'day' ? 'default' : 'outline'}
                onClick={() => setColorBy('day')}
                className="flex-1"
                data-testid="button-color-by-day"
              >
                Day
              </Button>
              <Button
                size="sm"
                variant={colorBy === 'vf' ? 'default' : 'outline'}
                onClick={() => setColorBy('vf')}
                className="flex-1"
                data-testid="button-color-by-vf"
              >
                Visit Frequency
              </Button>
            </div>
          </div>
    </>
  );

  const handleOutletSearch = (outlet: Outlet) => {
    if (map.current) {
      map.current.flyTo({ center: [outlet.longitude, outlet.latitude], zoom: 15 });
    }
    setOutletSearchOpen(false);
    setOutletSearchQuery("");
  };

  // Update map when data changes
  // One source and a handful of layers, whatever the plan size.
  //
  // This used to add a source, a circle layer, a label layer and a route
  // layer PER REP-DAY, plus a click handler each: 27 reps x 24 days on a
  // 9,000-outlet plan is 648 sources and near two thousand layers, torn down
  // and rebuilt on every filter change. Now every point goes into one
  // FeatureCollection with its colour and labels as properties, the layers
  // are created once and fed with setData, and one click handler reads the
  // feature it was given.
  const POINTS_SRC = 'rep-points';
  const ROUTES_SRC = 'rep-routes';
  const ENDS_SRC = 'rep-ends';
  const layersReadyRef = useRef(false);

  useEffect(() => {
    const m = map.current;
    if (!m || !isMapLoaded) return;

    // Legacy DOM markers and per-day layers from older renders, if any.
    markersRef.current.forEach(marker => marker.remove());
    markersRef.current = [];
    createdLayersRef.current.forEach(id => { if (m.getLayer(id)) m.removeLayer(id); });
    createdLayersRef.current.forEach(id => { if (m.getSource(id)) m.removeSource(id); });
    createdLayersRef.current.clear();

    type PointProps = {
      id: string; name: string; address: string; territory: string; repId: string; repName: string;
      dayName: string; week: number; color: string; vf: number; order: number; orderStr: string;
      lat: number; lng: number; view: 'universe' | 'schedule';
    };
    const points: GeoJSON.Feature<GeoJSON.Point, PointProps>[] = [];
    // `dashed: 'leg'` is the drive from a rep's fixed start point to the first stop, or from the last stop to the fixed end point.
    const routes: GeoJSON.Feature<GeoJSON.LineString, { color: string; dashed: boolean | 'leg' }>[] = [];
    const bounds = new mapboxgl.LngLatBounds();
    let any = false;
    // The fixed points themselves, each once however many routes use it.
    const endPoints = new Map<string, { lat: number; lng: number; name: string; start: boolean; end: boolean; reps: Set<string> }>();
    const noteEnd = (p: { lat: number; lng: number; label?: string }, fallback: string | undefined, kind: 'start' | 'end', repName: string) => {
      const key = `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`;
      const e = endPoints.get(key) ?? { lat: p.lat, lng: p.lng, name: p.label || fallback || '', start: false, end: false, reps: new Set<string>() };
      e[kind] = true; e.reps.add(repName);
      endPoints.set(key, e);
    };

    if (viewMode === 'universe' && universeViewData) {
      for (const [zoneName, zoneData] of Object.entries(universeViewData.zoneGroups)) {
        zoneData.outlets.forEach((outlet, i) => {
          points.push({
            type: 'Feature', geometry: { type: 'Point', coordinates: [outlet.longitude, outlet.latitude] },
            properties: {
              id: outlet.id, name: outlet.name, address: outlet.address || '', territory: zoneName,
              repId: outlet.repId || '', repName: '', dayName: '', week: 0, color: zoneData.color,
              vf: outlet.visitFrequency || 1, order: i + 1, orderStr: String(i + 1),
              lat: outlet.latitude, lng: outlet.longitude, view: 'universe',
            },
          });
          bounds.extend([outlet.longitude, outlet.latitude]); any = true;
        });
      }
    } else {
      for (const [repId, repData] of Object.entries(repDayOutlets)) {
        for (const dayData of Object.values(repData.daySchedules)) {
          const dayName = daysOfWeek[dayData.dayOfWeek - 1] || `Day ${dayData.dayOfWeek}`;
          dayData.outlets.forEach((outlet, idx) => {
            points.push({
              type: 'Feature', geometry: { type: 'Point', coordinates: [outlet.longitude, outlet.latitude] },
              properties: {
                id: outlet.id, name: outlet.name, address: outlet.address || '', territory: outlet.territory || '',
                repId, repName: repData.rep.name, dayName, week: dayData.week, color: dayData.color,
                vf: outlet.visitFrequency ?? 1, order: idx + 1, orderStr: String(idx + 1),
                lat: outlet.latitude, lng: outlet.longitude, view: 'schedule',
              },
            });
            bounds.extend([outlet.longitude, outlet.latitude]); any = true;
          });
          if (dayData.outlets.length > 1) {
            const ordered = dayData.schedule.routeOrder
              ? (dayData.schedule.routeOrder as string[]).map(id => dayData.outlets.find(o => o.id === id)!).filter(Boolean)
              : dayData.outlets;
            routes.push({
              type: 'Feature', geometry: { type: 'LineString', coordinates: ordered.map(o => [o.longitude, o.latitude]) },
              properties: { color: dayData.color, dashed: !(dayData.week === 1 || dayData.week === 3) },
            });
          }
          // A rep with a fixed start or end point: the drive out to the first stop and back from the last.
          const fixed = repData.rep.routeEnds as RepEnds | null | undefined;
          const role = (dayData.schedule as { _role?: string })._role ?? 'rep';
          if (fixed && (fixed.start || fixed.end) && role === 'rep' && dayData.outlets.length > 0) {
            const order = ((dayData.schedule.routeOrder as string[] | null) ?? []).map(id => dayData.outlets.find(o => o.id === id)).filter((o): o is typeof dayData.outlets[number] => !!o);
            const stops = order.length > 0 ? order : dayData.outlets;
            const first = stops[0], last = stops[stops.length - 1];
            if (fixed.start) {
              routes.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[fixed.start.lng, fixed.start.lat], [first.longitude, first.latitude]] }, properties: { color: dayData.color, dashed: 'leg' } });
              noteEnd(fixed.start, fixed.label, 'start', repData.rep.name);
            }
            if (fixed.end) {
              routes.push({ type: 'Feature', geometry: { type: 'LineString', coordinates: [[last.longitude, last.latitude], [fixed.end.lng, fixed.end.lat]] }, properties: { color: dayData.color, dashed: 'leg' } });
              noteEnd(fixed.end, fixed.label, 'end', repData.rep.name);
            }
          }
        }
      }
    }

    const pointData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: points };
    const routeData: GeoJSON.FeatureCollection = { type: 'FeatureCollection', features: routes };
    const endData: GeoJSON.FeatureCollection = {
      type: 'FeatureCollection',
      features: Array.from(endPoints.values()).map(e => ({
        type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: [e.lng, e.lat] },
        properties: {
          mark: e.start && e.end ? 'S·E' : e.start ? 'S' : 'E',
          title: `${e.start && e.end ? 'Start and end of the day' : e.start ? 'Start of the day' : 'End of the day'}${e.name ? `: ${e.name}` : ''}`,
          reps: Array.from(e.reps).join(', '),
        },
      })),
    };
    // A fixed point near the routes is brought into view; one far away is left off screen so the stops stay readable.
    if (any) {
      const c = bounds.getCenter(), ne = bounds.getNorthEast();
      const reach = Math.max(0.1, 2 * Math.hypot(ne.lng - c.lng, ne.lat - c.lat));
      endPoints.forEach(e => { if (Math.hypot(e.lng - c.lng, e.lat - c.lat) <= reach) bounds.extend([e.lng, e.lat]); });
    }
    const vfPaint = ['match', ['get', 'vf'], 1, VF_COLORS[1], 2, VF_COLORS[2], 3, VF_COLORS[3], 4, VF_COLORS[4], VF_COLORS[1]] as any;
    const colorPaint = colorBy === 'vf' ? vfPaint : (['get', 'color'] as any);

    if (!m.getSource(POINTS_SRC)) {
      m.addSource(ROUTES_SRC, { type: 'geojson', data: routeData });
      m.addLayer({
        id: 'rep-routes-solid', type: 'line', source: ROUTES_SRC, filter: ['==', ['get', 'dashed'], false],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-opacity': 0.6 },
      });
      m.addLayer({
        id: 'rep-routes-dashed', type: 'line', source: ROUTES_SRC, filter: ['==', ['get', 'dashed'], true],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 3, 'line-opacity': 0.6, 'line-dasharray': [2, 2] },
      });
      m.addLayer({
        id: 'rep-routes-legs', type: 'line', source: ROUTES_SRC, filter: ['==', ['get', 'dashed'], 'leg'],
        layout: { 'line-join': 'round', 'line-cap': 'round' },
        paint: { 'line-color': ['get', 'color'], 'line-width': 2, 'line-opacity': 0.45, 'line-dasharray': [0.6, 2.2] },
      });
      m.addSource(ENDS_SRC, { type: 'geojson', data: endData });
      m.addLayer({
        id: 'rep-ends', type: 'circle', source: ENDS_SRC,
        paint: { 'circle-radius': 13, 'circle-color': '#111827', 'circle-stroke-width': 2.5, 'circle-stroke-color': '#ffffff' },
      });
      m.addLayer({
        id: 'rep-ends-labels', type: 'symbol', source: ENDS_SRC,
        layout: { 'text-field': ['get', 'mark'], 'text-size': 10, 'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'], 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' },
      });
      m.on('click', 'rep-ends', e => {
        const f = e.features?.[0];
        if (!f) return;
        const at = (f.geometry as GeoJSON.Point).coordinates;
        const box = document.createElement('div');
        const title = document.createElement('strong'); title.textContent = String(f.properties?.title ?? '');
        const who = document.createElement('div'); who.textContent = String(f.properties?.reps ?? '');
        box.append(title, who);
        new mapboxgl.Popup({ offset: 15 }).setLngLat([at[0], at[1]]).setDOMContent(box).addTo(m);
      });
      m.addSource(POINTS_SRC, { type: 'geojson', data: pointData });
      m.addLayer({
        id: 'rep-circles', type: 'circle', source: POINTS_SRC,
        paint: { 'circle-radius': 11, 'circle-color': colorPaint, 'circle-stroke-width': 2, 'circle-stroke-color': '#ffffff' },
      });
      m.addLayer({
        id: 'rep-labels', type: 'symbol', source: POINTS_SRC,
        layout: { 'text-field': ['get', 'orderStr'], 'text-size': 11, 'text-font': ['DIN Pro Bold', 'Arial Unicode MS Bold'], 'text-allow-overlap': true },
        paint: { 'text-color': '#ffffff' },
      });

      const onClick = (e: mapboxgl.MapMouseEvent & { features?: mapboxgl.MapboxGeoJSONFeature[] }) => {
        const f = e.features?.[0];
        if (!f) return;
        const props = f.properties as PointProps;
        const coords = (f.geometry as GeoJSON.Point).coordinates;
        const where = props.view === 'universe'
          ? `<span style="color: ${props.color}">Zone: ${props.territory}</span><br/>`
          : `<span style="color: ${props.color}">${props.repName} - ${props.dayName} (Week ${props.week})</span><br/>` +
            (props.territory ? `<span>Zone: ${props.territory}</span><br/>` : '');
        const popup = new mapboxgl.Popup({ offset: 15 })
          .setLngLat([coords[0], coords[1]])
          .setHTML(`
            <div>
              <strong>${props.name}</strong><br/>
              ${props.address ? `${props.address}<br/>` : ''}
              ${where}
              <span style="color: ${vfColor(props.vf)}; font-weight: 600;">${VF_LABELS[props.vf] || `VF${props.vf}`}</span><br/>
              <button id="reassign-btn-${props.id}" class="reassign-outlet-btn" style="margin-top: 8px; padding: 4px 12px; background: #3b82f6; color: white; border: none; border-radius: 4px; cursor: pointer; font-size: 12px;">
                Reassign
              </button>
            </div>
          `)
          .addTo(m);
        setTimeout(() => {
          const btn = popup.getElement()?.querySelector(`#reassign-btn-${props.id}`);
          if (btn) {
            btn.addEventListener('click', () => {
              setEditingOutlet({ id: props.id, name: props.name, territory: props.territory || '', currentRepId: props.repId || null, lat: props.lat, lng: props.lng });
              setNewRepId('keep-current');
              popup.remove();
            });
          }
        }, 100);
      };
      m.on('click', 'rep-circles', onClick);
      m.on('mouseenter', 'rep-circles', () => { m.getCanvas().style.cursor = 'pointer'; });
      m.on('mouseleave', 'rep-circles', () => { m.getCanvas().style.cursor = ''; });
      layersReadyRef.current = true;
    } else {
      (m.getSource(POINTS_SRC) as mapboxgl.GeoJSONSource).setData(pointData);
      (m.getSource(ROUTES_SRC) as mapboxgl.GeoJSONSource).setData(routeData);
      (m.getSource(ENDS_SRC) as mapboxgl.GeoJSONSource | undefined)?.setData(endData);
      m.setPaintProperty('rep-circles', 'circle-color', colorPaint);
    }

    if (any) m.fitBounds(bounds, { padding: 50 });
  }, [repDayOutlets, isMapLoaded, reps, selectedDays, viewMode, universeViewData, colorBy]);

  const toggleRep = (repId: string) => {
    setSelectedReps(prev => 
      prev.includes(repId) 
        ? prev.filter(id => id !== repId)
        : [...prev, repId]
    );
  };

  // Optimize route mutation
  const optimizeRouteMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch('/api/optimize-routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repIds: selectedReps,
          days: selectedDays
        })
      });
      if (!response.ok) throw new Error('Failed to optimize routes');
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['/api/schedules'] });
      toast({
        title: "Routes Optimized!",
        description: "The selected routes have been further optimized for efficiency.",
      });
      setIsOptimizing(false);
    },
    onError: () => {
      toast({
        title: "Optimization Failed",
        description: "There was an error optimizing the routes. Please try again.",
        variant: "destructive",
      });
      setIsOptimizing(false);
    }
  });

  // Save routes mutation
  const saveRoutesMutation = useMutation({
    mutationFn: async () => {
      const response = await fetch('/api/save-routes', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          repIds: selectedReps,
          days: selectedDays
        })
      });
      if (!response.ok) throw new Error('Failed to save routes');
      return response.json();
    },
    onSuccess: () => {
      toast({
        title: "Routes Saved!",
        description: "The optimized routes have been saved successfully.",
      });
      setIsSaving(false);
    },
    onError: () => {
      toast({
        title: "Save Failed",
        description: "There was an error saving the routes. Please try again.",
        variant: "destructive",
      });
      setIsSaving(false);
    }
  });

  // Export to Excel
  const handleExport = async () => {
    setIsExporting(true);
    try {
      const response = await fetch('/api/export/schedules');

      if (!response.ok) throw new Error('Failed to export routes');

      const blob = await response.blob();
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `route_schedules_${new Date().toISOString().split('T')[0]}.xlsx`;
      document.body.appendChild(a);
      a.click();
      window.URL.revokeObjectURL(url);
      document.body.removeChild(a);

      toast({
        title: "Export Successful!",
        description: "Routes have been exported to Excel.",
      });
    } catch (error) {
      toast({
        title: "Export Failed",
        description: "There was an error exporting the routes.",
        variant: "destructive",
      });
    } finally {
      setIsExporting(false);
    }
  };



  if (!resolvedMapboxToken) {
    return (
      <Card className="h-full">
        <CardHeader>
          <CardTitle>Rep Map</CardTitle>
        </CardHeader>
        <CardContent>
          <p className="text-muted-foreground">
            Map cannot be displayed. Mapbox token is not configured.
          </p>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="flex h-full flex-col gap-3">
      {/* Toolbar: who we are looking at, and the actions. One row, so the map
          starts near the top of the viewport instead of 1,200px down it. */}
      <div className="flex flex-wrap items-center gap-3 rounded-2xl border bg-card px-4 py-3 shadow-apple">
        <div className="mr-auto min-w-[180px]">
          <h2 className="text-[15px] font-semibold leading-tight tracking-tight">Sales rep routes</h2>
          <p className="text-xs text-muted-foreground">
            {selectedReps.length === 0
              ? "Choose a rep to see their week"
              : `${selectedReps.length} rep${selectedReps.length === 1 ? "" : "s"} · ${selectedDays.length} day${selectedDays.length === 1 ? "" : "s"} · week${selectedWeeks.length === 1 ? "" : "s"} ${selectedWeeks.join(", ")}`}
          </p>
        </div>

        <div className="w-full sm:w-[260px]">
          {renderRepSelector(open, setOpen)}
        </div>

        {/* Play a route: one button when a single day route is on the map,
            a picker when there are several. */}
        {viewMode === 'schedule' && playableRoutes.length === 1 && (
          <Button size="sm" variant="outline" className="" onClick={() => playRoute(playableRoutes[0].key)} data-testid="button-play-route">
            <Play className="h-3.5 w-3.5" /> Play {playableRoutes[0].dayLabel}
          </Button>
        )}
        {viewMode === 'schedule' && playableRoutes.length > 1 && (
          <Select value="" onValueChange={playRoute}>
            <SelectTrigger className="h-9 w-[220px] text-sm" data-testid="select-play-route">
              <span><span className="inline-flex items-center gap-1.5 text-foreground"><Play className="h-3.5 w-3.5" /> Play a route…</span></span>
            </SelectTrigger>
            <SelectContent>
              {playableRoutes.map(r => (
                <SelectItem key={r.key} value={r.key}>
                  <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full align-middle" style={{ backgroundColor: r.color }} />
                  {r.repName} · {r.dayLabel} · {r.stops.length} stops
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        )}

        {/* Action Buttons */}
        {selectedReps.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <Button
              onClick={() => {
                setIsOptimizing(true);
                optimizeRouteMutation.mutate();
              }}
              disabled={isOptimizing || selectedReps.length === 0}
              size="sm"
            >
              {isOptimizing ? (
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-white/30 border-t-white"></div>
              ) : (
                <Zap className="h-4 w-4" />
              )}
              Optimize routes
            </Button>
            <Button
              onClick={() => {
                setIsSaving(true);
                saveRoutesMutation.mutate();
              }}
              disabled={isSaving || selectedReps.length === 0}
              variant="outline"
              size="sm"
            >
              {isSaving ? (
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"></div>
              ) : (
                <Save className="h-4 w-4" />
              )}
              Save
            </Button>
            <Button
              onClick={handleExport}
              disabled={isExporting || selectedReps.length === 0}
              variant="outline"
              size="sm"
            >
              {isExporting ? (
                <div className="h-4 w-4 animate-spin rounded-full border-2 border-muted-foreground/30 border-t-foreground"></div>
              ) : (
                <Download className="h-4 w-4" />
              )}
              Export to Excel
            </Button>
          </div>
        )}
        
      </div>

      {/* Things needing a decision sit between the toolbar and the map: visible,
          but they collapse away once dealt with instead of permanently holding
          the top of the page. */}
        {/* Pending rep reassignments queued from the map */}
        {pendingCount > 0 && (
          <div className="rounded-xl border border-info/20 bg-info/[0.06] p-3" data-testid="pending-reassignments">
            <div className="flex items-center justify-between gap-3">
              <div className="text-sm text-blue-900 dark:text-blue-200 min-w-0">
                <span className="font-semibold">{pendingCount} outlet{pendingCount === 1 ? '' : 's'} queued for reassignment.</span>{' '}
                <span className="text-blue-700 dark:text-blue-300 truncate">
                  {Object.values(pendingReassignments).slice(0, 3).map(p => `${p.name} → ${p.toRepName}`).join(' · ')}
                  {pendingCount > 3 ? ` · +${pendingCount - 3} more` : ''}
                </span>
              </div>
              <div className="flex gap-2 shrink-0">
                <Button variant="outline" size="sm" onClick={() => setPendingReassignments({})} disabled={applyPendingMutation.isPending} data-testid="button-discard-pending">
                  Discard
                </Button>
                <Button size="sm" onClick={() => applyPendingMutation.mutate()} disabled={applyPendingMutation.isPending} data-testid="button-apply-reoptimize">
                  {applyPendingMutation.isPending ? (
                    <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                  ) : (
                    <RefreshCw className="h-4 w-4 mr-2" />
                  )}
                  Apply & Reoptimize
                </Button>
              </div>
            </div>
          </div>
        )}


        {/* Misfit detection: outlets probably assigned to the wrong rep.
            Collapsed by default. Expanded it took ~190px of the page's best
            real estate, permanently, for a list most sessions only skim - and
            it sat between the user and the map they came for. The headline
            count is the part that matters; the detail is one click away. */}
        {misfits.length > 0 && (
          <div
            className="rounded-xl border border-amber-200 bg-amber-50 dark:border-amber-800 dark:bg-amber-900/20"
            data-testid="misfit-outlets"
          >
            <div className="flex flex-wrap items-center gap-2 px-3 py-2">
              <button
                type="button"
                onClick={() => setMisfitsOpen(o => !o)}
                className="flex items-center gap-2 text-sm font-semibold text-amber-900 dark:text-amber-200"
                aria-expanded={misfitsOpen}
                data-testid="button-toggle-misfits"
              >
                {misfitsOpen ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                {misfitData?.total} outlet{(misfitData?.total || 0) === 1 ? ' looks' : 's look'} closer to another rep
              </button>
              <Button
                variant="outline" size="sm" className="ml-auto border-amber-400 text-amber-900"
                onClick={() => misfits.forEach(m => queueReassignment(m.outletId, m.name, m.suggestedRepId))}
                data-testid="button-queue-all-misfits"
              >
                Queue all fixes
              </Button>
            </div>
            {misfitsOpen && (
              <div className="max-h-40 space-y-1 overflow-y-auto border-t border-amber-200 px-3 py-2 dark:border-amber-800">
                {misfits.slice(0, 8).map(m => (
                  <div key={m.outletId} className="flex items-center justify-between gap-2 text-xs text-amber-800 dark:text-amber-300">
                    <span className="truncate" title={m.name}>
                      {m.name} — {m.distCurrentKm}km from {m.currentRepName}, {m.distSuggestedKm}km from {m.suggestedRepName}
                    </span>
                    <Button
                      variant="ghost" size="sm" className="h-6 shrink-0 px-2 text-amber-900"
                      onClick={() => queueReassignment(m.outletId, m.name, m.suggestedRepId)}
                    >
                      Queue → {m.suggestedRepName}
                    </Button>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}

        {/* Reoptimize Button - appears after changes */}
        {needsReoptimization && (
          <div className="mt-4 p-3 bg-amber-50 dark:bg-amber-900/20 rounded-xl border border-amber-200 dark:border-amber-800">
            <div className="flex items-center justify-between">
              <div className="text-sm text-amber-800 dark:text-amber-200">
                <p>Changes detected. Reoptimize to update all routes and schedules.</p>
                {planSummary && (
                  <p className="text-xs mt-0.5 text-amber-700 dark:text-amber-300" data-testid="text-plan-settings">
                    Using your dashboard settings: {planSummary}.
                  </p>
                )}
              </div>
              <Button
                onClick={() => {
                  setIsOptimizing(true);
                  optimizeRouteMutation.mutate();
                  setNeedsReoptimization(false);
                }}
                disabled={isOptimizing}
                size="sm"
                className="ml-4"
              >
                {isOptimizing ? (
                  <div className="animate-spin rounded-full h-4 w-4 border-b-2 border-white mr-2"></div>
                ) : (
                  <RefreshCw className="h-4 w-4 mr-2" />
                )}
                Reoptimize All Routes
              </Button>
            </div>
          </div>
        )}
        

      {/* Controls beside the map, not stacked above it. The map is what the
          page is for, so it gets the room. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 lg:flex-row">
        <aside className="w-full shrink-0 space-y-4 overflow-y-auto rounded-2xl border bg-card p-4 shadow-apple lg:w-[268px]">
          {selectedReps.length > 0 && (
            <div className="space-y-2">
              <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">View</label>
              {/* Segmented control rather than two full-width buttons, which
                  overflowed the rail and clipped the second label. */}
              <div className="grid grid-cols-2 gap-1 rounded-lg bg-muted p-1">
                <button
                  type="button"
                  onClick={() => setViewMode('schedule')}
                  aria-pressed={viewMode === 'schedule'}
                  className={cn(
                    "rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                    viewMode === 'schedule' ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Schedule
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('universe')}
                  aria-pressed={viewMode === 'universe'}
                  className={cn(
                    "rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                    viewMode === 'universe' ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  Universe
                </button>
              </div>
              {viewMode === 'universe' && (
                <p className="text-xs text-muted-foreground">
                  Shows all outlets grouped by zones (ignores day/week filters)
                </p>
              )}
            </div>
          )}


          {renderMapFilters()}

          {/* Secondary controls, folded away: roles only matter once a
              hierarchy exists, and most sessions never touch them. */}
          <details className="rounded-lg border">
            <summary className="cursor-pointer list-none px-3 py-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              More options
            </summary>
            <div className="space-y-4 border-t px-3 py-3">
              {renderSecondaryFilters()}
          <div className="space-y-2">
            <label className="text-sm font-medium">Select Roles</label>
            <div className="grid grid-cols-2 gap-2">
              {availableRoles.map((role) => (
                <label key={role.role} className="flex items-center space-x-2">
                  <input
                    type="checkbox"
                    checked={selectedRoles.includes(role.role)}
                    onChange={(e) => {
                      if (e.target.checked) {
                        setSelectedRoles([...selectedRoles, role.role]);
                      } else {
                        // Don't allow deselecting if it's the last role
                        if (selectedRoles.length > 1) {
                          setSelectedRoles(selectedRoles.filter(r => r !== role.role));
                        }
                      }
                      // Disable show all linked roles when selecting multiple roles
                      if (selectedRoles.length > 1 || !selectedRoles.includes('rep')) {
                        setShowAllLinkedRoles(false);
                      }
                    }}
                    className="rounded border-input"
                    data-testid={`checkbox-role-${role.role}`}
                  />
                  <div className="flex items-center gap-1">
                    <div 
                      className="w-3 h-3 rounded-full" 
                      style={{ backgroundColor: role.colorHex }}
                    />
                    <span className="text-sm">{role.roleName}</span>
                  </div>
                </label>
              ))}
            </div>
            {selectedRoles.length === 1 && selectedRoles.includes('rep') && availableRoles.length > 1 && (
              <label className="flex items-center space-x-2 mt-2">
                <input
                  type="checkbox"
                  checked={showAllLinkedRoles}
                  onChange={(e) => setShowAllLinkedRoles(e.target.checked)}
                  className="rounded border-input"
                  data-testid="checkbox-show-all-roles"
                />
                <span className="text-sm">Show all linked role routes (with day offsets)</span>
              </label>
            )}
            {availableRoles.length === 1 && (
              <p className="text-xs text-muted-foreground">
                Configure role hierarchies to see other roles
              </p>
            )}
          </div>
            </div>
          </details>
        </aside>

        <div className="flex min-h-[420px] flex-1 flex-col">
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {/* Outlet Search */}
        <div className="mb-3">
          <Popover open={outletSearchOpen} onOpenChange={setOutletSearchOpen}>
            <PopoverTrigger asChild>
              <Button variant="outline" className="w-full justify-start text-muted-foreground">
                <Search className="mr-2 h-4 w-4" />
                Search outlets...
              </Button>
            </PopoverTrigger>
            <PopoverContent className="w-[400px] p-0" align="start">
              <Command>
                <CommandInput
                  placeholder="Type outlet name..."
                  value={outletSearchQuery}
                  onValueChange={setOutletSearchQuery}
                />
                <CommandEmpty>No outlet found.</CommandEmpty>
                <CommandGroup className="max-h-[200px] overflow-y-auto">
                  {filteredSearchOutlets.map((outlet) => (
                    <CommandItem
                      key={outlet.id}
                      value={outlet.name}
                      onSelect={() => handleOutletSearch(outlet)}
                    >
                      <MapPin className="mr-2 h-4 w-4 text-muted-foreground" />
                      <div className="flex flex-col">
                        <span className="text-sm">{outlet.name}</span>
                        <span className="text-xs text-muted-foreground">{outlet.territory || 'No zone'}</span>
                      </div>
                    </CommandItem>
                  ))}
                </CommandGroup>
              </Command>
            </PopoverContent>
          </Popover>
        </div>

        {/* Map Container with fullscreen and loading overlay */}
        <div
          ref={mapContainerWrapperRef}
          className={cn(
            "relative",
            isFullscreen
              ? "fixed inset-0 z-[60] bg-white dark:bg-card p-2"
              // Grow into whatever the toolbar and notices leave behind, with a
              // floor so the map is still usable on a short laptop screen.
              : "flex-1 min-h-[520px]",
          )}
        >
          <div ref={mapContainer} className={cn("rounded-lg overflow-hidden border", isFullscreen ? "h-full" : "h-full min-h-[400px]")} />

          {playback.state && (
            <RoutePlaybackPanel
              state={playback.state}
              onPlay={playback.play}
              onPause={playback.pause}
              onRestart={playback.restart}
              onStop={playback.stop}
              onSpeed={playback.setSpeed}
              onSeek={playback.seek}
            />
          )}

          {/* Fullscreen Toggle */}
          <Button
            variant="secondary"
            size="icon"
            className="absolute top-3 right-3 z-30 shadow-md"
            onClick={toggleFullscreen}
            title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
          </Button>

          {/* Filters, carried into fullscreen. Collapsible, because on a phone
              an always-open panel would cover the map it is meant to filter. */}
          {isFullscreen && (
            <div className="absolute top-3 left-3 z-30 w-[min(20rem,calc(100vw-5.5rem))]">
              <div className="rounded-xl border bg-white/95 dark:bg-card/95 backdrop-blur shadow-lg">
                <button
                  type="button"
                  onClick={() => setFullscreenFiltersOpen(o => !o)}
                  className="flex w-full items-center justify-between px-3 py-2 text-sm font-medium"
                  data-testid="button-toggle-fullscreen-filters"
                >
                  <span>Filters</span>
                  {fullscreenFiltersOpen
                    ? <ChevronUp className="h-4 w-4" />
                    : <ChevronDown className="h-4 w-4" />}
                </button>
                {fullscreenFiltersOpen && (
                  <div
                    className="max-h-[calc(100vh-7rem)] space-y-4 overflow-y-auto border-t px-3 py-3"
                    data-testid="fullscreen-filters"
                  >
                    {/* Which reps to show is the filter that changes the map
                        most, so it leads here just as it does in the toolbar -
                        otherwise the only way to switch rep in fullscreen was
                        to leave fullscreen. */}
                    <div className="space-y-2">
                      <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                        Reps
                      </label>
                      <div data-testid="fullscreen-rep-selector">
                        {renderRepSelector(fullscreenRepOpen, setFullscreenRepOpen, "z-[70]")}
                      </div>
                    </div>
                    {renderMapFilters()}
                  </div>
                )}
              </div>
            </div>
          )}

          {/* Loading Skeleton */}
          {(schedulesLoading || !isMapLoaded) && (
            <div className="absolute inset-0 bg-white/80 dark:bg-card/80 flex flex-col items-center justify-center rounded-lg z-20">
              <div className="animate-spin rounded-full h-10 w-10 border-b-2 border-primary mb-3"></div>
              <div className="animate-pulse space-y-2 text-center">
                <p className="text-sm font-medium text-muted-foreground">Loading map data...</p>
              </div>
            </div>
          )}
        </div>

        {/* Help message when nothing is selected */}
        {selectedReps.length === 0 && (
          <div className="mt-4 p-4 bg-muted/60 border border-border rounded-lg text-center">
            <p className="text-sm text-muted-foreground">
              Select reps, days, and weeks from the filters above to view their routes on the map
            </p>
          </div>
        )}

        {/* Empty state when no reps or schedules exist */}
        {reps.length === 0 || schedules.length === 0 ? (
          <div className="mt-4 p-6 bg-muted/60 border border-dashed border-input rounded-lg text-center space-y-4">
            <MapPin className="h-10 w-10 text-muted-foreground/70 mx-auto" />
            <div>
              <h4 className="text-sm font-semibold text-foreground/80 mb-1">No route data available</h4>
              <p className="text-xs text-muted-foreground">Get started by uploading outlet data and running route optimization.</p>
            </div>
            <div className="flex items-center justify-center gap-6 text-xs text-muted-foreground">
              <div className="flex items-center gap-1.5">
                <Upload className="h-4 w-4" />
                <span>Upload outlets</span>
              </div>
              <div className="flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4" />
                <span>Run optimization</span>
              </div>
            </div>
          </div>
        ) : null}

        {/* Route Statistics Summary Bar */}
        {selectedReps.length > 0 && routeStats.totalOutlets > 0 && (
          <div className="mt-3 px-4 py-2.5 bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-lg flex items-center justify-between">
            <div className="flex items-center gap-6 text-sm">
              <div className="flex items-center gap-1.5">
                <MapPin className="h-4 w-4 text-blue-600" />
                <span className="font-semibold text-blue-900 dark:text-blue-200">{routeStats.totalOutlets}</span>
                <span className="text-blue-700 dark:text-blue-300">outlets</span>
              </div>
              <div className="flex items-center gap-1.5">
                <BarChart3 className="h-4 w-4 text-blue-600" />
                <span className="font-semibold text-blue-900 dark:text-blue-200">{routeStats.totalDistance.toFixed(1)}</span>
                <span className="text-blue-700 dark:text-blue-300">km</span>
              </div>
              {routeStats.totalDuration > 0 && (
                <div className="flex items-center gap-1.5">
                  <span className="font-semibold text-blue-900 dark:text-blue-200">{Math.round(routeStats.totalDuration)}</span>
                  <span className="text-blue-700 dark:text-blue-300">min est.</span>
                </div>
              )}
            </div>
          </div>
        )}

        {/* VF Color Legend (shown when coloring by VF) */}
        {colorBy === 'vf' && selectedReps.length > 0 && (
          <div className="mt-4 p-3 border rounded-lg bg-muted/60 dark:bg-card/30">
            <h4 className="font-semibold mb-2 text-sm">Visit Frequency Legend</h4>
            <div className="flex flex-wrap gap-x-4 gap-y-1.5">
              {[1, 2, 3, 4].map((vf) => (
                <div key={vf} className="flex items-center gap-1.5">
                  <div
                    className="w-3.5 h-3.5 rounded-full border border-white shadow-sm"
                    style={{ backgroundColor: VF_COLORS[vf] }}
                  />
                  <span className="text-xs">{VF_LABELS[vf]}</span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Legend - Schedule View */}
        {selectedReps.length > 0 && viewMode === 'schedule' && (
          <div className="mt-4 p-3 border rounded-lg">
            <h4 className="font-semibold mb-2 text-sm">Selected Routes</h4>
            <div className="space-y-2.5">
              {Object.entries(repDayOutlets).map(([repId, repData]) => {
                return Object.entries(repData.daySchedules).map(([scheduleKey, dayData]) => {
                  return (
                    <div key={`${repId}-${scheduleKey}`} className="flex items-center gap-2.5">
                      <div className="flex items-center gap-1 flex-shrink-0">
                        <div 
                          className="w-3.5 h-3.5 rounded-full" 
                          style={{ backgroundColor: dayData.color }}
                        />
                        <div
                          className="w-5 h-0.5 rounded"
                          style={{ backgroundColor: dayData.color }}
                        />
                      </div>
                      <span className="text-sm truncate flex-1">
                        <span className="font-medium">{repData.rep.name}</span>
                        {dayData.roleName ? ` · ${dayData.roleName}` : ''}
                        {' · '}{daysOfWeek[dayData.dayOfWeek - 1] || `Day ${dayData.dayOfWeek}`} (W{dayData.week})
                        {' · '}{dayData.outlets.length} outlets
                        {dayData.schedule.totalDistance && (
                          <> · <span className="font-semibold">{dayData.schedule.totalDistance.toFixed(1)} km</span></>
                        )}
                        {(dayData.schedule.startKm != null || dayData.schedule.endKm != null) && (
                          <span className="text-muted-foreground" title="The drive from the start point to the first stop and from the last stop to the end point"> + {((dayData.schedule.startKm ?? 0) + (dayData.schedule.endKm ?? 0)).toFixed(1)} km start/end</span>
                        )}
                      </span>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => playRoute(`${repId}-${scheduleKey}`)}
                        title="Play this route from stop 1 to the end"
                        data-testid={`button-play-route-${dayData.schedule.id}`}
                      >
                        <Play className="h-3 w-3" />
                      </Button>
                      <Button
                        variant="ghost"
                        size="icon"
                        className="h-6 w-6"
                        onClick={() => setEditingSchedule({ schedule: dayData.schedule, rep: repData.rep })}
                        title="Edit visit order"
                        data-testid={`button-edit-route-${dayData.schedule.id}`}
                      >
                        <GripVertical className="h-3 w-3" />
                      </Button>
                    </div>
                  );
                });
              })}
            </div>
          </div>
        )}

        {/* Legend - Universe View */}
        {selectedReps.length > 0 && viewMode === 'universe' && universeViewData && (
          <div className="mt-4 p-3 border rounded-lg">
            <h4 className="font-semibold mb-2 text-sm">
              Universe: {universeViewData.totalOutlets} outlets across {universeViewData.zoneList.length} zones
            </h4>
            <div className="space-y-1 max-h-[200px] overflow-y-auto">
              {Object.entries(universeViewData.zoneGroups).map(([zoneName, zoneData]) => (
                <div key={zoneName} className="flex items-center gap-2">
                  <div 
                    className="w-3 h-3 rounded-full flex-shrink-0" 
                    style={{ backgroundColor: zoneData.color }}
                  />
                  <span className="text-xs truncate flex-1">
                    {zoneName} - {zoneData.outlets.length} outlets
                  </span>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Route Order Editor */}
        {editingSchedule && (
          <RouteOrderEditor
            schedule={editingSchedule.schedule}
            outlets={outlets}
            isOpen={!!editingSchedule}
            onClose={() => setEditingSchedule(null)}
            repName={editingSchedule.rep.name}
          />
        )}

        {/* Outlet Reassignment Dialog */}
        <Dialog open={!!editingOutlet} onOpenChange={(open) => !open && setEditingOutlet(null)}>
          <DialogContent>
            <DialogHeader>
              <DialogTitle className="flex items-center">
                <Edit2 className="mr-2 h-5 w-5" />
                Reassign Outlet
              </DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div>
                <p className="text-sm text-muted-foreground">Outlet:</p>
                <p className="font-medium">{editingOutlet?.name}</p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Current route:</p>
                <Badge variant="outline" data-testid="text-current-route">{currentRouteLabel}</Badge>
                {editingOutlet?.territory && <span className="ml-2 text-xs text-muted-foreground">{editingOutlet.territory}</span>}
              </div>
              <div>
                <p className="text-sm text-muted-foreground">Current Rep:</p>
                <Badge variant="outline">
                  {editingOutlet?.currentRepId 
                    ? reps.find(r => r.id === editingOutlet.currentRepId)?.name || 'Unknown'
                    : 'Unassigned'}
                </Badge>
              </div>
              <div>
                <p className="text-sm text-muted-foreground mb-2">Move to route (closest first):</p>
                {/* A route, not a zone label. Day routes are cut from geography,
                    so changing the zone name - or even the rep - dropped the
                    outlet straight back into the same day. Picking the route
                    puts it there and pins it. */}
                <Select value={newRoute} onValueChange={setNewRoute}>
                  <SelectTrigger data-testid="select-move-route">
                    <SelectValue placeholder="Select a route" />
                  </SelectTrigger>
                  <SelectContent>
                    {rankedRoutes.map((r, idx) => (
                      <SelectItem key={r.key} value={r.key}>
                        {r.repName} · {r.dayName} W{r.weeks.join('+')} — {fmtKm(r.nearestKm)} · {r.stops} stops{idx === 0 ? ' · closest' : ''}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                {rankedRoutes.length > 0 && (
                  <p className="text-xs text-muted-foreground mt-1" data-testid="text-nearest-route">
                    Nearest route: <span className="font-medium">{rankedRoutes[0].repName} · {rankedRoutes[0].dayName} W{rankedRoutes[0].weeks.join('+')}</span>, {fmtKm(rankedRoutes[0].nearestKm)} from this outlet.
                    {newRoute && newRoute !== rankedRoutes[0].key && (
                      <button type="button" className="ml-1 underline hover:text-foreground/80" onClick={() => setNewRoute(rankedRoutes[0].key)}>Use it</button>
                    )}
                  </p>
                )}
                <p className="text-xs text-muted-foreground mt-1">
                  The outlet leaves its current route, joins this one on every repeat, and stays there when routes are rebuilt. A new optimization from the dashboard starts clean.
                </p>
              </div>
              <div>
                <p className="text-sm text-muted-foreground mb-2">Reassign to Rep (sorted by distance to this outlet):</p>
                <Select value={newRepId} onValueChange={setNewRepId}>
                  <SelectTrigger data-testid="select-reassign-rep">
                    <SelectValue placeholder="Keep current rep or select new" />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="keep-current">Keep Current Rep</SelectItem>
                    {rankedRepOptions
                      .filter(({ rep }) => rep.id !== editingOutlet?.currentRepId)
                      .map(({ rep, distKm }, idx) => (
                        <SelectItem key={rep.id} value={rep.id}>
                          {rep.name} — {distKm.toFixed(1)} km{idx === 0 ? ' (closest)' : ''}
                        </SelectItem>
                      ))}
                  </SelectContent>
                </Select>
                <p className="text-xs text-muted-foreground mt-1">
                  Rep changes are queued — hit "Apply &amp; Reoptimize" on the map when you're done editing.
                </p>
              </div>
            </div>
            <DialogFooter className="flex justify-between sm:justify-between">
              <Button
                variant="destructive"
                onClick={() => setShowDeleteConfirm(true)}
                disabled={deleteMutation.isPending}
              >
                <Trash2 className="h-4 w-4 mr-2" />
                Delete Outlet
              </Button>
              <div className="flex gap-2">
                <Button variant="outline" onClick={() => { setEditingOutlet(null); setNewZone(''); setNewRepId(''); setShowDeleteConfirm(false); }}>
                  Cancel
                </Button>
                {newRepId && newRepId !== 'keep-current' ? (
                  <Button onClick={handleQueueFromDialog} data-testid="button-queue-reassign">
                    Queue Reassignment
                  </Button>
                ) : (
                  <Button
                    onClick={() => editingOutlet && newRoute && moveToRouteMutation.mutate({ outletId: editingOutlet.id, key: newRoute })}
                    disabled={!newRoute || moveToRouteMutation.isPending}
                    data-testid="button-move-route"
                  >
                    {moveToRouteMutation.isPending ? "Moving..." : "Move to Route"}
                  </Button>
                )}
              </div>
            </DialogFooter>
            
            {/* Delete Confirmation */}
            {showDeleteConfirm && (
              <div className="mt-4 p-4 bg-red-50 dark:bg-red-900/20 rounded-lg border border-red-200 dark:border-red-800">
                <p className="text-sm text-red-800 dark:text-red-200 mb-3">
                  Are you sure you want to delete this outlet? This action cannot be undone.
                </p>
                <div className="flex gap-2 justify-end">
                  <Button variant="outline" size="sm" onClick={() => setShowDeleteConfirm(false)}>
                    No, Keep It
                  </Button>
                  <Button 
                    variant="destructive" 
                    size="sm" 
                    onClick={handleDeleteOutlet}
                    disabled={deleteMutation.isPending}
                  >
                    {deleteMutation.isPending ? "Deleting..." : "Yes, Delete"}
                  </Button>
                </div>
              </div>
            )}
          </DialogContent>
        </Dialog>
          </div>
        </div>
      </div>
    </div>
  );
}