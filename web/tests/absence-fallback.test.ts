import { describe, expect, it } from "vitest";
import { absenceTermFor, estimateAbsencesPerSubject } from "../src/shared/absenceFallback.ts";
import { mapRawTimetableToWeek } from "../src/shared/schoolMath.ts";
import type { AbsenceDay, AbsenceSnapshot } from "../src/shared/types.ts";

const NOW = new Date("2026-12-10T08:00:00.000Z");

function absenceDay(date: string, counts: Partial<AbsenceDay>): AbsenceDay {
  return { date: `${date}T00:00:00+01:00`, unsolved: 0, ok: 0, missed: 0, late: 0, soon: 0, school: 0, distanceTeaching: 0, ...counts };
}

function snapshot(absences: AbsenceDay[], perSubject: AbsenceSnapshot["absencesPerSubject"] = []): AbsenceSnapshot {
  return { percentageThreshold: 20, absences, absencesPerSubject: perSubject };
}

type Atom = { hour: number; subject: string | null; change?: Record<string, string> };

/** A week as Bakaláři's actual timetable returns it, mapped like the proxy does. */
function week(monday: string, days: Record<string, Atom[]>) {
  return mapRawTimetableToWeek(
    {
      Hours: [1, 2, 3, 4].map((id) => ({ Id: id, Caption: String(id), BeginTime: "08:00", EndTime: "08:45" })),
      Subjects: [
        { Id: " 6", Abbrev: "M", Name: "Matematika" },
        { Id: "7", Abbrev: "ČJ", Name: "Český jazyk" },
        { Id: "8", Abbrev: "F", Name: "Fyzika" },
      ],
      Days: Object.entries(days).map(([date, atoms]) => ({
        Date: `${date}T00:00:00+01:00`,
        DayOfWeek: new Date(`${date}T12:00:00Z`).getUTCDay(),
        DayType: "WorkDay",
        Atoms: atoms.map((atom) => ({
          HourId: atom.hour,
          SubjectId: atom.subject,
          GroupIds: [],
          CycleIds: [],
          HomeworkIds: [],
          Change: atom.change ?? null,
        })),
      })),
    },
    monday,
    "weekly",
    NOW,
  );
}

describe("absence per subject from the timetable", () => {
  it("covers the running semester up to today", () => {
    const term = absenceTermFor([absenceDay("2026-10-12", { ok: 6 }), absenceDay("2026-12-04", { unsolved: 6 })], "2026-12-10");
    expect(term).toMatchObject({ start: "2026-09-01", end: "2026-12-10" });
    expect(term.weekStarts[0]).toBe("2026-08-31");
    expect(term.weekStarts.at(-1)).toBe("2026-12-07");
    expect(term.weekStarts).toHaveLength(15);

    // Absence only from the last semester: all of that semester.
    const previous = absenceTermFor([absenceDay("2027-01-20", { ok: 2 })], "2027-02-10");
    expect(previous).toMatchObject({ start: "2026-09-01", end: "2027-01-31" });
    expect(absenceTermFor([], "2027-03-03")).toMatchObject({ start: "2027-02-01", end: "2027-03-03" });
  });

  it("counts a day missed in full for every lesson taught and leaves partial days unassigned", () => {
    const weeks = [
      week("2026-11-16", {
        // Missed in full: three lessons, maths twice.
        "2026-11-16": [
          { hour: 1, subject: " 6" },
          { hour: 2, subject: "7" },
          { hour: 3, subject: " 6" },
        ],
        // Physics cancelled, so two taught lessons; one missed but unknown which.
        "2026-11-17": [
          { hour: 1, subject: "8", change: { ChangeType: "Canceled", TypeAbbrev: "Absc" } },
          { hour: 2, subject: "7" },
          { hour: 3, subject: " 6" },
        ],
      }),
      week("2026-11-23", {
        // A substitution: physics taught in the Czech lesson's slot.
        "2026-11-23": [
          { hour: 1, subject: "7", change: { ChangeType: "Substitution", ChangeSubject: "Fyzika" } },
          { hour: 2, subject: " 6" },
        ],
        // Outside the term's end: ignored.
        "2026-12-14": [{ hour: 1, subject: " 6" }],
      }),
    ];
    const absences = [
      absenceDay("2026-11-16", { ok: 3 }),
      absenceDay("2026-11-17", { unsolved: 1 }),
      absenceDay("2026-11-23", { missed: 2, late: 1 }),
      absenceDay("2026-11-24", { school: 4 }),
    ];
    const result = estimateAbsencesPerSubject(
      snapshot(absences),
      weeks,
      { start: "2026-09-01", end: "2026-12-10", weekStarts: ["2026-11-16", "2026-11-23"] },
      [{ id: "MAT", abbrev: "M", name: "Matematika" }],
    );

    expect(result.absencesPerSubject).toEqual([
      expect.objectContaining({ subjectName: "Matematika", lessonsCount: 4, base: 3 }),
      expect.objectContaining({ subjectName: "Český jazyk", lessonsCount: 2, base: 1 }),
      expect.objectContaining({ subjectName: "Fyzika", lessonsCount: 1, base: 1 }),
    ]);
    expect(result.unassignedDays).toEqual([
      {
        date: "2026-11-17",
        missedLessons: 1,
        lessons: [
          { hour: "2", subject: "Český jazyk" },
          { hour: "3", subject: "Matematika" },
        ],
      },
    ]);
  });

  it("keeps the school's own numbers when Bakaláři publishes them", () => {
    const own = [{ subjectName: "Matematika", lessonsCount: 40, base: 9, late: 1, soon: 0, school: 0, distanceTeaching: 0 }];
    const result = estimateAbsencesPerSubject(snapshot([absenceDay("2026-11-16", { ok: 3 })], own), [], {
      start: "2026-09-01",
      end: "2026-12-10",
      weekStarts: [],
    });
    expect(result).toEqual({ absencesPerSubject: own, unassignedDays: [] });
  });

  it("gives nothing when no lesson was missed or no timetable loaded", () => {
    const term = { start: "2026-09-01", end: "2026-12-10", weekStarts: ["2026-11-16"] };
    const weeks = [week("2026-11-16", { "2026-11-16": [{ hour: 1, subject: " 6" }] })];
    expect(estimateAbsencesPerSubject(snapshot([absenceDay("2026-11-16", { late: 1 })]), weeks, term).absencesPerSubject).toEqual([]);
    expect(estimateAbsencesPerSubject(snapshot([absenceDay("2026-11-16", { ok: 1 })]), [], term).absencesPerSubject).toEqual([]);
  });
});
