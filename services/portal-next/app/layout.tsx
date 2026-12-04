import { Suspense } from "react";
import type { ReactNode } from "react";
import { Footer } from "@acme/design-system/components";
import "@acme/design-system/styles.css";

// The static shell: document, style sheet link and footer are prerendered at
// build time. Everything request-specific streams into the Suspense boundary.
// The design system's tokens and component styles are one hashed CSS file
// under `/_next/static/` (served from the build's asset list, README C-15).
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>
        <Suspense fallback={null}>{children}</Suspense>
        <Footer>Acme Payments merchant portal · fictional data · Chapter 3: a design system, WebGPU and a serverless API.</Footer>
      </body>
    </html>
  );
}
