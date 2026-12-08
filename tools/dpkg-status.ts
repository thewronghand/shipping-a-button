// button-worker's /var/lib/dpkg/status (Chapter 4, S-05): the base image's
// status with the entries `dpkg --install` writes for the packages whose files
// //services/button-worker:packages_layer holds, so dpkg-query and image
// scanners see them installed, as in Chapter 3's apt-installed image.
//
// An entry is the package's control fields in dpkg's own field order, with
// `Status: install ok installed` and the MD5 sums of its conffiles; dpkg writes
// the entries sorted by package name.
// Usage: node dpkg-status.ts <base status> <out> <package dir>...
// Each package dir holds control/ (the .deb's control.tar) and data/ (at least
// the conffiles listed in control/conffiles).
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// lib/dpkg/parse.c `fieldinfos`: dpkg writes known fields in this order, then
// the others in the order the control file has them.
const ORDER = [
  "Package", "Essential", "Protected", "Status", "Priority", "Section", "Installed-Size", "Origin",
  "Maintainer", "Bugs", "Architecture", "Multi-Arch", "Source", "Version", "Config-Version",
  "Replaces", "Provides", "Depends", "Pre-Depends", "Recommends", "Suggests", "Breaks",
  "Conflicts", "Enhances", "Conffiles", "Filename", "Size", "MD5sum", "MSDOS-Filename",
  "Description", "Triggers-Pending", "Triggers-Awaited",
];

type Field = { name: string; value: string };

// One RFC 822 style paragraph; a value keeps its continuation lines.
function fields(paragraph: string): Field[] {
  const result: Field[] = [];
  for (const line of paragraph.split("\n")) {
    if (line === "") continue;
    const last = result.at(-1);
    if (/^[ \t]/.test(line)) {
      if (!last) throw new Error(`dpkg-status: continuation without a field: ${line}`);
      last.value += `\n${line}`;
      continue;
    }
    const colon = line.indexOf(":");
    if (colon < 1) throw new Error(`dpkg-status: not a field: ${line}`);
    result.push({ name: line.slice(0, colon), value: line.slice(colon + 1).replace(/^ /, "") });
  }
  return result;
}

function entry(dir: string): { name: string; text: string } {
  const control = fields(readFileSync(join(dir, "control", "control"), "utf8"));
  const name = control.find((field) => field.name === "Package")?.value;
  if (!name) throw new Error(`dpkg-status: ${dir} has no Package field`);
  const all: Field[] = [...control, { name: "Status", value: "install ok installed" }];
  const conffilesFile = join(dir, "control", "conffiles");
  if (existsSync(conffilesFile)) {
    const sums = readFileSync(conffilesFile, "utf8").split("\n").filter((line) => line !== "").map((path) => {
      const md5 = createHash("md5").update(readFileSync(join(dir, "data", path))).digest("hex");
      return `\n ${path} ${md5}`;
    });
    all.push({ name: "Conffiles", value: sums.join("") });
  }
  const known = ORDER.flatMap((fieldName) => all.filter((field) => field.name === fieldName));
  const others = all.filter((field) => !ORDER.includes(field.name));
  const text = [...known, ...others].map((field) => `${field.name}:${field.value.startsWith("\n") ? "" : " "}${field.value}\n`).join("");
  return { name, text };
}

const [base, out, ...packages] = process.argv.slice(2);
if (!base || !out || packages.length === 0) throw new Error("Usage: dpkg-status.ts <base status> <out> <package dir>...");

const entries = readFileSync(base, "utf8").split("\n\n").filter((paragraph) => paragraph.trim() !== "").map((paragraph) => {
  const name = /^Package: (.*)$/m.exec(paragraph)?.[1];
  if (!name) throw new Error("dpkg-status: base entry without a Package field");
  return { name, text: `${paragraph.replace(/\n*$/, "")}\n` };
});
for (const dir of packages) {
  const added = entry(dir);
  if (entries.some((existing) => existing.name === added.name)) throw new Error(`dpkg-status: ${added.name} is already in the base status`);
  entries.push(added);
}
entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
writeFileSync(out, entries.map((e) => `${e.text}\n`).join(""));
