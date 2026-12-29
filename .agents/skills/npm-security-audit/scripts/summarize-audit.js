#!/usr/bin/env node
"use strict";

const fs = require("fs");

const input = process.argv[2]
  ? fs.readFileSync(process.argv[2], "utf8")
  : fs.readFileSync(0, "utf8");

const audit = JSON.parse(input);
const counts = audit.metadata && audit.metadata.vulnerabilities;
if (counts) {
  console.log("METADATA:", JSON.stringify(counts));
}

const rank = { critical: 0, high: 1, moderate: 2, low: 3, info: 4 };
const vulns = Object.values(audit.vulnerabilities || {}).filter(
  (v) => Array.isArray(v.via) && v.via.some((x) => typeof x !== "string")
);

vulns.sort(
  (a, b) =>
    (rank[a.severity] ?? 9) - (rank[b.severity] ?? 9) ||
    a.name.localeCompare(b.name)
);

console.log(`\nROOT ADVISORIES (${vulns.length}):`);
for (const v of vulns) {
  const fix =
    v.fixAvailable === false
      ? "NO_FIX"
      : v.fixAvailable === true
        ? "NON_BREAKING"
        : `FIX:${v.fixAvailable.name}@${v.fixAvailable.version}${
            v.fixAvailable.isSemVerMajor ? " (MAJOR)" : ""
          }`;
  console.log(`\n- ${v.name} [${v.severity}] range=${v.range} -> ${fix}`);
  if (Array.isArray(v.nodes) && v.nodes.length) {
    console.log(`  nodes: ${v.nodes.join(", ")}`);
  }
  for (const ad of v.via) {
    if (typeof ad === "string") continue;
    console.log(`  - [${ad.severity}] ${ad.source} ${ad.title} (${ad.range})`);
  }
}
