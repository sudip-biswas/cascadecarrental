"use client";

import { useState } from "react";
import { HOST_SHARE } from "@/lib/pricing";
import { TYPE_LABELS, VEHICLE_TYPES } from "@/components/listing-wizard/data";
import { cn, formatPrice } from "@/lib/utils";

interface Props {
  /** Median daily rate in cents per vehicle type, only types with listed cars. */
  rates: Partial<Record<string, number>>;
}

function roughEarnings(cents: number): string {
  return formatPrice(Math.round(cents / 100) * 100);
}

export function EarningsCalculator({ rates }: Props) {
  const types = VEHICLE_TYPES.filter((t) => (rates[t] ?? 0) > 0);
  const [type, setType] = useState<string>(types[0] ?? "sedan");
  const [days, setDays] = useState(12);

  const dailyCents = rates[type] ?? 0;
  const monthly = Math.round(dailyCents * days * HOST_SHARE);
  const annual = monthly * 12;

  return (
    <div className="flex flex-col gap-6">
      {/* Type chips */}
      <div className="flex flex-col gap-2.5">
        <span className="text-[13px] font-semibold uppercase tracking-wider text-slate">What kind of car?</span>
        <div className="flex flex-wrap gap-2">
          {types.map((t) => (
            <button
              key={t}
              type="button"
              onClick={() => setType(t)}
              className={cn(
                "rounded-[12px] px-4 py-2 text-[15px] font-semibold transition-colors active:scale-[0.97]",
                type === t ? "bg-ink text-white" : "bg-board text-ink hover:bg-line"
              )}
            >
              {TYPE_LABELS[t as keyof typeof TYPE_LABELS] ?? t}
            </button>
          ))}
        </div>
      </div>

      {/* Days slider */}
      <div className="flex flex-col gap-2">
        <div className="flex items-baseline justify-between gap-3">
          <span className="text-[13px] font-semibold uppercase tracking-wider text-slate">Days booked per month</span>
          <span className="figures text-[22px] font-extrabold">
            {days}
            <span className="text-sm font-medium text-slate"> days</span>
          </span>
        </div>
        <input
          type="range"
          min={1}
          max={30}
          value={days}
          onChange={(e) => setDays(Number(e.target.value))}
          className="w-full accent-ink"
          aria-label="Days booked per month"
        />
        <div className="flex justify-between text-[12px] text-quiet">
          <span>1 day</span>
          <span>30 days</span>
        </div>
      </div>

      {/* Main output */}
      <div className="grid grid-cols-2 gap-3">
        <div className="flex flex-col gap-1 rounded-[22px] bg-mint px-5 py-4 text-mint-ink">
          <span className="text-[13px] font-semibold">Monthly earnings</span>
          <span className="figures text-[32px] font-extrabold leading-none">{roughEarnings(monthly)}</span>
        </div>
        <div className="flex flex-col gap-1 rounded-[22px] bg-sky px-5 py-4 text-sky-ink">
          <span className="text-[13px] font-semibold">Yearly earnings</span>
          <span className="figures text-[32px] font-extrabold leading-none">{roughEarnings(annual)}</span>
        </div>
      </div>

      {/* Scaling strip */}
      <div className="grid grid-cols-3 gap-2">
        {[1, 3, 5].map((n) => (
          <div key={n} className="flex flex-col gap-0.5 rounded-[18px] bg-white px-4 py-3">
            <span className="text-[13px] font-semibold text-slate">
              {n} {n === 1 ? "car" : "cars"}
            </span>
            <span className="figures text-[18px] font-extrabold">
              {roughEarnings(monthly * n)}
              <span className="text-[13px] font-medium text-slate">/mo</span>
            </span>
          </div>
        ))}
      </div>

      <p className="text-[13px] leading-snug text-quiet">
        Estimate based on current Cascade listing rates. Your actual earnings depend on your car, your price, and your availability.
      </p>
    </div>
  );
}
