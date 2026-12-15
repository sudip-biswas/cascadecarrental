"use client";

import { useState } from "react";
import { Calendar } from "@/components/ui/calendar";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { CalendarDays } from "lucide-react";
import { DAYS_PER_MONTH } from "@/lib/pricing";
import { cn, formatDay, zonedInstant } from "@/lib/utils";
import { MONTH_OPTIONS, addDays, keyToLocalDate, localDateToKey, todayKey, type DateKey } from "./dates";

interface Props {
  from?: DateKey;
  months: number;
  onChange: (from: DateKey | undefined, months: number) => void;
  className?: string;
}

/** Stepper-style monthly picker: I want a car for N months, with ghost numbers and a computed date range. */
export function MonthlyDatesPicker({ from, months, onChange, className }: Props) {
  const [openCal, setOpenCal] = useState(false);
  const today = todayKey();
  const until = from ? addDays(from, months * DAYS_PER_MONTH) : undefined;

  function step(delta: number) {
    const idx = MONTH_OPTIONS.indexOf(months as (typeof MONTH_OPTIONS)[number]);
    const nextIdx = Math.min(MONTH_OPTIONS.length - 1, Math.max(0, idx + delta));
    const next = MONTH_OPTIONS[nextIdx];
    if (next !== months) onChange(from, next);
  }

  const monthIdx = MONTH_OPTIONS.indexOf(months as (typeof MONTH_OPTIONS)[number]);
  const prevMonth1 = MONTH_OPTIONS[monthIdx - 1];
  const prevMonth2 = MONTH_OPTIONS[monthIdx - 2];
  const nextMonth1 = MONTH_OPTIONS[monthIdx + 1];
  const nextMonth2 = MONTH_OPTIONS[monthIdx + 2];

  return (
    <div className={cn("flex w-full flex-col items-center gap-3 py-5", className)}>
      {/* Heading */}
      <p className="text-[13px] font-semibold uppercase tracking-widest text-slate">
        I want a car for
      </p>

      {/* Stepper row */}
      <div className="flex items-center gap-3">
        {/* Ghost numbers left */}
        <div className="flex items-baseline gap-1" aria-hidden>
          {prevMonth2 !== undefined ? (
            <span className="w-6 select-none text-center text-[26px] font-extrabold text-ink opacity-10">
              {prevMonth2}
            </span>
          ) : (
            <span className="w-6" />
          )}
          {prevMonth1 !== undefined ? (
            <span className="w-8 select-none text-center text-[38px] font-extrabold text-ink opacity-[0.22]">
              {prevMonth1}
            </span>
          ) : (
            <span className="w-8" />
          )}
        </div>

        {/* Minus button */}
        <button
          type="button"
          onClick={() => step(-1)}
          disabled={monthIdx <= 0}
          aria-label="Fewer months"
          className="flex size-11 items-center justify-center rounded-full border-2 border-line text-[22px] font-bold text-ink transition-colors hover:border-slate active:scale-95 disabled:cursor-not-allowed disabled:opacity-25"
        >
          −
        </button>

        {/* Current count — large and centered */}
        <span
          className="figures w-16 text-center text-[72px] font-extrabold leading-none"
          aria-live="polite"
          aria-label={`${months} ${months === 1 ? "month" : "months"}`}
        >
          {months}
        </span>

        {/* Plus button */}
        <button
          type="button"
          onClick={() => step(1)}
          disabled={monthIdx >= MONTH_OPTIONS.length - 1}
          aria-label="More months"
          className="flex size-11 items-center justify-center rounded-full border-2 border-line text-[22px] font-bold text-ink transition-colors hover:border-slate active:scale-95 disabled:cursor-not-allowed disabled:opacity-25"
        >
          +
        </button>

        {/* Ghost numbers right */}
        <div className="flex items-baseline gap-1" aria-hidden>
          {nextMonth1 !== undefined ? (
            <span className="w-8 select-none text-center text-[38px] font-extrabold text-ink opacity-[0.22]">
              {nextMonth1}
            </span>
          ) : (
            <span className="w-8" />
          )}
          {nextMonth2 !== undefined ? (
            <span className="w-6 select-none text-center text-[26px] font-extrabold text-ink opacity-10">
              {nextMonth2}
            </span>
          ) : (
            <span className="w-6" />
          )}
        </div>
      </div>

      {/* "month / months" label */}
      <p className="text-[16px] font-semibold">{months === 1 ? "month" : "months"}</p>

      {/* Date range: clickable start date + computed return date */}
      <div className="flex w-full max-w-xs gap-2">
        {/* Start — opens calendar */}
        <Popover open={openCal} onOpenChange={setOpenCal}>
          <PopoverTrigger asChild>
            <button
              type="button"
              className="group flex flex-1 flex-col rounded-[16px] bg-board px-4 py-2.5 text-left transition-colors hover:bg-line focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ink"
            >
              <span className="flex items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-slate">
                <CalendarDays className="size-3" />
                Start
              </span>
              <span className={cn("text-[15px] font-bold leading-snug", !from && "text-quiet")}>
                {from ? formatDay(zonedInstant(from)) : "Add date"}
              </span>
            </button>
          </PopoverTrigger>
          <PopoverContent align="center" className="w-auto p-2">
            <Calendar
              mode="single"
              selected={from ? keyToLocalDate(from) : undefined}
              onSelect={(date) => {
                onChange(date ? localDateToKey(date) : undefined, months);
                if (date) setOpenCal(false);
              }}
              defaultMonth={from ? keyToLocalDate(from) : undefined}
              disabled={(date) => localDateToKey(date) < today}
              className="p-1 [--cell-size:--spacing(10)]"
            />
          </PopoverContent>
        </Popover>

        {/* Return — computed, not interactive */}
        <div className="flex flex-1 flex-col rounded-[16px] bg-board px-4 py-2.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider text-slate">Return</span>
          <span className={cn("text-[15px] font-bold leading-snug", !until && "text-quiet")}>
            {until ? formatDay(zonedInstant(until)) : "—"}
          </span>
        </div>
      </div>
    </div>
  );
}
