import Link from "next/link";
import { Car } from "lucide-react";
import { createAdminClient } from "@/lib/supabase/admin";
import { NO_INDEX, carPath } from "@/lib/site";
import { formatDateTime } from "@/lib/utils";
import { EmptyState, PageTitle, Tag, Tile } from "@/components/kit";
import { emailsFor, requireAdminPage } from "../_lib/admin";
import { FilterLinks } from "../_components/bits";
import { VehicleApprove } from "./vehicle-actions";

export const instant = false;
export const metadata = { title: "Vehicle approvals · Admin", ...NO_INDEX };

type VehicleRow = {
  id: string;
  year: number;
  make: string;
  model: string;
  location_name: string;
  host_id: string;
  status: string;
  approved_at: string | null;
  created_at: string;
  vehicle_images: { url: string }[];
};

export default async function AdminVehiclesPage({ searchParams }: PageProps<"/host/admin/vehicles">) {
  await requireAdminPage("/host/admin/vehicles");
  const filter = (await searchParams).filter === "approved" ? "approved" : "pending";

  const admin = createAdminClient();
  let query = admin
    .from("vehicles")
    .select("id, year, make, model, location_name, host_id, status, approved_at, created_at, vehicle_images(url)")
    .order("created_at", { ascending: false })
    .limit(100);

  if (filter === "pending") {
    query = query.is("approved_at", null);
  } else {
    query = query.not("approved_at", "is", null).neq("status", "suspended");
  }

  const { data } = await query;
  const vehicles = (data ?? []) as unknown as VehicleRow[];
  const emails = await emailsFor([...new Set(vehicles.map((v) => v.host_id))]);

  return (
    <div className="mx-auto flex w-full max-w-[1000px] flex-col gap-4">
      <PageTitle
        title="Vehicle approvals"
        lead="New listings wait here until approved. Approved cars can go live; pending ones stay unlisted."
      />
      <FilterLinks
        current={filter}
        options={[
          { value: "pending", label: `Pending (${filter === "pending" ? vehicles.length : "…"})`, href: "/host/admin/vehicles" },
          { value: "approved", label: "Approved", href: "/host/admin/vehicles?filter=approved" },
        ]}
      />

      {!vehicles.length ? (
        <EmptyState
          icon={<Car />}
          title={filter === "pending" ? "No listings pending review." : "No approved vehicles yet."}
          body={filter === "pending" ? "New host submissions will appear here." : undefined}
        />
      ) : (
        <Tile className="flex flex-col gap-1 p-2 sm:p-2">
          {vehicles.map((v) => {
            const cover = v.vehicle_images[0]?.url;
            return (
              <div key={v.id} className="flex flex-wrap items-start justify-between gap-3 rounded-[18px] px-3.5 py-3 odd:bg-board/60">
                <div className="flex min-w-0 flex-[1_1_360px] items-start gap-3">
                  {cover && (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={cover} alt="" className="h-16 w-24 shrink-0 rounded-[12px] object-cover" />
                  )}
                  <div className="flex min-w-0 flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <Link href={`/host/vehicles/${v.id}`} className="text-[17px] font-extrabold hover:underline">
                        {v.year} {v.make} {v.model}
                      </Link>
                      {v.status === "listed" && <Tag tone="mint">Listed</Tag>}
                      {v.status === "suspended" && <Tag tone="peach">Suspended</Tag>}
                    </div>
                    <span className="truncate text-[14px] text-slate">
                      {v.location_name} · submitted {formatDateTime(v.created_at)}
                    </span>
                    <span className="text-[14px] text-slate">
                      Host: <Link href={`/host/admin/users?q=${encodeURIComponent(emails[v.host_id] ?? v.host_id)}`} className="font-bold hover:text-cobalt">{emails[v.host_id] || v.host_id}</Link>
                      {v.approved_at && ` · approved ${formatDateTime(v.approved_at)}`}
                    </span>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <Link
                    href={carPath(v as Parameters<typeof carPath>[0])}
                    className="rounded-[10px] px-3 py-1.5 text-[14px] font-bold hover:bg-board"
                  >
                    Preview
                  </Link>
                  <VehicleApprove vehicleId={v.id} approved={!!v.approved_at} />
                </div>
              </div>
            );
          })}
        </Tile>
      )}
    </div>
  );
}
