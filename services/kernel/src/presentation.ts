// Presentation constants shared by every HTML renderer since Chapter 1.
// The style sheet and hover-beacon script are byte-for-byte Chapter 1's.
export const style = `body { font-family: Georgia, "Times New Roman", serif; max-width: 860px; margin: 2em auto; padding: 0 1em; color: #111; background: #fdfcf8; }
h1 { font-size: 1.6em; margin-bottom: 0; }
.crumb { color: #666; margin-top: .2em; }
table { border-collapse: collapse; width: 100%; margin: 1em 0; }
th, td { border: 1px solid #999; padding: .3em .6em; }
th { background: #eee; text-align: left; }
td.n { text-align: right; font-family: "Courier New", monospace; }
nav a { margin-right: .8em; }
.button { display: inline-block; padding: .6em 1.2em; background: #003399; color: #fff; text-decoration: none; border: 2px outset #6699ff; font-weight: bold; }
.counter { border: 1px dashed #999; padding: .6em 1em; margin: 1em 0; background: #fffbe6; }
footer { color: #888; font-size: .85em; margin-top: 3em; }
`;

// Inner text of Chapter 1's `<script>` element (pages.ts `beaconScript`).
export const beaconSource = `
(() => {
  const merchant = /^\\/m\\/(M\\d{3})(?:\\/|$)/.exec(location.pathname);
  const match = /^\\/m\\/(M\\d{3})\\/(\\d{4}-\\d{2})\\.html$/.exec(location.pathname);
  const context = { ...(merchant ? { merchant_id: merchant[1] } : {}), ...(match ? { period: match[2] } : {}) };
  const button = document.querySelector('.button');
  if (button) button.addEventListener('mouseenter', () => navigator.sendBeacon('/i/button-hovered',
    new Blob([JSON.stringify(context)], { type: 'application/json' })));
})();
`;
export const beaconScript = `<script>${beaconSource}</script>\n`;

// Money stays BigInt; the separator is inserted into its decimal text.
export const commify = (value: number | bigint): string => String(value).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
export const percent = (bp: number): string => `${(bp - bp % 100) / 100}.${String(bp % 100).padStart(2, "0")}`;
