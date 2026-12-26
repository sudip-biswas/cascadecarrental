"use client";

import { useRouter } from "next/navigation";

type VehicleOption = { id: string; make: string; model: string; year: number };

export function VehicleFilter({
  vehicles,
  selected,
  view,
}: {
  vehicles: VehicleOption[];
  selected: string | null;
  view: string;
}) {
  const router = useRouter();

  function onChange(vehicleId: string) {
    const params = new URLSearchParams({ show: view });
    if (vehicleId) params.set("vehicle", vehicleId);
    router.push(`/host/trips?${params.toString()}`);
  }

  return (
    <select
      value={selected ?? ""}
      onChange={(e) => onChange(e.target.value)}
      className="w-fit rounded-[12px] bg-white px-3.5 py-2.5 text-[15px] font-semibold shadow-none outline-none ring-0 hover:bg-board"
    >
      <option value="">All vehicles</option>
      {vehicles.map((v) => (
        <option key={v.id} value={v.id}>
          {v.year} {v.make} {v.model}
        </option>
      ))}
    </select>
  );
}
