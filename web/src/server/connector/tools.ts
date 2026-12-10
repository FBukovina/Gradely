import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import {
  buildSubjectAbsenceRisks,
  normalizeAbsenceThreshold,
  overallStudyAverage,
  parseMarkValue,
  pragueDateString,
  prepareSubjectCalculation,
  shiftIsoDays,
  simulateSubjectGrade,
  subjectAverage,
  sumAbsenceDays,
} from "../../shared/schoolMath.ts";
import {
  absenceTermFor,
  estimateAbsencesPerSubject,
  type UnassignedAbsenceDay,
} from "../../shared/absenceFallback.ts";
import type {
  AbsenceSnapshot,
  HomeworkItem,
  MarkItem,
  ScheduledDay,
  ScheduledLesson,
  SubjectInfo,
  SubjectMarks,
  TimetableWeek,
  UserProfile,
} from "../../shared/types.ts";
import { ProviderReauthRequiredError, type SchoolProviderProxy } from "../schoolClient.ts";
import type { StoredWebSession } from "../store.ts";

export interface ConnectorToolContext {
  session: StoredWebSession;
  proxy: SchoolProviderProxy;
  now: () => Date;
}

const SERVER_INSTRUCTIONS = [
  "Gradey shows one Czech student's own school data from Bakaláři: marks, timetable, absence and homework.",
  "Czech marks run from 1 (best) to 5 (worst), so a lower average is better. A mark can carry + or −, and each mark has a weight (usually 1–10); subject averages are weighted.",
  "Every tool only reads. Nothing can be changed in the school system from here.",
  "Dates are YYYY-MM-DD in the Europe/Prague time zone. Subject names come from the school, usually in Czech.",
  "Start with get_overview, then use the other tools for details. Answer in the language the student writes in.",
].join(" ");

const READ_ONLY = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
} as const;

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
  .describe("A date as YYYY-MM-DD");

export function createGradeyMcpServer(ctx: ConnectorToolContext): McpServer {
  const server = new McpServer(
    { name: "gradey", title: "Gradey", version: "1.0.0" },
    { instructions: SERVER_INSTRUCTIONS },
  );

  server.registerTool(
    "get_overview",
    {
      title: "School overview",
      description:
        "Start here. The student's name, class and school, the overall average, every subject's average, the lessons of today or the next school day this week, homework due in the next 7 days, and subjects close to the absence limit.",
      annotations: { title: "School overview", ...READ_ONLY },
    },
    () =>
      run(async () => {
        const now = ctx.now();
        const today = pragueDateString(now);
        const overview = await ctx.proxy.fetchOverview(ctx.session, now);
        const subjects = overview.marks.subjects;
        const nextDay = overview.timetable ? nextSchoolDay(overview.timetable, today) : null;
        const dueSoonUntil = shiftIsoDays(today, 7);
        let perSubject: SubjectAbsence = {
          source: "unavailable",
          snapshot: overview.absences,
          unassignedDays: [],
          missingWeeks: [],
        };
        try {
          perSubject = await subjectAbsence(ctx, overview.absences, now, subjects.map((s) => s.subjectInfo));
        } catch (error) {
          if (error instanceof ProviderReauthRequiredError) throw error;
          console.error("[gradey-connector] absence estimate failed:", error instanceof Error ? error.message : error);
        }
        const absenceRisks = buildSubjectAbsenceRisks(perSubject.snapshot).filter(
          (row) => row.level === "watch" || row.level === "high" || row.level === "overLimit",
        );
        return {
          today,
          student: studentSummary(overview.user, ctx.session),
          overallAverage: round(overallStudyAverage(subjects)),
          subjects: subjects.map((subject) => {
            const latest = sortedMarks(subject.marks)[0];
            return {
              subject: subject.subjectInfo.name,
              abbreviation: subject.subjectInfo.abbrev,
              average: round(subjectAverage(subject)),
              markCount: subject.marks.length,
              latestMark: latest ? { mark: latest.markText, date: day(latest.markDate) } : null,
            };
          }),
          nextSchoolDay: nextDay
            ? {
                date: nextDay.date,
                isToday: nextDay.isToday,
                lessons: nextDay.lessons.map(lessonSummary),
              }
            : null,
          homeworkDueSoon: overview.homeworks.homeworks
            .filter((hw) => !hw.isDone && !hw.isClosed && hw.dueOn && day(hw.dueOn)! >= today && day(hw.dueOn)! <= dueSoonUntil)
            .sort(byDue)
            .map(homeworkSummary),
          absenceWarnings: absenceRisks.map((row) => ({
            subject: row.subjectName,
            missedPercent: round(row.percentage, 1),
            limitPercent: row.threshold,
            level: row.level,
            lessonsLeftBeforeLimit: row.missesUntilLimit,
          })),
          ...(perSubject.source === "timetable"
            ? {
                absenceWarningsNote:
                  "Estimated from the timetable: this school doesn't publish absence per subject. get_absence explains how.",
              }
            : {}),
          unavailableSections: Object.keys(overview.partialErrors),
        };
      }),
  );

  server.registerTool(
    "get_marks",
    {
      title: "Marks",
      description:
        "All marks this school year per subject, newest first, with each subject's average. Pass a subject name or abbreviation to get just that subject.",
      inputSchema: {
        subject: z
          .string()
          .max(80)
          .optional()
          .describe("Subject name or abbreviation, for example 'Matematika' or 'M'"),
      },
      annotations: { title: "Marks", ...READ_ONLY },
    },
    ({ subject }) =>
      run(async () => {
        const marks = await ctx.proxy.fetchMarks(ctx.session, ctx.now());
        const subjects = subject ? matchSubjects(marks.subjects, subject) : marks.subjects;
        if (subject && subjects.length === 0) {
          throw new ToolInputError(
            `No subject matches "${subject}". Subjects: ${marks.subjects.map((s) => s.subjectInfo.name).join(", ")}`,
          );
        }
        return {
          overallAverage: round(overallStudyAverage(marks.subjects)),
          subjects: subjects.map((item) => ({
            subject: item.subjectInfo.name,
            abbreviation: item.subjectInfo.abbrev,
            average: round(subjectAverage(item)),
            officialAverage: item.averageText,
            pointsOnly: item.pointsOnly || undefined,
            temporaryMark: item.temporaryMark || undefined,
            note: item.subjectNote || undefined,
            marks: sortedMarks(item.marks).map(markSummary),
          })),
        };
      }),
  );

  server.registerTool(
    "simulate_marks",
    {
      title: "What-if marks",
      description:
        "Estimates a subject's average after one or more hypothetical new marks. Use it for questions like 'what do I need to keep a 2'; try several marks and compare.",
      inputSchema: {
        subject: z.string().min(1).max(80).describe("Subject name or abbreviation"),
        marks: z
          .array(
            z.object({
              mark: z
                .string()
                .regex(/^[1-5][+-]?$/, "A mark from 1 to 5, optionally with + or -")
                .describe("For example '1', '2-' or '3+'"),
              weight: z.number().int().min(1).max(10).optional().describe("Weight 1–10, default 1"),
            }),
          )
          .min(1)
          .max(10)
          .describe("The hypothetical new marks"),
      },
      annotations: { title: "What-if marks", ...READ_ONLY },
    },
    ({ subject, marks }) =>
      run(async () => {
        const snapshot = await ctx.proxy.fetchMarks(ctx.session, ctx.now());
        const matches = matchSubjects(snapshot.subjects, subject);
        if (matches.length !== 1) {
          throw new ToolInputError(
            matches.length === 0
              ? `No subject matches "${subject}". Subjects: ${snapshot.subjects.map((s) => s.subjectInfo.name).join(", ")}`
              : `"${subject}" matches several subjects: ${matches.map((s) => s.subjectInfo.name).join(", ")}. Use the full name.`,
          );
        }
        const target = matches[0]!;
        let prepared = prepareSubjectCalculation(target);
        if (!prepared.canSimulate) {
          throw new ToolInputError(`${target.subjectInfo.name} is graded in points, so it has no average to simulate.`);
        }
        const baseline = prepared.calculatedAverage ?? prepared.officialAverage;
        let estimated: number | null = baseline;
        for (const item of marks) {
          const weight = item.weight ?? 1;
          const result = simulateSubjectGrade(prepared, item.mark, weight);
          const value = parseMarkValue(item.mark);
          if (!result || value == null) throw new ToolInputError(`"${item.mark}" is not a mark Gradey can count.`);
          estimated = result.estimatedAverage;
          prepared = {
            ...prepared,
            weightedSum: prepared.weightedSum + value * weight,
            totalWeight: prepared.totalWeight + weight,
            calculatedAverage: result.estimatedAverage,
          };
        }
        return {
          subject: target.subjectInfo.name,
          currentAverage: round(baseline),
          officialAverage: target.averageText,
          hypotheticalMarks: marks.map((item) => ({ mark: item.mark, weight: item.weight ?? 1 })),
          estimatedAverage: round(estimated),
          change: baseline != null && estimated != null ? round(estimated - baseline) : null,
          note: "An estimate from the marks Gradey can see; the school's own average can round differently.",
        };
      }),
  );

  server.registerTool(
    "get_timetable",
    {
      title: "Timetable",
      description:
        "The timetable of one week with substitutions and cancellations. Give any date in the week you want; the default is this week. Use kind 'permanent' for the regular timetable without changes.",
      inputSchema: {
        date: isoDate.optional(),
        kind: z.enum(["actual", "permanent"]).optional().describe("Default 'actual'"),
      },
      annotations: { title: "Timetable", ...READ_ONLY },
    },
    ({ date, kind }) =>
      run(async () => {
        const now = ctx.now();
        const week = await ctx.proxy.fetchTimetable(
          ctx.session,
          date ?? pragueDateString(now),
          kind === "permanent" ? "permanent" : "weekly",
          now,
        );
        return {
          weekStart: week.weekStart,
          kind: kind === "permanent" ? "permanent" : "actual",
          days: week.days.map((entry) => ({
            date: entry.date,
            dayOfWeek: entry.dayOfWeek,
            dayType: entry.dayType,
            description: entry.dayDescription || undefined,
            lessons: entry.lessons.map(lessonSummary),
          })),
        };
      }),
  );

  server.registerTool(
    "get_absence",
    {
      title: "Absence",
      description:
        "Absence this school year: totals, each subject's missed share against the school's limit with how many more lessons can be missed, and the most recent days with absence. When the school doesn't publish absence per subject, the subjects are estimated from this semester's timetable, as in the Gradey app.",
      annotations: { title: "Absence", ...READ_ONLY },
    },
    () =>
      run(async () => {
        const now = ctx.now();
        const absences = await ctx.proxy.fetchAbsences(ctx.session, now);
        return absenceSummary(absences, await subjectAbsence(ctx, absences, now));
      }),
  );

  server.registerTool(
    "get_homework",
    {
      title: "Homework",
      description:
        "Homework assigned in Bakaláři. By default the unfinished ones from two weeks ago to six weeks ahead, soonest due first.",
      inputSchema: {
        from: isoDate.optional().describe("First due date to include, YYYY-MM-DD"),
        to: isoDate.optional().describe("Last due date to include, YYYY-MM-DD"),
        includeDone: z.boolean().optional().describe("Also list homework marked as done"),
      },
      annotations: { title: "Homework", ...READ_ONLY },
    },
    ({ from, to, includeDone }) =>
      run(async () => {
        const now = ctx.now();
        const today = pragueDateString(now);
        const rangeFrom = from ?? shiftIsoDays(today, -14);
        const rangeTo = to ?? shiftIsoDays(today, 45);
        if (rangeTo < rangeFrom) throw new ToolInputError("'to' is before 'from'.");
        const snapshot = await ctx.proxy.fetchHomeworks(ctx.session, rangeFrom, rangeTo, now);
        return {
          from: rangeFrom,
          to: rangeTo,
          homework: snapshot.homeworks
            .filter((hw) => includeDone || (!hw.isDone && !hw.isClosed))
            .sort(byDue)
            .map(homeworkSummary),
        };
      }),
  );

  return server;
}

// MARK: - Results

class ToolInputError extends Error {}

async function run(work: () => Promise<Record<string, unknown>>): Promise<CallToolResult> {
  try {
    const data = await work();
    return {
      content: [{ type: "text", text: JSON.stringify(data) }],
      structuredContent: data,
    };
  } catch (error) {
    let message = "Gradey could not reach the school's Bakaláři server. Try again in a moment.";
    if (error instanceof ToolInputError) {
      message = error.message;
    } else if (error instanceof ProviderReauthRequiredError) {
      message =
        "Gradey lost access to this school account. Connect Gradey again and approve it in the Gradey app.";
    } else {
      console.error("[gradey-connector] tool failed:", error instanceof Error ? error.message : error);
    }
    return { content: [{ type: "text", text: message }], isError: true };
  }
}

// MARK: - Shaping

function round(value: number | null | undefined, digits = 2): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function day(value: string | null | undefined): string | null {
  return value ? value.slice(0, 10) : null;
}

function studentSummary(user: UserProfile | null, session: StoredWebSession) {
  return {
    name: user?.fullName ?? session.studentName,
    class: user?.userClass?.name ?? user?.userClass?.abbrev ?? session.className,
    school: user?.schoolName ?? session.schoolName,
    studyYear: user?.studyYear ?? null,
  };
}

function sortedMarks(marks: MarkItem[]): MarkItem[] {
  return [...marks].sort((a, b) => (b.markDate ?? "").localeCompare(a.markDate ?? ""));
}

function markSummary(mark: MarkItem) {
  return {
    date: day(mark.markDate),
    mark: mark.markText,
    weight: mark.weight,
    caption: mark.caption || undefined,
    theme: mark.theme || undefined,
    type: mark.typeNote || mark.type || undefined,
    points: mark.isPoints ? mark.pointsText ?? mark.markText : undefined,
    isNew: mark.isNew || undefined,
  };
}

function lessonSummary(lesson: ScheduledLesson) {
  return {
    hour: lesson.hour.caption,
    start: lesson.hour.beginTime || undefined,
    end: lesson.hour.endTime || undefined,
    subject: lesson.subjectName ?? lesson.subjectAbbrev ?? undefined,
    teacher: lesson.teacherName ?? undefined,
    room: lesson.roomAbbrev ?? lesson.roomName ?? undefined,
    groups: lesson.groups.length > 0 ? lesson.groups : undefined,
    theme: lesson.theme || undefined,
    change:
      lesson.changeKind === "none"
        ? undefined
        : { kind: lesson.changeKind, description: lesson.change?.description ?? undefined },
    hasHomework: lesson.hasHomework || undefined,
  };
}

function nextSchoolDay(week: TimetableWeek, today: string): ScheduledDay | null {
  return (
    week.days.find((entry) => entry.date != null && entry.date >= today && entry.lessons.length > 0) ??
    null
  );
}

function byDue(a: HomeworkItem, b: HomeworkItem): number {
  return (day(a.dueOn) ?? "9999").localeCompare(day(b.dueOn) ?? "9999");
}

function homeworkSummary(hw: HomeworkItem) {
  const content = hw.content.trim();
  return {
    subject: hw.subjectName ?? hw.subjectAbbrev ?? undefined,
    title: hw.title || undefined,
    content: content.length > 1500 ? `${content.slice(0, 1500)}…` : content,
    due: day(hw.dueOn),
    assigned: day(hw.assignedOn),
    teacher: hw.teacherName ?? undefined,
    done: hw.isDone,
    attachments: hw.attachments.length > 0 ? hw.attachments.map((file) => file.name) : undefined,
  };
}

type SubjectAbsenceSource = "school" | "timetable" | "unavailable";

interface SubjectAbsence {
  /** Where the per-subject rows come from. */
  source: SubjectAbsenceSource;
  /** The absence snapshot with the per-subject rows to use. */
  snapshot: AbsenceSnapshot;
  unassignedDays: UnassignedAbsenceDay[];
  /** Mondays of weeks whose timetable couldn't be loaded. */
  missingWeeks: string[];
}

/**
 * Bakaláři's per-subject absence, or, when the school hides it, the app's
 * estimate from this semester's actual timetables.
 */
async function subjectAbsence(
  ctx: ConnectorToolContext,
  snapshot: AbsenceSnapshot,
  now: Date,
  markSubjects: SubjectInfo[] = [],
): Promise<SubjectAbsence> {
  if (snapshot.absencesPerSubject.length > 0) {
    return { source: "school", snapshot, unassignedDays: [], missingWeeks: [] };
  }
  const unavailable = (missingWeeks: string[] = []): SubjectAbsence => ({
    source: "unavailable",
    snapshot,
    unassignedDays: [],
    missingWeeks,
  });
  if (snapshot.absences.length === 0 || ctx.session.provider !== "bakalari") return unavailable();

  const term = absenceTermFor(snapshot.absences, pragueDateString(now));
  const loaded = await ctx.proxy.fetchTimetableWeeks(ctx.session, term.weekStarts, now);
  const estimate = estimateAbsencesPerSubject(snapshot, loaded.weeks, term, markSubjects);
  if (estimate.absencesPerSubject.length === 0) return unavailable(loaded.failedWeekStarts);
  return {
    source: "timetable",
    snapshot: { ...snapshot, absencesPerSubject: estimate.absencesPerSubject },
    unassignedDays: estimate.unassignedDays,
    missingWeeks: loaded.failedWeekStarts,
  };
}

function subjectAbsenceNote(perSubject: SubjectAbsence, hasAbsence: boolean): string | null {
  if (perSubject.source === "timetable") {
    return [
      "This school doesn't publish absence per subject in Bakaláři, so Gradey estimated it from this semester's actual timetable, as the Gradey app does:",
      "a day missed in full counts for every lesson taught that day, and cancelled lessons don't count.",
      "Days when only some lessons were missed are listed in unassignedDays and not counted per subject, because the timetable can't tell which lessons they were.",
      "Lessons the student picked for those days in the Gradey app aren't known here.",
      perSubject.missingWeeks.length > 0
        ? "Some weeks' timetables couldn't be loaded (missingWeeks), so the numbers are incomplete."
        : "",
    ]
      .filter(Boolean)
      .join(" ");
  }
  if (perSubject.source === "unavailable" && hasAbsence) {
    return "This school doesn't publish absence per subject in Bakaláři, and it couldn't be estimated from the timetable right now.";
  }
  return null;
}

function absenceSummary(rawSnapshot: AbsenceSnapshot, perSubject: SubjectAbsence) {
  const snapshot = perSubject.snapshot;
  const totals = sumAbsenceDays(rawSnapshot.absences);
  const note = subjectAbsenceNote(perSubject, totals.total > 0);
  const recent = [...rawSnapshot.absences]
    .filter((entry) => entry.unsolved + entry.ok + entry.missed + entry.late + entry.soon > 0)
    .sort((a, b) => b.date.localeCompare(a.date))
    .slice(0, 14);
  return {
    limitPercent: normalizeAbsenceThreshold(snapshot.percentageThreshold),
    totals: {
      excused: totals.ok,
      unexcused: totals.missed,
      waitingForExcuse: totals.unsolved,
      late: totals.late,
      leftEarly: totals.soon,
      schoolEvents: totals.school,
      distanceTeaching: totals.distanceTeaching,
    },
    subjectsSource: perSubject.source,
    ...(note ? { subjectsNote: note } : {}),
    subjects: buildSubjectAbsenceRisks(snapshot).map((row) => ({
      subject: row.subjectName,
      missedLessons: row.missedLessons,
      totalLessons: row.totalLessons,
      missedPercent: round(row.percentage, 1),
      level: row.level,
      lessonsLeftBeforeLimit: row.missesUntilLimit,
    })),
    ...(perSubject.source === "timetable"
      ? {
          unassignedDays: perSubject.unassignedDays.map((entry) => ({
            date: entry.date,
            missedLessons: entry.missedLessons,
            lessonsThatDay: entry.lessons.map((lesson) => `${lesson.hour}. ${lesson.subject}`),
          })),
        }
      : {}),
    ...(perSubject.missingWeeks.length > 0 ? { missingWeeks: perSubject.missingWeeks } : {}),
    recentDays: recent.map((entry) => ({
      date: day(entry.date),
      excused: entry.ok,
      unexcused: entry.missed,
      waitingForExcuse: entry.unsolved,
      late: entry.late,
      leftEarly: entry.soon,
    })),
  };
}

function fold(value: string): string {
  return value
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .trim();
}

/** Exact abbreviation or name first, then names that contain the query. */
function matchSubjects(subjects: SubjectMarks[], query: string): SubjectMarks[] {
  const needle = fold(query);
  if (!needle) return [];
  const exact = subjects.filter(
    (s) => fold(s.subjectInfo.abbrev) === needle || fold(s.subjectInfo.name) === needle,
  );
  if (exact.length > 0) return exact;
  return subjects.filter((s) => fold(s.subjectInfo.name).includes(needle));
}

