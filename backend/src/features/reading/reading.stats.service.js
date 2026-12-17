/**
 * reading.stats.service.js
 *
 * PostgreSQL/Prisma persistence and calculation engine for user reading streaks,
 * daily goals, and weekday reading activity (replaces ephemeral disk JSON files).
 */

import prisma from "../../config/database.js";
import { config } from "../../config/env.js";
import { ValidationError } from "../../shared/utils/errors.js";

export const DEFAULT_DAILY_GOAL_MINUTES = 50;
const YMD_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const formatLocalCalendarParts = (d) => {
  const year = d.getFullYear();
  const month = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
};

/**
 * Formats a Date (or date string) to YYYY-MM-DD.
 * - If input is already a calendar "YYYY-MM-DD" string, preserves it directly.
 * - If timeZone (from APP_TIMEZONE) is provided, formats in that IANA timezone.
 * - Otherwise preserves server local date behavior.
 *
 * @param {Date | string} [date]
 * @param {string} [timeZone]
 * @returns {string}
 */
export const formatDateString = (
  date = new Date(),
  timeZone = config.appTimezone
) => {
  if (typeof date === "string" && YMD_REGEX.test(date.trim())) {
    return date.trim();
  }

  const d = date instanceof Date ? new Date(date.getTime()) : new Date(date);
  if (Number.isNaN(d.getTime())) {
    throw new ValidationError("Invalid date format.");
  }

  const tz = typeof timeZone === "string" ? timeZone.trim() : "";
  if (tz) {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: tz,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(d);

    const year = parts.find((p) => p.type === "year")?.value;
    const month = parts.find((p) => p.type === "month")?.value;
    const day = parts.find((p) => p.type === "day")?.value;

    if (year && month && day) {
      return `${year}-${month}-${day}`;
    }
  }

  return formatLocalCalendarParts(d);
};

/**
 * Safely parses date string YYYY-MM-DD into a local calendar Date object.
 *
 * @param {string} dateStr
 * @returns {Date}
 */
export const parseDateString = (dateStr) => {
  const [year, month, day] = String(dateStr).split("-").map(Number);
  return new Date(year, month - 1, day);
};

/**
 * Calculates consecutive reading streak.
 * A day counts as a reading day if minutes >= 1.
 *
 * @param {Record<string, number>} dailyRecords
 * @param {string} [todayStr]
 * @returns {number}
 */
export const calculateReadingStreak = (
  dailyRecords = {},
  todayStr = formatDateString()
) => {
  if (!dailyRecords || typeof dailyRecords !== "object") {
    return 0;
  }

  const todayMinutes = Number(dailyRecords[todayStr]) || 0;
  const todayDate = parseDateString(todayStr);

  let checkDate;
  if (todayMinutes >= 1) {
    checkDate = new Date(todayDate);
  } else {
    const yesterday = new Date(todayDate);
    yesterday.setDate(yesterday.getDate() - 1);
    const yesterdayStr = formatLocalCalendarParts(yesterday);
    const yesterdayMinutes = Number(dailyRecords[yesterdayStr]) || 0;

    if (yesterdayMinutes >= 1) {
      checkDate = yesterday;
    } else {
      return 0;
    }
  }

  let streak = 0;
  const cursor = new Date(checkDate);

  while (true) {
    const curStr = formatLocalCalendarParts(cursor);
    const minutes = Number(dailyRecords[curStr]) || 0;
    if (minutes >= 1) {
      streak += 1;
      cursor.setDate(cursor.getDate() - 1);
    } else {
      break;
    }
  }

  return streak;
};

/**
 * Generates 7 weekday objects for the current calendar week (Monday to Sunday),
 * anchored to APP_TIMEZONE when configured so UTC servers never drift past IST midnight.
 *
 * @param {Date} [referenceDate]
 * @param {Record<string, number>} [dailyRecords]
 * @param {string} [timeZone]
 */
export const calculateWeekDays = (
  referenceDate = new Date(),
  dailyRecords = {},
  timeZone = config.appTimezone
) => {
  const todayStr = formatDateString(referenceDate, timeZone);
  const todayCal = parseDateString(todayStr);
  const dayOfWeek = todayCal.getDay(); // 0 = Sun, 1 = Mon ... 6 = Sat
  const mondayOffset = (dayOfWeek + 6) % 7;

  const monday = new Date(todayCal);
  monday.setDate(todayCal.getDate() - mondayOffset);
  monday.setHours(0, 0, 0, 0);

  const dayLabels = ["M", "T", "W", "T", "F", "S", "S"];
  const week = [];

  for (let i = 0; i < 7; i += 1) {
    const current = new Date(monday);
    current.setDate(monday.getDate() + i);
    const dateStr = formatLocalCalendarParts(current);
    const minutes = Number(dailyRecords[dateStr]) || 0;

    week.push({
      day: dayLabels[i],
      date: dateStr,
      minutes,
      completed: minutes >= 1,
      isToday: dateStr === todayStr,
    });
  }

  return week;
};

/**
 * Builds the public ReadingStats API payload from DB goal and activity rows.
 */
function buildReadingStatsResponse({
  userId,
  dailyGoalMinutes,
  dailyRecords,
  now = new Date(),
  timeZone = config.appTimezone,
}) {
  const todayStr = formatDateString(now, timeZone);
  const todayMinutes = Number(dailyRecords[todayStr]) || 0;
  const goalMinutes = Number(dailyGoalMinutes) || DEFAULT_DAILY_GOAL_MINUTES;
  const goalPercentage = Math.min(
    100,
    Math.round((todayMinutes / goalMinutes) * 100) || 0
  );
  const streak = calculateReadingStreak(dailyRecords, todayStr);
  const weekDays = calculateWeekDays(now, dailyRecords, timeZone);

  return {
    userId,
    todayMinutes,
    goalMinutes,
    goalPercentage,
    streak,
    dailyRecords,
    weekDays,
  };
}

/**
 * Get aggregated reading stats for the authenticated user from PostgreSQL.
 *
 * @param {number} userId
 * @param {{ db?: typeof prisma, now?: Date, timeZone?: string }} [options]
 */
export const getUserReadingStats = async (userId, options = {}) => {
  const db = options.db || prisma;
  const now = options.now || new Date();
  const timeZone = options.timeZone ?? config.appTimezone;

  const [goalRow, activityRows] = await Promise.all([
    db.userReadingGoal.findUnique({
      where: { userId },
      select: { dailyGoalMinutes: true },
    }),
    db.dailyReadingActivity.findMany({
      where: { userId },
      orderBy: { date: "asc" },
      select: { date: true, minutes: true },
    }),
  ]);

  const dailyRecords = {};
  for (const row of activityRows) {
    dailyRecords[row.date] = row.minutes;
  }

  return buildReadingStatsResponse({
    userId,
    dailyGoalMinutes: goalRow?.dailyGoalMinutes ?? DEFAULT_DAILY_GOAL_MINUTES,
    dailyRecords,
    now,
    timeZone,
  });
};

/**
 * Atomically logs reading activity minutes for a user on a target calendar date.
 * Uses PostgreSQL ON CONFLICT DO UPDATE (increment) so concurrent log-activity calls never race.
 *
 * @param {number} userId
 * @param {{ documentId?: number | string, minutes?: number, date?: Date | string }} payload
 * @param {{ db?: typeof prisma, now?: Date, timeZone?: string }} [options]
 */
export const logUserReadingActivity = async (
  userId,
  { minutes = 1, date } = {},
  options = {}
) => {
  const db = options.db || prisma;
  const now = options.now || new Date();
  const timeZone = options.timeZone ?? config.appTimezone;

  const mins = Math.max(1, Math.round(Number(minutes) || 1));
  const targetDateStr = date
    ? formatDateString(date, timeZone)
    : formatDateString(now, timeZone);

  await db.dailyReadingActivity.upsert({
    where: {
      userId_date: { userId, date: targetDateStr },
    },
    create: {
      userId,
      date: targetDateStr,
      minutes: mins,
    },
    update: {
      minutes: { increment: mins },
    },
  });

  return getUserReadingStats(userId, { db, now, timeZone });
};

/**
 * Updates daily reading goal for the authenticated user via atomic upsert.
 *
 * @param {number} userId
 * @param {number} goalMinutes
 * @param {{ db?: typeof prisma, now?: Date, timeZone?: string }} [options]
 */
export const updateUserDailyGoal = async (
  userId,
  goalMinutes,
  options = {}
) => {
  const db = options.db || prisma;
  const goal = Number(goalMinutes);
  if (isNaN(goal) || goal < 5 || !Number.isInteger(goal)) {
    throw new ValidationError(
      "Daily reading goal must be an integer >= 5 minutes."
    );
  }

  await db.userReadingGoal.upsert({
    where: { userId },
    create: { userId, dailyGoalMinutes: goal },
    update: { dailyGoalMinutes: goal },
  });

  return getUserReadingStats(userId, options);
};
