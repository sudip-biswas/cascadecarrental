/**
 * Meta (Facebook) Pixel + OpenAI Ads Pixel helpers.
 *
 * Both pixels are loaded via inline <Script> tags in app/layout.tsx.
 * Call these helpers at the same event points as the GA4/Google Ads events.
 */

export const META_PIXEL_ID = "1164370819839566";
export const OPENAI_PIXEL_ID = "FvhGAwukd7atGsNeZmFux5";

// Let TypeScript know fbq and oaiq exist on window after the scripts load.
declare global {
  interface Window {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    fbq: (...args: any[]) => void;
    _fbq: unknown;
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    oaiq: (...args: any[]) => void;
  }
}

function fb(...args: unknown[]) {
  if (typeof window === "undefined" || typeof window.fbq !== "function") return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window.fbq as (...a: any[]) => void)(...args);
}

function ai(...args: unknown[]) {
  if (typeof window === "undefined" || typeof window.oaiq !== "function") return;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  (window.oaiq as (...a: any[]) => void)(...args);
}

/** Fire when a car listing page loads (mirrors GA4 view_item). */
export function pixelViewContent(vehicleId: string, vehicleName: string) {
  fb("track", "ViewContent", {
    content_ids: [vehicleId],
    content_type: "product",
    content_name: vehicleName,
  });
  ai("measure", "contents_viewed", {
    type: "contents",
    contents: [{ id: vehicleId, name: vehicleName }],
  });
}

/** Fire when the search form is submitted (mirrors GA4 search). */
export function pixelSearch(query: string) {
  fb("track", "Search", { search_string: query });
  // OpenAI has no standard Search event; page_viewed is the closest proxy.
  ai("measure", "page_viewed", {
    type: "contents",
    contents: [{ id: "search", name: `Search: ${query}` }],
  });
}

/** Fire when the user clicks Book (mirrors GA4 begin_checkout). */
export function pixelInitiateCheckout(value: number) {
  fb("track", "InitiateCheckout", { value, currency: "USD" });
  ai("measure", "checkout_started", { type: "contents", value, currency: "USD" });
}

/** Fire once per booking (mirrors GA4 purchase / Google Ads conversion). */
export function pixelPurchase(value: number, transactionId: string) {
  fb("track", "Purchase", { value, currency: "USD" });
  ai("measure", "order_created", { type: "contents", value, currency: "USD" }, { event_id: transactionId });
}
