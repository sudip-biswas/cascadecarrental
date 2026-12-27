"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { MapPin, Search } from "lucide-react";
import { cn, zonedInstant } from "@/lib/utils";
import { TripDatesPicker } from "./TripDatesPicker";
import { MonthlyDatesPicker } from "./MonthlyDatesPicker";
import { addDays, DEFAULT_TIME, todayKey, type DateKey } from "./dates";
import type { GeocodeSuggestion } from "@/app/api/geocode/route";
import { pixelSearch } from "@/lib/pixel";

/** Allowed pickup/return times for the search form: 8 AM – 11 PM. */
const OPEN_TIMES: string[] = [];
for (let h = 8; h <= 23; h++) {
  OPEN_TIMES.push(`${h.toString().padStart(2, "0")}:00`);
  if (h < 23) OPEN_TIMES.push(`${h.toString().padStart(2, "0")}:30`);
}

/** On today's date, only show times at least 1 hour from now. Other dates: all OPEN_TIMES. */
function validPickupTimes(key: DateKey): string[] {
  if (key !== todayKey()) return OPEN_TIMES;
  const cutoff = Date.now() + 3_600_000;
  return OPEN_TIMES.filter((t) => zonedInstant(key, t).getTime() >= cutoff);
}

interface Props {
  where?: string;
  /** Pre-set coordinates for the initial location (e.g. SEA airport). */
  initialGeo?: { lat: number; lng: number };
  from?: DateKey;
  until?: DateKey;
  fromTime?: string;
  untilTime?: string;
  /** Set for a monthly search: how many months from `from`. */
  months?: number | null;
  /** Show the Daily / Monthly toggle. Only the monthly landing page shows it. */
  showMonthsToggle?: boolean;
  /** Filters to keep when searching again from the results page. */
  keep?: Record<string, string>;
  /** Highlight the date picker and show quick-pick chips when no dates are set. */
  dateless?: boolean;
  size?: "lg" | "md";
  className?: string;
}

type Mode = "daily" | "monthly";

/** Where and when. Sends people to /search with both in the URL. */
export function SearchForm({ where = "", initialGeo, from, until, fromTime, untilTime, months, showMonthsToggle = false, dateless, keep, size = "lg", className }: Props) {
  const router = useRouter();
  const [place, setPlace] = useState(where);
  const [geo, setGeo] = useState<{ lat: number; lng: number } | null>(initialGeo ?? null);
  const [mode, setMode] = useState<Mode>(months ? "monthly" : "daily");
  const [monthCount, setMonthCount] = useState(months ?? 1);
  const [dates, setDates] = useState<{ from?: DateKey; until?: DateKey }>({ from, until: months ? undefined : until });
  const [times, setTimes] = useState({ from: fromTime ?? DEFAULT_TIME, until: untilTime ?? DEFAULT_TIME });
  const [suggestions, setSuggestions] = useState<GeocodeSuggestion[]>([]);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [activeIdx, setActiveIdx] = useState(-1);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const fetchSuggestions = useCallback(async (q: string) => {
    if (q.length < 2) { setSuggestions([]); setOpen(false); return; }
    setLoading(true);
    try {
      const res = await fetch(`/api/geocode?q=${encodeURIComponent(q)}`);
      const data = await res.json() as { suggestions: GeocodeSuggestion[] };
      setSuggestions(data.suggestions ?? []);
      setOpen((data.suggestions?.length ?? 0) > 0);
      setActiveIdx(-1);
    } finally {
      setLoading(false);
    }
  }, []);

  function handleInput(raw: string) {
    setPlace(raw);
    setGeo(null); // user typed manually — clear any picked geo
    if (debounceRef.current) clearTimeout(debounceRef.current);
    debounceRef.current = setTimeout(() => fetchSuggestions(raw), 300);
  }

  function buildParams(placeName: string, pickedGeo: { lat: number; lng: number } | null) {
    const params = new URLSearchParams(keep);
    const trimmed = placeName.trim();
    if (trimmed) params.set("where", trimmed);
    else params.delete("where");
    if (pickedGeo) {
      params.set("lat", String(pickedGeo.lat));
      params.set("lng", String(pickedGeo.lng));
    } else {
      params.delete("lat");
      params.delete("lng");
    }
    if (mode === "monthly") {
      params.delete("until");
      params.delete("fromTime");
      params.delete("untilTime");
      if (dates.from) {
        params.set("from", dates.from);
        params.set("months", String(monthCount));
      } else {
        params.delete("from");
        params.delete("months");
      }
      return params;
    }
    params.delete("months");
    if (dates.from && dates.until) {
      params.set("from", dates.from);
      params.set("until", dates.until);
      if (times.from !== DEFAULT_TIME) params.set("fromTime", times.from);
      else params.delete("fromTime");
      if (times.until !== DEFAULT_TIME) params.set("untilTime", times.until);
      else params.delete("untilTime");
    } else {
      params.delete("from");
      params.delete("until");
      params.delete("fromTime");
      params.delete("untilTime");
    }
    return params;
  }

  function pick(s: GeocodeSuggestion) {
    setPlace(s.shortName);
    setGeo({ lat: s.lat, lng: s.lng });
    setSuggestions([]);
    setOpen(false);
    // Do NOT navigate here — wait for the user to click Search
  }

  function submit(event: React.FormEvent) {
    event.preventDefault();
    setOpen(false);
    pixelSearch(place.trim() || "Seattle");
    const params = buildParams(place, geo);
    const qs = params.toString();
    router.push(qs ? `/search?${qs}` : "/search");
  }

  // Close on outside click
  useEffect(() => {
    function handler(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener("mousedown", handler);
    return () => document.removeEventListener("mousedown", handler);
  }, []);

  function handleKeyDown(e: React.KeyboardEvent) {
    if (!open) return;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      setActiveIdx((i) => Math.min(i + 1, suggestions.length - 1));
    } else if (e.key === "ArrowUp") {
      e.preventDefault();
      setActiveIdx((i) => Math.max(i - 1, 0));
    } else if (e.key === "Enter" && activeIdx >= 0) {
      e.preventDefault();
      pick(suggestions[activeIdx]);
    } else if (e.key === "Escape") {
      setOpen(false);
    }
  }

  let noDateChips: Array<{ label: string; from: DateKey; until: DateKey }> | null = null;
  if (dateless && !dates.from && mode !== "monthly") {
    const today = todayKey();
    const tomorrow = addDays(today, 1);
    const dow = new Date(`${today}T12:00:00Z`).getUTCDay(); // 0=Sun..6=Sat
    const daysToFri = (5 - dow + 7) % 7 || 7; // 0 on Friday → use next Friday (7)
    const fri = addDays(today, daysToFri);
    noDateChips = [
      { label: "This weekend", from: fri, until: addDays(fri, 3) },
      { label: "A week", from: tomorrow, until: addDays(tomorrow, 7) },
      { label: "A month", from: tomorrow, until: addDays(tomorrow, 30) },
    ];
  }

  return (
    <form
      onSubmit={submit}
      role="search"
      className={cn(
        "flex flex-col gap-2 rounded-[24px] bg-white sm:flex-row sm:flex-wrap",
        size === "lg" ? "p-2.5" : "p-2",
        className
      )}
    >
      {showMonthsToggle && (
        <div role="radiogroup" aria-label="Trip length" className="flex gap-1 sm:basis-full">
          {(
            [
              { value: "daily", label: "Dates" },
              { value: "monthly", label: "Months" },
            ] as const
          ).map((option) => (
            <button
              key={option.value}
              type="button"
              role="radio"
              aria-checked={mode === option.value}
              onClick={() => {
                setMode(option.value);
                setDates((d) => ({ from: d.from }));
              }}
              className={cn(
                "h-9 rounded-[12px] px-4 text-[15px] font-semibold transition-colors active:scale-[0.97] active:opacity-75",
                mode === option.value ? "bg-ink text-white" : "text-ink hover:bg-board"
              )}
            >
              {option.label}
            </button>
          ))}
        </div>
      )}
      {noDateChips && (
        <div className="flex flex-wrap gap-1.5 sm:basis-full">
          {noDateChips.map((chip) => (
            <button
              key={chip.label}
              type="button"
              onClick={() => setDates({ from: chip.from, until: chip.until })}
              className="h-8 rounded-[10px] bg-board px-3 text-[13px] font-semibold text-ink transition-colors hover:bg-line"
            >
              {chip.label}
            </button>
          ))}
        </div>
      )}
      <div ref={containerRef} className="relative flex min-w-0 flex-col sm:flex-[2_1_220px]">
        <label className="flex flex-col gap-0.5 rounded-[16px] bg-board px-4 py-2.5 focus-within:ring-2 focus-within:ring-ink">
          <span className="text-[13px] font-semibold text-slate">Where</span>
          <div className="flex items-center gap-2">
            <input
              value={place}
              onChange={(e) => handleInput(e.target.value)}
              onKeyDown={handleKeyDown}
              onFocus={() => { if (suggestions.length > 0) setOpen(true); }}
              autoComplete="off"
              spellCheck={false}
              placeholder="SeaTac, Bellevue, Seattle"
              className="w-full min-w-0 bg-transparent text-base font-semibold outline-none placeholder:font-medium placeholder:text-quiet sm:text-[17px]"
            />
            {loading && (
              <span className="h-3.5 w-3.5 shrink-0 animate-spin rounded-full border-2 border-slate border-t-transparent" />
            )}
          </div>
        </label>

        {open && suggestions.length > 0 && (
          <ul
            role="listbox"
            className="absolute top-full z-50 mt-1.5 w-full overflow-hidden rounded-2xl border border-line bg-white shadow-lg"
          >
            {suggestions.map((s, i) => (
              <li
                key={`${s.lat},${s.lng}`}
                role="option"
                aria-selected={i === activeIdx}
                onMouseDown={(e) => { e.preventDefault(); pick(s); }}
                className={cn(
                  "flex cursor-pointer items-start gap-2.5 px-4 py-3 text-sm transition-colors",
                  i === activeIdx ? "bg-board" : "hover:bg-board"
                )}
              >
                <MapPin className="mt-0.5 h-3.5 w-3.5 shrink-0 text-slate" />
                <span className="min-w-0">
                  <span className="block font-semibold text-ink leading-snug">{s.shortName}</span>
                  <span className="block text-xs leading-snug text-slate line-clamp-1">{s.label}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {mode === "monthly" ? (
        <MonthlyDatesPicker
          from={dates.from}
          months={monthCount}
          onChange={(f, n) => {
            setDates({ from: f });
            setMonthCount(n);
          }}
          className="sm:order-last sm:basis-full"
        />
      ) : (
        <TripDatesPicker
          from={dates.from}
          until={dates.until}
          fromTime={times.from}
          untilTime={times.until}
          onChange={(f, u) => {
            setDates({ from: f, until: u });
            // If the pickup date changed, snap the time if it's now in the past.
            if (f) {
              const valid = validPickupTimes(f);
              if (valid.length > 0 && !valid.includes(times.from)) {
                setTimes((prev) => ({ ...prev, from: valid[0] }));
              }
            }
          }}
          onTimeChange={(ft, ut) => setTimes({ from: ft, until: ut })}
          timeOptions={(key) => key ? validPickupTimes(key) : OPEN_TIMES}
          note="Pickup & return: 8 AM – 11 PM"
          className={cn("sm:flex-[2_1_280px]", dateless && !dates.from && "ring-2 ring-ink rounded-[18px]")}
        />
      )}
      <button
        type="submit"
        className={cn(
          "flex flex-none items-center justify-center gap-2.5 rounded-[16px] bg-ink px-7 font-bold text-white transition-colors hover:bg-graphite active:scale-[0.98] active:opacity-80",
          size === "lg" ? "min-h-[56px] text-[17px] sm:min-h-16" : "min-h-[52px] text-base"
        )}
      >
        <Search className="size-5" strokeWidth={2} />
        Search
      </button>
    </form>
  );
}
