import { mapRawTimetableToWeek, mondayOfWeek, pragueDateString, shiftIsoDays } from "../../shared/schoolMath.ts";
import type { AbsenceSnapshot, HomeworkItem, MarkItem, SubjectMarks, TimetableKind } from "../../shared/types.ts";
import type { ConnectorToolContext } from "./tools.ts";

// No provider, network client, student store, or user-supplied data enters this module.
export function reviewContext(now: () => Date): ConnectorToolContext {
  const clock = now();
  const today = pragueDateString(clock);
  const day = (offset: number) => shiftIsoDays(today, offset);
  const stamp = clock.toISOString();
  const student = "Alex Demo";
  const school = "Gradey Demo School";
  const klass = { id: "demo", name: "1.A", abbrev: "1.A" };
  const maths = { id: "M", name: "Matematika", abbrev: "M" };
  const czech = { id: "CJ", name: "Český jazyk", abbrev: "Čj" };
  const subject = (info: typeof maths, average: string, rows: [string, number, number, string][]): SubjectMarks => ({
    id: info.id, subjectInfo: info, averageText: average, pointsOnly: false, markPredictionEnabled: true,
    temporaryMark: null, temporaryMarkNote: null, subjectNote: null,
    marks: rows.map(([markText, weight, date, caption]): MarkItem => ({
      id: info.id + date, subjectID: info.id, markDate: day(date), markText, weight, caption, type: "X",
      isNew: false, isPoints: false, theme: null, teacherID: null, calculatedMarkText: null,
      classRankText: null, pointsText: null, maxPoints: null, typeNote: null, editDate: null,
    })),
  });
  const marks = { subjects: [
    subject(maths, "1,50", [["1", 3, -3, "Rovnice"], ["3", 1, -8, "Zlomky"]]),
    subject(czech, "2,00", [["2", 2, -4, "Diktát"]]),
  ] };
  const absences: AbsenceSnapshot = {
    percentageThreshold: 0.25,
    absences: Array.from({ length: 9 }, (_, i) => ({
      date: day(-7 * (i + 1)), unsolved: 0, ok: 1, missed: 0, late: 0, soon: 0, school: 0, distanceTeaching: 0,
    })),
    absencesPerSubject: [maths, czech].map((s) => ({
      subjectName: s.name, lessonsCount: 40, base: s === maths ? 9 : 0, late: 0, soon: 0, school: 0, distanceTeaching: 0,
    })),
  };
  function assignment(s: typeof maths, title: string, due: number, done = false): HomeworkItem {
    return { id: "demo-" + due, subjectID: s.id, subjectName: s.name, subjectAbbrev: s.abbrev,
      teacherName: null, title, content: title, assignedOn: day(-2), dueOn: day(due),
      isDone: done, isClosed: false, isElectronic: false, notice: null, attachments: [] };
  }
  const homeworks = { homeworks: [
    assignment(maths, "Rovnice – cvičení 4 až 9", 1),
    assignment(czech, "Přečíst druhou kapitolu", 3),
    assignment(maths, "Opakování zlomků", 2, true),
  ] };
  function timetable(date: string, kind: TimetableKind = "weekly") {
    const monday = mondayOfWeek(date);
    return mapRawTimetableToWeek({
      Hours: [
        { Id: 1, Caption: "1", BeginTime: "08:00", EndTime: "08:45" },
        { Id: 2, Caption: "2", BeginTime: "08:55", EndTime: "09:40" },
      ],
      Subjects: [maths, czech].map(s => ({ Id: s.id, Name: s.name, Abbrev: s.abbrev })),
      Rooms: ["101", "204", "302"].map(room => ({ Id: room, Name: room, Abbrev: room })),
      Days: Array.from({ length: 5 }, (_, i) => ({
        Date: shiftIsoDays(monday, i), DayOfWeek: i + 1, DayType: "WorkDay",
        Atoms: [
          { HourId: 1, SubjectId: maths.id, RoomId: "101" },
          { HourId: 2, SubjectId: czech.id, RoomId: "204",
            ...(kind === "weekly" && i === 1 ? { RoomId: "302",
              Change: { ChangeType: "RoomChanged", Description: "204 → 302" } } : {}),
            ...(kind === "weekly" && i === 3 ? {
              Change: { ChangeType: "Canceled", Description: "Hodina odpadá" } } : {}) },
        ],
      })),
    }, monday, kind, clock);
  }
  return {
    now: () => clock, sample: true,
    session: {
      id: "sample", userId: "sample", linkedAccountId: null, provider: "bakalari", providerUserId: null,
      baseURL: "https://sample.invalid", studentName: student, schoolName: school, className: klass.name,
      sessionTokenHash: "", previousSessionTokenHash: null, previousTokenGraceUntil: null, csrfTokenHash: "",
      userAgentFamily: "connector:desktop", browserName: "ChatGPT", osName: "Sample", deviceLabel: "Sample",
      createdAt: stamp, lastActiveAt: stamp, rotatedAt: stamp, expiresAt: stamp, revokedAt: null, revokeReason: null,
    },
    proxy: {
      fetchMarks: async () => marks,
      fetchAbsences: async () => absences,
      fetchHomeworks: async (_, from, to) => ({
        homeworks: homeworks.homeworks.filter(h => h.dueOn && h.dueOn >= from && h.dueOn <= to),
      }),
      fetchTimetable: async (_, date, kind) => timetable(date, kind),
      fetchTimetableWeeks: async (_, weeks) => ({ weeks: weeks.map(date => timetable(date)), failedWeekStarts: [] }),
      fetchOverview: async () => ({
        fetchedAt: stamp, partialErrors: {}, marks, absences, homeworks, timetable: timetable(today),
        user: { userUID: "sample", fullName: student, userClass: klass, schoolName: school,
          userType: "student", userTypeText: "Žák", studyYear: 1 },
      }),
    },
  };
}
