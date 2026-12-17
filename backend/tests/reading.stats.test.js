import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import prisma from "../src/config/database.js";
import { resolveAppTimezone } from "../src/config/env.js";
import {
  formatDateString,
  calculateReadingStreak,
  calculateWeekDays,
  getUserReadingStats,
  logUserReadingActivity,
  updateUserDailyGoal,
} from "../src/features/reading/reading.stats.service.js";
import { importReadingStats } from "../scripts/import-reading-stats.js";

describe("Reading Streak & Daily Goal — PostgreSQL Statistics Engine", () => {
  describe("Streak Calculation Logic", () => {
    it("returns 0 streak for empty activity", () => {
      assert.equal(calculateReadingStreak({}, "2026-10-25"), 0);
    });

    it("returns 1 streak when reading only on today", () => {
      const records = { "2026-10-25": 15 };
      assert.equal(calculateReadingStreak(records, "2026-10-25"), 1);
    });

    it("calculates 5 consecutive reading days", () => {
      const records = {
        "2026-10-21": 20,
        "2026-10-22": 35,
        "2026-10-23": 10,
        "2026-10-24": 50,
        "2026-10-25": 12,
      };
      assert.equal(calculateReadingStreak(records, "2026-10-25"), 5);
    });

    it("preserves previous streak during current day if user read yesterday", () => {
      const records = {
        "2026-10-21": 20,
        "2026-10-22": 35,
        "2026-10-23": 10,
        "2026-10-24": 50,
        "2026-10-25": 12,
      };
      assert.equal(calculateReadingStreak(records, "2026-10-26"), 5);
    });

    it("breaks streak when a full day is missed without reading", () => {
      const records = {
        "2026-10-21": 20,
        "2026-10-22": 35,
        "2026-10-23": 10,
        "2026-10-24": 50,
        "2026-10-25": 12,
      };
      assert.equal(calculateReadingStreak(records, "2026-10-27"), 0);
    });

    it("resets streak to 1 day after a missed day when user reads again", () => {
      const records = {
        "2026-10-21": 20,
        "2026-10-22": 35,
        "2026-10-27": 15,
      };
      assert.equal(calculateReadingStreak(records, "2026-10-27"), 1);
    });

    it("ignores days with 0 minutes as invalid reading activity", () => {
      const records = {
        "2026-10-24": 0,
        "2026-10-25": 10,
      };
      assert.equal(calculateReadingStreak(records, "2026-10-25"), 1);
    });
  });

  describe("Weekdays Calculation", () => {
    it("generates 7 days from Monday to Sunday for any calendar week", () => {
      const week = calculateWeekDays(
        new Date("2026-10-25T12:00:00Z"),
        { "2026-10-25": 20 },
        "UTC"
      );
      assert.equal(week.length, 7);
      assert.deepEqual(
        week.map((w) => w.day),
        ["M", "T", "W", "T", "F", "S", "S"]
      );
    });

    it("correctly identifies today and completed days", () => {
      const ref = new Date("2026-10-25T12:00:00Z"); // Sunday
      const week = calculateWeekDays(
        ref,
        {
          "2026-10-19": 10, // Monday
          "2026-10-21": 25, // Wednesday
          "2026-10-25": 15, // Sunday
        },
        "UTC"
      );

      assert.equal(week[0].day, "M");
      assert.equal(week[0].completed, true);
      assert.equal(week[0].minutes, 10);

      assert.equal(week[1].day, "T");
      assert.equal(week[1].completed, false);
      assert.equal(week[1].minutes, 0);

      assert.equal(week[2].day, "W");
      assert.equal(week[2].completed, true);

      assert.equal(week[6].day, "S");
      assert.equal(week[6].isToday, true);
      assert.equal(week[6].completed, true);
    });
  });

  describe("APP_TIMEZONE Day Boundary Behavior", () => {
    it("validates APP_TIMEZONE allowing empty or valid IANA names and rejecting invalid ones", () => {
      assert.equal(resolveAppTimezone(undefined), "");
      assert.equal(resolveAppTimezone(""), "");
      assert.equal(resolveAppTimezone("Asia/Kolkata"), "Asia/Kolkata");
      assert.throws(() => resolveAppTimezone("Invalid/Zone_XYZ"), /Invalid APP_TIMEZONE/);
    });

    it("shifts midnight boundary cleanly between UTC and Asia/Kolkata (UTC+5:30)", () => {
      // 2026-12-20 19:00 UTC == 2026-12-21 00:30 IST (crossed midnight in India!)
      const utcSundayNight = new Date("2026-12-20T19:00:00.000Z");

      assert.equal(formatDateString(utcSundayNight, "UTC"), "2026-12-20");
      assert.equal(formatDateString(utcSundayNight, "Asia/Kolkata"), "2026-12-21");

      // Explicit YYYY-MM-DD strings stay pinned to their calendar day regardless of timezone
      assert.equal(formatDateString("2026-12-20", "America/New_York"), "2026-12-20");

      const records = { "2026-12-20": 15, "2026-12-21": 5 };
      const utcWeek = calculateWeekDays(utcSundayNight, records, "UTC");
      const istWeek = calculateWeekDays(utcSundayNight, records, "Asia/Kolkata");

      // In UTC it's still Sunday Dec 20 (slot 6)
      assert.equal(utcWeek[6].date, "2026-12-20");
      assert.equal(utcWeek[6].isToday, true);

      // In IST it's already Monday Dec 21 (slot 0 of new week!)
      assert.equal(istWeek[0].date, "2026-12-21");
      assert.equal(istWeek[0].isToday, true);
      assert.equal(istWeek[0].minutes, 5);
    });
  });

  describe("PostgreSQL User Reading Stats, Concurrency & Idempotent Import", () => {
    let testUserId;

    before(async () => {
      const uniqueSuffix = `${Date.now()}-${crypto.randomBytes(4).toString("hex")}`;
      const user = await prisma.user.create({
        data: {
          name: "Reading Stats Test User",
          email: `stats-test-${uniqueSuffix}@example.com`,
          passwordHash: "hashed-test-password",
        },
      });
      testUserId = user.id;
    });

    after(async () => {
      try {
        if (testUserId) {
          await prisma.user.delete({ where: { id: testUserId } });
        }
      } finally {
        await prisma.$disconnect();
      }
    });

    it("returns default values for a brand new user", async () => {
      const stats = await getUserReadingStats(testUserId);
      assert.equal(stats.userId, testUserId);
      assert.equal(stats.todayMinutes, 0);
      assert.equal(stats.goalMinutes, 50);
      assert.equal(stats.goalPercentage, 0);
      assert.equal(stats.streak, 0);
      assert.equal(stats.weekDays.length, 7);
    });

    it("accumulates multiple reading sessions on the same day across documents", async () => {
      const s1 = await logUserReadingActivity(testUserId, { documentId: 101, minutes: 10 });
      assert.equal(s1.todayMinutes, 10);
      assert.equal(s1.goalPercentage, 20);
      assert.equal(s1.streak, 1);

      const s2 = await logUserReadingActivity(testUserId, { documentId: 202, minutes: 15 });
      assert.equal(s2.todayMinutes, 25);
      assert.equal(s2.goalPercentage, 50);

      const s3 = await logUserReadingActivity(testUserId, { documentId: 101, minutes: 5 });
      assert.equal(s3.todayMinutes, 30);
      assert.equal(s3.goalPercentage, 60);
    });

    it("handles concurrent log-activity calls atomically without losing minutes", async () => {
      const beforeStats = await getUserReadingStats(testUserId);
      const startMinutes = beforeStats.todayMinutes;

      await Promise.all([
        logUserReadingActivity(testUserId, { documentId: 101, minutes: 4 }),
        logUserReadingActivity(testUserId, { documentId: 102, minutes: 5 }),
        logUserReadingActivity(testUserId, { documentId: 103, minutes: 6 }),
      ]);

      const afterStats = await getUserReadingStats(testUserId);
      assert.equal(afterStats.todayMinutes, startMinutes + 15);
    });

    it("clamps progress to 100% when reading exceeds daily goal while preserving actual minutes", async () => {
      const s = await logUserReadingActivity(testUserId, { documentId: 101, minutes: 20 });
      // 30 + 15 (concurrent) + 20 = 65 > 50 goal
      assert.equal(s.todayMinutes, 65);
      assert.equal(s.goalMinutes, 50);
      assert.equal(s.goalPercentage, 100);
    });

    it("updates daily goal and recalculates percentage accurately", async () => {
      const updated = await updateUserDailyGoal(testUserId, 100);
      assert.equal(updated.goalMinutes, 100);
      assert.equal(updated.todayMinutes, 65);
      assert.equal(updated.goalPercentage, 65);
    });

    it("imports JSON stats idempotently via Prisma and skips missing users without deleting files", async () => {
      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "readable-stats-import-"));
      const validFile = path.join(tempDir, `user_${testUserId}.json`);
      const missingUserFile = path.join(tempDir, "user_987654321.json");
      const logs = [];
      const mockLogger = { log: (msg) => logs.push(msg) };

      try {
        fs.writeFileSync(
          validFile,
          JSON.stringify({
            userId: testUserId,
            dailyGoalMinutes: 80,
            dailyRecords: {
              "2026-10-10": 12,
              "2026-10-11": 25,
            },
          })
        );
        fs.writeFileSync(
          missingUserFile,
          JSON.stringify({
            userId: 987654321,
            dailyGoalMinutes: 40,
            dailyRecords: { "2026-10-10": 10 },
          })
        );

        const firstRun = await importReadingStats({
          statsDir: tempDir,
          db: prisma,
          logger: mockLogger,
        });
        assert.equal(firstRun.filesScanned, 2);
        assert.equal(firstRun.usersImported, 1);
        assert.equal(firstRun.usersSkipped, 1);
        assert.ok(logs.some((line) => line.includes("Skipped user_987654321.json: user does not exist")));

        // Run a second time: must NOT double minutes!
        const secondRun = await importReadingStats({
          statsDir: tempDir,
          db: prisma,
          logger: mockLogger,
        });
        assert.equal(secondRun.usersImported, 1);

        const statsAfter = await getUserReadingStats(testUserId);
        assert.equal(statsAfter.goalMinutes, 80);
        assert.equal(statsAfter.dailyRecords["2026-10-10"], 12);
        assert.equal(statsAfter.dailyRecords["2026-10-11"], 25);

        // JSON files must remain intact on disk
        assert.equal(fs.existsSync(validFile), true);
        assert.equal(fs.existsSync(missingUserFile), true);
      } finally {
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    });
  });
});
