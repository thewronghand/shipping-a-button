import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { assetReferences, buildIds, globalErrorChunk, pageFigures, turbopackModuleIds } from "./parity.ts";

const repository = new URL("../", import.meta.url);
const read = (path: string): string => readFileSync(new URL(path, repository), "utf8");

// Rewrites a baseline page the way React's streaming renderer delivers it:
// literal characters for entities, text separators, tbody, a self-closed
// meta, Chapter 2's footer and counts, and the figure tables moved to hidden
// segments at the end in a request-dependent order.
function streamed(html: string, order: "summary-first" | "daily-first"): string {
  const tables = [...html.matchAll(/<table>[\s\S]*?<\/table>\n/g)].map((match) => match[0]);
  let page = html.replaceAll("&rsaquo;", "›").replaceAll("&middot;", "·")
    .replace(/<h2>Settlement summary — /, "<h2>Settlement summary — <!-- -->")
    .replace(/pressed <strong>\d+<\/strong>/, "pressed <strong>1,234</strong>")
    .replace("Counted from the access log", "Counted from the event log")
    .replace(/Chapter 0: [^<]*/, "Chapter 3: a design system, WebGPU and a serverless API.")
    .replace(/<meta http-equiv="refresh" content="([^"]*)">/, '<meta http-equiv="refresh" content="$1"/>');
  const segments = tables.map((table, index) => {
    page = page.replace(table, `<!--$?--><template id="B:${index}"></template><!--/$-->`);
    return `<div hidden id="S:${index}">${table.replace("<table>\n", "<table><tbody>").replace("</table>", "</tbody></table>")}</div><script>$RC("B:${index}","S:${index}")</script>`;
  });
  if (order === "daily-first") segments.reverse();
  return page.replace("</body>", segments.join("") + "</body>");
}

test("baseline pages yield their figures, visible text and links", () => {
  const index = pageFigures(read("baseline/out/index.html"));
  assert.equal(index.title, "Acme Payments — Merchant Portal");
  assert.equal(index.merchants.length, 18);
  assert.deepEqual(index.merchants[0].slice(-1), ["m/M001/"]);
  const redirect = pageFigures(read("baseline/out/m/M001/index.html"));
  assert.deepEqual([redirect.refresh, redirect.continueLink], ["0; url=2026-09.html", "2026-09.html"]);
  const period = pageFigures(read("baseline/out/m/M001/2026-07.html"));
  assert.equal(period.summary.length, 1);
  assert.equal(period.daily.length, 31);
  assert.equal(period.crumb, "Willow Distribution › Willow Agency › M001 · fee rate 3.30%");
  assert.deepEqual(period.nav, { text: "Period: 2026-07 2026-082026-09 · all merchants", links: ["2026-08.html", "2026-09.html", "../../"] });
  assert.deepEqual(period.button, { class: "button", href: "2026-07.csv", download: "acme-statement-M001-2026-07.csv", text: "Download settlement statement (CSV)" });
  assert.equal(period.counter, "This button has been pressed N times for this merchant, N times in total. (Counted from the log at <CLOCK>.)");
});

test("streamed HTML with either boundary order equals the baseline; a changed figure does not", () => {
  for (const path of ["baseline/out/index.html", "baseline/out/m/M001/index.html", "baseline/out/m/M007/2026-08.html"]) {
    const html = read(path);
    for (const order of ["summary-first", "daily-first"] as const) assert.deepEqual(pageFigures(streamed(html, order)), pageFigures(html), `${path} ${order}`);
  }
  const html = read("baseline/out/m/M007/2026-08.html");
  const cell = /<td class="n">([\d,]+)<\/td><\/tr>\n<\/table>/.exec(html);
  assert.ok(cell);
  assert.notDeepEqual(pageFigures(streamed(html.replace(cell[0], cell[0].replace(cell[1], cell[1] + "1")), "summary-first")), pageFigures(html));
  assert.notDeepEqual(pageFigures(html.replace('href="../../"', 'href="../"')), pageFigures(html));
  assert.throws(() => pageFigures(html.replace("times in total", "presses in total")), /counter panel/);
});

test("hidden segments must be revealed into a placeholder, and document order counts", () => {
  const html = read("baseline/out/m/M007/2026-08.html");
  const page = streamed(html, "daily-first");
  assert.throws(() => pageFigures(page.replace(/<script>\$RC\("B:0","S:0"\)<\/script>/, "")), /S:0 is never revealed/);
  assert.throws(() => pageFigures(page.replace(/<div hidden id="S:1">/, '<div hidden id="S:9">')), /S:9 is never revealed/);
  assert.throws(() => pageFigures(page.replace('<template id="B:1"></template>', '<template id="B:1"></template><template id="B:7"></template>')), /B:7 never received/);
  // A segment revealed through $RS into a `P:` placeholder is placed too.
  const segment = page.replace('<template id="B:1"></template>', '<template id="P:5"></template>').replace('$RC("B:1","S:1")', '$RS("S:1","P:5")');
  assert.deepEqual(pageFigures(segment), pageFigures(html));
  // Swapping the two sections changes heading and header-row order.
  const [summary, daily] = ["<h2>Settlement summary", "<h2>Daily breakdown"].map((heading) => html.indexOf(heading));
  assert.ok(summary > 0 && daily > summary);
  const swapped = html.slice(0, summary) + html.slice(daily, html.indexOf("</table>", daily) + 9) + html.slice(summary, daily) + html.slice(html.indexOf("</table>", daily) + 9);
  assert.notDeepEqual(pageFigures(swapped), pageFigures(html));
});

test("any extra, hidden-only or missing visible text outside the extracted regions fails", () => {
  for (const path of ["baseline/out/index.html", "baseline/out/m/M001/index.html", "baseline/out/m/M007/2026-08.html"]) {
    const html = read(path);
    const reference = pageFigures(html);
    assert.ok(reference.visible.length > 0, path);
    // A stray paragraph, anywhere in the body, fails.
    assert.notDeepEqual(pageFigures(html.replace(/<h1>|<a href/, "<p>Maintenance tonight</p>$&")), reference, path);
    assert.notDeepEqual(pageFigures(html.replace(/<footer>|$/, "<p>x</p>$&")), reference, path);
    // Hidden content and the footer text do not count.
    assert.deepEqual(pageFigures(html.replace(/<h1>|<a href/, '<div hidden=""><p>staged</p></div>$&').replace(/<footer>[^<]*/, "<footer>Chapter 9")), reference, path);
  }
  const period = read("baseline/out/m/M007/2026-08.html");
  // Changed words fail as well.
  assert.notDeepEqual(pageFigures(period.replace(/(<p class="crumb">[^<]*)/, "$1 extra")), pageFigures(period));
  assert.notDeepEqual(pageFigures(period.replace("Download settlement statement (CSV)", "Download statement (CSV)")), pageFigures(period));
});

test("only the boolean hidden attribute hides text, and text after </body> is visible", () => {
  for (const path of ["baseline/out/index.html", "baseline/out/m/M007/2026-08.html"]) {
    const html = read(path);
    const reference = pageFigures(html);
    const before = (insert: string): string => html.replace("<h1>", insert + "<h1>");
    for (const stray of ['<div aria-hidden="true">Maintenance tonight</div>', '<div class="sr-hidden">Maintenance tonight</div>', '<p class="a hidden b">Maintenance tonight</p>']) {
      assert.notDeepEqual(pageFigures(before(stray)), reference, `${path}: ${stray}`);
    }
    assert.notDeepEqual(pageFigures(html.replace("</body>", "</body><p>Maintenance tonight</p>")), reference, `${path}: after </body>`);
    assert.notDeepEqual(pageFigures(html.replace("</html>", "</html>Maintenance tonight")), reference, `${path}: after </html>`);
    // Genuinely hidden content stays excluded, in any element and spelling.
    for (const hidden of ['<p hidden>Maintenance tonight</p>', '<div hidden="">Maintenance <div>tonight</div></div>', '<section data-x="1" HIDDEN="hidden"><p>Maintenance tonight</p></section>', '<input hidden value="x">']) {
      assert.deepEqual(pageFigures(before(hidden)), reference, `${path}: ${hidden}`);
    }
  }
});

test("assetReferences finds every /_next/static path a page names, once, without escapes or quotes", () => {
  const html = '<link rel="preload" as="script" href="/_next/static/chunks/0uyl-6artxdov.js"/><script src="/_next/static/chunks/turbopack-2lihmh2pdnr2x.js" async=""></script>'
    + '<script>self.__next_f.push([1,"2:I[\\"/_next/static/chunks/3-tnfsmfboyis.js\\"]"])</script><script src="/_next/static/chunks/0uyl-6artxdov.js" async=""></script>'
    + "<p>/_next/data/x.json</p>";
  assert.deepEqual(assetReferences(html), ["/_next/static/chunks/0uyl-6artxdov.js", "/_next/static/chunks/3-tnfsmfboyis.js", "/_next/static/chunks/turbopack-2lihmh2pdnr2x.js"]);
  assert.deepEqual(assetReferences("<p>no runtime</p>"), []);
});

test("buildIds reads the build ID from the escaped RSC payload only", () => {
  const html = '<script>self.__next_f.push([1,"0:{\\"P\\":null,\\"b\\":\\"ftUrYlTpdDv8flVw8Yxkc\\",\\"c\\":[]}"])</script>'
    + '<script>self.__next_f.push([1,"7,0:{\\"q\\":\\"\\",\\"b\\":\\"ftUrYlTpdDv8flVw8Yxkc\\"}"])</script><p>"b":"notAnIdFromText"</p>';
  assert.deepEqual(buildIds(html), ["ftUrYlTpdDv8flVw8Yxkc"]);
  assert.deepEqual(buildIds("<p>none</p>"), []);
});

test("the unreferenced _global-error chunk is recognised by content, and nothing else is", () => {
  const chunk = (body: string): string => `(()=>{"use strict";(globalThis.TURBOPACK||(globalThis.TURBOPACK=[])).push(["object"==typeof document?document.currentScript:void 0,${body}]);})();`;
  const router = 'throw Error("invariant expected layout router to be mounted")';
  const page = chunk(`5721,a=>{let d="Bar chart of daily payout"},28298,(a,b,c)=>{${router}},15783,(a,b,c)=>{}`);
  const globalError = chunk(`28298,(a,b,c)=>{${router}},15783,(a,b,c)=>{}`);
  assert.deepEqual(turbopackModuleIds(page), ["15783", "28298", "5721"]);
  assert.equal(globalErrorChunk(globalError, [page]), true);
  // A module no referenced chunk registers is new output, not the duplicate.
  assert.equal(globalErrorChunk(chunk(`28298,(a,b,c)=>{${router}},99999,(a,b,c)=>{}`), [page]), false);
  // Without Next's router client components, or outside Turbopack's format.
  assert.equal(globalErrorChunk(chunk("15783,(a,b,c)=>{}"), [page]), false);
  assert.equal(globalErrorChunk(`console.log(1);${router}`, [page]), false);
});
