// Per-subject absence for schools whose Bakaláři hides AbsencesPerSubject.
// A port of the app's AbsenceSubjectFallback and AbsenceTimetableLessonResolver
// (Gradely/Support), without the choices a student makes on the phone:
// full-day absence counts for every taught lesson that day, and days where
// only some lessons were missed stay unassigned, because the timetable can't
// tell which lessons they were.

import type {
  AbsenceDay,
  AbsencePerSubject,
  AbsenceSnapshot,
  ScheduledLesson,
  SubjectInfo,
  TimetableEntityRef,
  TimetableWeek,
} from "./types.ts";
import { mondayOfWeek, shiftIsoDays } from "./schoolMath.ts";

export interface AbsenceTerm {
  /** First day of the semester, YYYY-MM-DD. */
  start: string;
  /** Today in the current semester, else the semester's last day. */
  end: string;
  /** Mondays of every week from start through end. */
  weekStarts: string[];
}

export interface UnassignedAbsenceDay {
  date: string;
  /** Lessons missed that day by Bakaláři's count. */
  missedLessons: number;
  /** The day's taught lessons, any of which could be the missed ones. */
  lessons: { hour: string; subject: string }[];
}

export interface AbsenceSubjectEstimate {
  absencesPerSubject: AbsencePerSubject[];
  unassignedDays: UnassignedAbsenceDay[];
}

const EMPTY: AbsenceSubjectEstimate = { absencesPerSubject: [], unassignedDays: [] };

/** Semester bounds: 1 September – 31 January, 1 February – 30 June (also in July and August). */
function termBounds(isoDate: string): { start: string; termEnd: string } {
  const year = Number(isoDate.slice(0, 4));
  const month = Number(isoDate.slice(5, 7));
  if (month === 1) return { start: `${year - 1}-09-01`, termEnd: `${year}-01-31` };
  if (month >= 2 && month <= 8) return { start: `${year}-02-01`, termEnd: `${year}-06-30` };
  return { start: `${year}-09-01`, termEnd: `${year + 1}-01-31` };
}

/** The semester of the latest absence, cut at today while it's still running. */
export function absenceTermFor(absences: AbsenceDay[], today: string): AbsenceTerm {
  const dates = absences.map((day) => day.date.slice(0, 10)).filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date));
  const latest = dates.length > 0 ? dates.reduce((a, b) => (a > b ? a : b)) : today;
  const bounds = termBounds(latest);
  const current = termBounds(today);
  const end =
    bounds.start === current.start && bounds.termEnd === current.termEnd
      ? (today < bounds.termEnd ? today : bounds.termEnd)
      : bounds.termEnd;
  const weekStarts: string[] = [];
  const last = mondayOfWeek(end);
  for (let monday = mondayOfWeek(bounds.start); monday <= last; monday = shiftIsoDays(monday, 7)) {
    weekStarts.push(monday);
  }
  return { start: bounds.start, end, weekStarts };
}

/** Trimmed, case- and diacritic-insensitive, single spaces. */
function normalized(value: string | null | undefined): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLocaleLowerCase("cs")
    .split(/\s+/)
    .filter(Boolean)
    .join(" ");
}

interface CountableLesson {
  hourID: number;
  hourCaption: string;
  subjectKey: string;
  subjectName: string;
}

class SubjectCatalog {
  readonly keys: string[] = [];
  private readonly names = new Map<string, string>();
  private readonly markByRawID = new Map<string, SubjectInfo>();
  private readonly markByText = new Map<string, SubjectInfo>();

  constructor(markSubjects: SubjectInfo[]) {
    for (const subject of markSubjects) {
      if (subject.id.trim() && !this.markByRawID.has(subject.id)) this.markByRawID.set(subject.id, subject);
      for (const value of [subject.name, subject.abbrev]) {
        const key = normalized(value);
        if (key && !this.markByText.has(key)) this.markByText.set(key, subject);
      }
    }
  }

  key(rawID: string, entity: TimetableEntityRef | null): string {
    const key = SubjectCatalog.stableKey(rawID, entity);
    if (!this.names.has(key)) {
      this.names.set(key, this.displayName(rawID, entity));
      this.keys.push(key);
    }
    return key;
  }

  name(key: string): string {
    return this.names.get(key) ?? "Subject";
  }

  private displayName(rawID: string, entity: TimetableEntityRef | null): string {
    const mark = this.matchMark(rawID, entity);
    if (mark) return mark.name.trim() || mark.abbrev.trim() || mark.id.trim() || "Subject";
    return entity?.name.trim() || entity?.abbrev.trim() || rawID.trim() || "Subject";
  }

  private matchMark(rawID: string, entity: TimetableEntityRef | null): SubjectInfo | undefined {
    const byID = this.markByRawID.get(rawID);
    if (byID) return byID;
    for (const value of [entity?.name, entity?.abbrev]) {
      const match = this.markByText.get(normalized(value));
      if (match) return match;
    }
    return this.markByText.get(normalized(rawID));
  }

  private static stableKey(rawID: string, entity: TimetableEntityRef | null): string {
    if (rawID.trim()) return `raw-${normalized(rawID)}`;
    for (const value of [entity?.name, entity?.abbrev]) {
      const key = normalized(value);
      if (key) return `text-${key}`;
    }
    return "raw-blank";
  }
}

/** A substitution's subject first, then the lesson's own. */
function subjectReference(lesson: ScheduledLesson): string | null {
  const changed = lesson.change?.changeSubject?.trim();
  if (changed) return changed;
  const own = lesson.subjectID?.trim();
  return own ? own : null;
}

function timetableSubject(reference: string, lesson: ScheduledLesson, week: TimetableWeek): TimetableEntityRef | null {
  const subjects = week.subjects ?? [];
  const exact = subjects.find((entity) => entity.id === reference);
  if (exact) return exact;
  const needle = normalized(reference);
  const loose = subjects.find((entity) =>
    [entity.id, entity.abbrev, entity.name].some((value) => normalized(value) === needle),
  );
  if (loose) return loose;
  // A week mapped without its subject list still names its own subject.
  if (reference === lesson.subjectID?.trim() && (lesson.subjectName || lesson.subjectAbbrev)) {
    return { id: reference, abbrev: lesson.subjectAbbrev ?? "", name: lesson.subjectName ?? "" };
  }
  return null;
}

function countableLessons(lessons: ScheduledLesson[], week: TimetableWeek, catalog: SubjectCatalog): CountableLesson[] {
  const result: CountableLesson[] = [];
  const seen = new Set<string>();
  for (const lesson of lessons) {
    if (lesson.changeKind === "canceled") continue;
    const reference = subjectReference(lesson);
    if (!reference) continue;
    const entity = timetableSubject(reference, lesson, week);
    const subjectKey = catalog.key(entity?.id ?? reference, entity);
    const dedupe = `${lesson.hour.id}#${subjectKey}`;
    if (seen.has(dedupe)) continue;
    seen.add(dedupe);
    result.push({
      hourID: lesson.hour.id,
      hourCaption: lesson.hour.caption || String(lesson.hour.id),
      subjectKey,
      subjectName: catalog.name(subjectKey),
    });
  }
  return result.sort((a, b) => a.hourID - b.hourID || a.subjectName.localeCompare(b.subjectName, "cs"));
}

/** Lessons that count toward the absence share: Bakaláři's Base. */
function fullDayAbsence(day: AbsenceDay): number {
  return day.unsolved + day.ok + day.missed;
}

/**
 * Bakaláři's own per-subject absence when the school publishes it, otherwise
 * an estimate from the semester's actual timetables.
 */
export function estimateAbsencesPerSubject(
  snapshot: AbsenceSnapshot,
  weeks: TimetableWeek[],
  term: AbsenceTerm,
  markSubjects: SubjectInfo[] = [],
): AbsenceSubjectEstimate {
  if (snapshot.absencesPerSubject.length > 0) {
    return { absencesPerSubject: snapshot.absencesPerSubject, unassignedDays: [] };
  }
  if (snapshot.absences.length === 0 || weeks.length === 0) return EMPTY;

  const absenceByDate = new Map<string, AbsenceDay>();
  for (const day of snapshot.absences) {
    const key = day.date.slice(0, 10);
    if (key && !absenceByDate.has(key)) absenceByDate.set(key, day);
  }

  const catalog = new SubjectCatalog(markSubjects);
  const totals = new Map<string, { lessonsCount: number; base: number }>();
  const unassigned: UnassignedAbsenceDay[] = [];
  const seenDates = new Set<string>();
  let assignedAnyDay = false;

  for (const week of weeks) {
    for (const day of week.days) {
      const date = day.date;
      if (!date || date < term.start || date > term.end || seenDates.has(date)) continue;
      seenDates.add(date);
      const lessons = countableLessons(day.lessons, week, catalog);
      if (lessons.length === 0) continue;

      for (const lesson of lessons) {
        const total = totals.get(lesson.subjectKey) ?? { lessonsCount: 0, base: 0 };
        total.lessonsCount += 1;
        totals.set(lesson.subjectKey, total);
      }

      const absence = absenceByDate.get(date);
      const missed = absence ? fullDayAbsence(absence) : 0;
      if (missed <= 0) continue;

      if (missed >= lessons.length) {
        for (const lesson of lessons) totals.get(lesson.subjectKey)!.base += 1;
        assignedAnyDay = true;
      } else {
        unassigned.push({
          date,
          missedLessons: missed,
          lessons: lessons.map((lesson) => ({ hour: lesson.hourCaption, subject: lesson.subjectName })),
        });
      }
    }
  }

  if (!assignedAnyDay && unassigned.length === 0) return EMPTY;

  const absencesPerSubject: AbsencePerSubject[] = [];
  for (const key of catalog.keys) {
    const total = totals.get(key);
    if (!total || total.lessonsCount === 0) continue;
    absencesPerSubject.push({
      subjectName: catalog.name(key),
      lessonsCount: total.lessonsCount,
      base: total.base,
      late: 0,
      soon: 0,
      school: 0,
      distanceTeaching: 0,
    });
  }
  return { absencesPerSubject, unassignedDays: unassigned.sort((a, b) => a.date.localeCompare(b.date)) };
}
