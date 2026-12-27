"use client";
import { useEffect } from "react";
import { pixelViewContent } from "@/lib/pixel";

/** Fires Meta ViewContent + OpenAI contents_viewed once when a car page mounts. */
export function PixelViewContent({ vehicleId, vehicleName }: { vehicleId: string; vehicleName: string }) {
  useEffect(() => {
    pixelViewContent(vehicleId, vehicleName);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return null;
}
