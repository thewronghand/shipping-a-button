import { Suspense } from "react";
import type { ReactNode } from "react";
import { style } from "@acme/kernel/presentation";

// The static shell: document, style sheet and footer are prerendered at build
// time. Everything request-specific streams into the Suspense boundary.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <head>
        <style dangerouslySetInnerHTML={{ __html: "\n" + style }} />
      </head>
      <body>
        <Suspense fallback={null}>{children}</Suspense>
        <footer>Acme Payments merchant portal · fictional data · Chapter 2: Next.js, streaming and an edge runtime.</footer>
      </body>
    </html>
  );
}
