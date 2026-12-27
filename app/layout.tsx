import type { Metadata, Viewport } from "next";
import { Geist, Manrope } from "next/font/google";
import Script from "next/script";
import "./globals.css";
import { Toaster } from "@/components/ui/sonner";
import { INDEXABLE, OPEN_GRAPH, SITE_NAME, SITE_URL } from "@/lib/site";
import { GADS_ID } from "@/lib/gtag";
import { META_PIXEL_ID, OPENAI_PIXEL_ID } from "@/lib/pixel";

const geist = Geist({
  variable: "--font-geist",
  subsets: ["latin"],
});

const manrope = Manrope({
  variable: "--font-manrope",
  subsets: ["latin"],
  weight: ["700", "800"],
});

const DESCRIPTION =
  "Rent cars from people around Seattle. See the full price up front, book in a few taps, and pick up from the host.";

export const metadata: Metadata = {
  metadataBase: new URL(SITE_URL),
  title: {
    default: "Cascade: rent a car from a local host in Seattle",
    template: "%s | Cascade",
  },
  description: DESCRIPTION,
  applicationName: SITE_NAME,
  openGraph: { ...OPEN_GRAPH, description: DESCRIPTION },
  twitter: { card: "summary_large_image" },
  robots: INDEXABLE ? undefined : { index: false, follow: false },
};

export const viewport: Viewport = {
  themeColor: "#f3f4f6",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${geist.variable} ${manrope.variable} h-full antialiased`}>
      <head>
        <Script id="gtm-head" strategy="afterInteractive">{`
          (function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
          new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
          j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
          'https://www.googletagmanager.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
          })(window,document,'script','dataLayer','GTM-NTVXF669');
        `}</Script>
        {/* Google Ads gtag.js — loads after hydration, non-blocking */}
        <Script src={`https://www.googletagmanager.com/gtag/js?id=${GADS_ID}`} strategy="afterInteractive" />
        <Script id="gtag-init" strategy="afterInteractive">{`
          window.dataLayer = window.dataLayer || [];
          function gtag(){dataLayer.push(arguments);}
          gtag('js', new Date());
          gtag('config', '${GADS_ID}');
        `}</Script>
        {/* Meta Pixel — base code fires PageView on every page */}
        <Script id="meta-pixel" strategy="afterInteractive">{`
          !function(f,b,e,v,n,t,s){if(f.fbq)return;n=f.fbq=function(){n.callMethod?
          n.callMethod.apply(n,arguments):n.queue.push(arguments)};if(!f._fbq)f._fbq=n;
          n.push=n;n.loaded=!0;n.version='2.0';n.queue=[];t=b.createElement(e);t.async=!0;
          t.src=v;s=b.getElementsByTagName(e)[0];s.parentNode.insertBefore(t,s)}(window,
          document,'script','https://connect.facebook.net/en_US/fbevents.js');
          fbq('init','${META_PIXEL_ID}');fbq('track','PageView');
        `}</Script>
        {/* OpenAI Ads Pixel — base code fires page_viewed on every page */}
        <Script id="openai-pixel" strategy="afterInteractive">{`
          (function(w,d,s,u){if(w.oaiq)return;var q=function(){q.q.push(arguments)};
          q.q=[];w.oaiq=q;var js=d.createElement(s);js.async=true;js.src=u;
          var f=d.getElementsByTagName(s)[0];f.parentNode.insertBefore(js,f);
          })(window,document,'script','https://bzrcdn.openai.com/sdk/oaiq.min.js');
          oaiq('init',{pixelId:'${OPENAI_PIXEL_ID}'});
          oaiq('measure','page_viewed',{type:'contents'});
        `}</Script>
        <Script src="https://t.contentsquare.net/uxa/507a3e86c185e.js" strategy="afterInteractive" />
        <script type="text/javascript" dangerouslySetInnerHTML={{ __html: `(function(c,l,a,r,i,t,y){
    c[a]=c[a]||function(){(c[a].q=c[a].q||[]).push(arguments)};
    t=l.createElement(r);t.async=1;t.src="https://www.clarity.ms/tag/"+i;
    y=l.getElementsByTagName(r)[0];y.parentNode.insertBefore(t,y);
})(window, document, "clarity", "script", "zh87fbzlfa");` }} />
      </head>
      <body className="min-h-full flex flex-col">
        <noscript>
          <iframe
            src="https://www.googletagmanager.com/ns.html?id=GTM-NTVXF669"
            height="0"
            width="0"
            style={{ display: "none", visibility: "hidden" }}
          />
        </noscript>
        {/* Meta Pixel noscript fallback */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <noscript><img height="1" width="1" style={{ display: "none" }} src={`https://www.facebook.com/tr?id=${META_PIXEL_ID}&ev=PageView&noscript=1`} alt="" /></noscript>
        {children}
        <Toaster position="top-center" />
      </body>
    </html>
  );
}
