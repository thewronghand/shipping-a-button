import type { ReactNode } from "react";

// Every element below is matched literally by tools/parity.ts (pageFigures):
// `<h1>`, `<h2>` and `<nav>` carry no attributes, the crumb and counter carry
// exactly their class, and the button's class is its first attribute. Adding
// an attribute here changes what parity extracts; it is a contract change.

export function Heading({ level, children }: { level: 1 | 2; children: ReactNode }) {
  return level === 1 ? <h1>{children}</h1> : <h2>{children}</h2>;
}

export function Crumb({ children }: { children: ReactNode }) {
  return <p className="crumb">{children}</p>;
}

export function Nav({ children }: { children: ReactNode }) {
  return <nav>{children}</nav>;
}

// FR-3. Only `class`, `href` and `download` are rendered, in that order:
// parity compares every attribute of the button.
export function Button({ href, download, children }: { href: string; download?: string; children: ReactNode }) {
  return <a className="button" href={href} download={download}>{children}</a>;
}

// FR-4's panel. Parity matches up to the first `</div>`, so the panel holds
// no nested `<div>`.
export function Counter({ children }: { children: ReactNode }) {
  return <div className="counter">{children}</div>;
}

export function Footer({ children }: { children: ReactNode }) {
  return <footer>{children}</footer>;
}
