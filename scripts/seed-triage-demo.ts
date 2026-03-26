import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";

import { buildDemoTriageSnapshot } from "@/lib/triage-demo-data";

async function main() {
  const outDir = path.join(process.cwd(), "public", "snapshots");
  const outPath = path.join(outDir, "triage-open-items.json");
  const snapshot = buildDemoTriageSnapshot();

  await mkdir(outDir, { recursive: true });
  await writeFile(outPath, JSON.stringify(snapshot, null, 2), "utf8");

  console.log(
    `[seed-triage-demo] Wrote demo triage snapshot ` +
    `(${snapshot.summary.totalItems} items, ${snapshot.filterOptions.labels.length} labels) to ${outPath}`,
  );
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
