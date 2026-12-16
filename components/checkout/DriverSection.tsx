"use client";

import Link from "next/link";
import { IdCard } from "lucide-react";
import { YOUNG_DRIVER_AGE } from "@/lib/pricing";
import { formatPrice } from "@/lib/utils";
import { Button } from "@/components/ui/button";
import { Notice, Section } from "./parts";
import type { DriverCheck } from "./rules";

/** Age and license rules for this car. Only shows when there's something to do or know. */
export function DriverSection({
  check,
  licenseRequired,
}: {
  check: DriverCheck;
  licenseRequired: boolean;
}) {
  if (!licenseRequired && check.ok && check.youngDriverDailyCents === 0) return null;

  return (
    <Section icon={<IdCard />} iconTone="bg-peach" title="Driver">
      {licenseRequired && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-board p-4">
          <span className="text-[15px]">Verify your driver&apos;s license before you book.</span>
          <Button asChild size="sm">
            <Link href="/profile">Verify on your profile</Link>
          </Button>
        </div>
      )}

      {!check.ok && check.reason === "too_young" && <Notice>{check.message}</Notice>}

      {check.ok && check.youngDriverDailyCents > 0 && (
        <Notice tone="peach">
          You&apos;re under {YOUNG_DRIVER_AGE}, so this car adds a young driver fee of{" "}
          {formatPrice(check.youngDriverDailyCents)}/day.
        </Notice>
      )}
    </Section>
  );
}
