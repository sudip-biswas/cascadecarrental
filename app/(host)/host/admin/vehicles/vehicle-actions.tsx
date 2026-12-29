"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";

/** Approve or un-approve a vehicle listing. */
export function VehicleApprove({ vehicleId, approved }: { vehicleId: string; approved: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function toggle() {
    setBusy(true);
    const res = await fetch(`/api/admin/vehicles/${vehicleId}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ approved: !approved }),
    });
    const data = await res.json().catch(() => ({}));
    setBusy(false);
    if (!res.ok) {
      toast.error(data.error ?? "Couldn't save. Try again.");
      return;
    }
    toast.success(!approved ? "Approved — host can now list it." : "Approval removed.");
    router.refresh();
  }

  return (
    <Button size="sm" variant={approved ? "secondary" : "default"} disabled={busy} onClick={toggle}>
      {approved ? "Un-approve" : "Approve"}
    </Button>
  );
}
