import { execFile } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

import { buildTriageSnapshotFromOpenItemsFile } from "@/lib/triage";
import type { DailyFile, DailyReviewRecord, OpenItemsFile } from "@/lib/daily-types";
import { loadRoster } from "@/lib/roster";

const execFileAsync = promisify(execFile);

async function git(args: string[]) {
  const { stdout } = await execFileAsync("git", args, {
    cwd: process.cwd(),
    maxBuffer: 20 * 1024 * 1024,
  });
  return stdout;
}

function parsePositiveInt(value: string | undefined, fallback: number) {
  const parsed = Number(value ?? "");
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

async function readGitJson<T>(gitPath: string): Promise<T> {
  const content = await git(["show", `origin/data:${gitPath}`]);
  return JSON.parse(content) as T;
}

async function listDailyFilesFromDataBranch() {
  const output = await git(["ls-tree", "-r", "--name-only", "origin/data"]);
  return output
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => /^public\/daily\/\d{4}-\d{2}-\d{2}\.json$/.test(line))
    .sort();
}

async function writeJson(filePath: string, value: unknown) {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, JSON.stringify(value, null, 2), "utf8");
}

async function main() {
  const days = parsePositiveInt(process.env.REAL_DEMO_DAYS, 7);
  const shouldFetch = process.env.SEED_REAL_DEMO_FETCH !== "0";

  if (shouldFetch) {
    console.log("[seed-real-demo] Fetching latest refs from origin...");
    try {
      await git(["fetch", "origin", "--prune"]);
    } catch (error) {
      console.warn(
        `[seed-real-demo] Fetch failed, falling back to existing local origin/data ref: ` +
        `${error instanceof Error ? error.message : error}`,
      );
    }
  } else {
    console.log("[seed-real-demo] Using existing local origin/data ref (SEED_REAL_DEMO_FETCH=0).");
  }

  const dailyFiles = await listDailyFilesFromDataBranch();
  if (dailyFiles.length === 0) {
    throw new Error("[seed-real-demo] No public/daily/*.json files found on origin/data.");
  }

  const selectedDailyFiles = dailyFiles.slice(-days);
  const firstDate = selectedDailyFiles[0]?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "unknown";
  const lastDate = selectedDailyFiles.at(-1)?.match(/\d{4}-\d{2}-\d{2}/)?.[0] ?? "unknown";

  const [openItemsFile, dailyFilesContent, snapshot7d, snapshot30d, snapshot90d, meta, roster] = await Promise.all([
    readGitJson<OpenItemsFile>("public/open-items.json"),
    Promise.all(selectedDailyFiles.map((file) => readGitJson<DailyFile>(file))),
    readGitJson<unknown>("public/snapshots/7d.json"),
    readGitJson<unknown>("public/snapshots/30d.json"),
    readGitJson<unknown>("public/snapshots/90d.json"),
    readGitJson<unknown>("public/snapshots/meta.json"),
    loadRoster(),
  ]);

  const reviewRecords: DailyReviewRecord[] = dailyFilesContent.flatMap((file) =>
    file.records.filter((record): record is DailyReviewRecord => record.type === "review"),
  );
  const triageSnapshot = buildTriageSnapshotFromOpenItemsFile(openItemsFile, reviewRecords, roster);

  await Promise.all([
    writeJson(path.join(process.cwd(), ".data", "snapshots", "7d.json"), snapshot7d),
    writeJson(path.join(process.cwd(), ".data", "snapshots", "30d.json"), snapshot30d),
    writeJson(path.join(process.cwd(), ".data", "snapshots", "90d.json"), snapshot90d),
    writeJson(path.join(process.cwd(), "public", "snapshots", "7d.json"), snapshot7d),
    writeJson(path.join(process.cwd(), "public", "snapshots", "30d.json"), snapshot30d),
    writeJson(path.join(process.cwd(), "public", "snapshots", "90d.json"), snapshot90d),
    writeJson(path.join(process.cwd(), "public", "snapshots", "meta.json"), meta),
    writeJson(path.join(process.cwd(), "public", "snapshots", "triage-open-items.json"), triageSnapshot),
    writeJson(path.join(process.cwd(), "_data", "public", "open-items.json"), openItemsFile),
    ...dailyFilesContent.map((file) =>
      writeJson(path.join(process.cwd(), "_data", "public", "daily", `${file.date}.json`), file),
    ),
    writeJson(path.join(process.cwd(), "_data", "public", "snapshots", "7d.json"), snapshot7d),
    writeJson(path.join(process.cwd(), "_data", "public", "snapshots", "30d.json"), snapshot30d),
    writeJson(path.join(process.cwd(), "_data", "public", "snapshots", "90d.json"), snapshot90d),
    writeJson(path.join(process.cwd(), "_data", "public", "snapshots", "meta.json"), meta),
  ]);

  console.log(
    `[seed-real-demo] Seeded real demo data from origin/data for ${selectedDailyFiles.length} day(s) ` +
    `(${firstDate} .. ${lastDate}).`,
  );
  console.log(
    `[seed-real-demo] Wrote triage snapshot with ${triageSnapshot.summary.totalItems} open items and ` +
    `${reviewRecords.length} review records available for review-decision rollups.`,
  );
  console.log("[seed-real-demo] Updated .data/snapshots, public/snapshots, and _data/public for local testing.");
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
