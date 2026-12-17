// One-time idempotent import script: migrates backend/data/reading_stats/user_<id>.json
// into PostgreSQL (UserReadingGoal & DailyReadingActivity) using Prisma.
// Does NOT delete JSON files, skips missing users cleanly, and uses max() instead of increment
// so running twice never doubles minutes.
//
// Usage (inside backend/):
//   node scripts/import-reading-stats.js

import "dotenv/config";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_STATS_DIR = path.resolve(__dirname, "../data/reading_stats");
const USER_FILE_REGEX = /^user_(\d+)\.json$/;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

/**
 * Imports user_<id>.json reading stats files from statsDir into PostgreSQL via Prisma.
 * Never logs personal user fields (emails, names, etc.) — prints only filenames and counts.
 *
 * @param {Object} [options]
 * @param {string} [options.statsDir]
 * @param {import("@prisma/client").PrismaClient} [options.db]
 * @param {{ log: Function, warn?: Function }} [options.logger]
 */
export async function importReadingStats(options = {}) {
  const statsDir = options.statsDir || DEFAULT_STATS_DIR;
  const logger = options.logger || console;
  const db =
    options.db || (await import("../src/config/database.js")).default;

  const summary = {
    filesScanned: 0,
    usersImported: 0,
    usersSkipped: 0,
    goalsUpserted: 0,
    daysUpserted: 0,
  };

  if (!fs.existsSync(statsDir)) {
    logger.log(`Stats directory not found: ${statsDir}`);
    return summary;
  }

  const entries = fs
    .readdirSync(statsDir, { withFileTypes: true })
    .filter((e) => e.isFile() && USER_FILE_REGEX.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name));

  summary.filesScanned = entries.length;

  for (const entry of entries) {
    const match = entry.name.match(USER_FILE_REGEX);
    const userId = Number.parseInt(match[1], 10);
    const fullPath = path.join(statsDir, entry.name);

    let parsed;
    try {
      parsed = JSON.parse(fs.readFileSync(fullPath, "utf8"));
    } catch {
      summary.usersSkipped += 1;
      logger.log(`Skipped ${entry.name}: invalid JSON`);
      continue;
    }

    const existingUser = await db.user.findUnique({
      where: { id: userId },
      select: { id: true },
    });

    if (!existingUser) {
      summary.usersSkipped += 1;
      logger.log(`Skipped ${entry.name}: user does not exist`);
      continue;
    }

    const rawGoal = Number(parsed?.dailyGoalMinutes);
    if (Number.isInteger(rawGoal) && rawGoal >= 5) {
      await db.userReadingGoal.upsert({
        where: { userId },
        create: { userId, dailyGoalMinutes: rawGoal },
        update: { dailyGoalMinutes: rawGoal },
      });
      summary.goalsUpserted += 1;
    }

    const dailyRecords =
      parsed?.dailyRecords && typeof parsed.dailyRecords === "object"
        ? parsed.dailyRecords
        : {};

    let userDaysCount = 0;
    for (const [date, rawMinutes] of Object.entries(dailyRecords)) {
      if (!YMD_REGEX.test(date)) continue;
      const jsonMinutes = Math.round(Number(rawMinutes));
      if (!Number.isFinite(jsonMinutes) || jsonMinutes <= 0) continue;

      const existingDay = await db.dailyReadingActivity.findUnique({
        where: { userId_date: { userId, date } },
        select: { minutes: true },
      });

      const targetMinutes = Math.max(existingDay?.minutes ?? 0, jsonMinutes);
      await db.dailyReadingActivity.upsert({
        where: { userId_date: { userId, date } },
        create: { userId, date, minutes: targetMinutes },
        update: { minutes: targetMinutes },
      });

      summary.daysUpserted += 1;
      userDaysCount += 1;
    }

    summary.usersImported += 1;
    logger.log(`Imported ${entry.name}: ${userDaysCount} day record(s)`);
  }

  logger.log(
    `Import complete — files: ${summary.filesScanned}, imported: ${summary.usersImported}, skipped: ${summary.usersSkipped}, goals: ${summary.goalsUpserted}, days: ${summary.daysUpserted}`
  );

  return summary;
}

const isMainModule =
  process.argv[1] && path.resolve(process.argv[1]) === __filename;

if (isMainModule) {
  const { default: prisma } = await import("../src/config/database.js");
  try {
    await importReadingStats({ db: prisma });
  } finally {
    await prisma.$disconnect();
  }
}
