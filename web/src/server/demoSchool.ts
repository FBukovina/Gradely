import type { MarksSnapshot, AbsenceSnapshot, HomeworkSnapshot, TimetableWeek } from "../shared/types.ts";
import { mondayOfWeek, pragueDateString, shiftIsoDays } from "../shared/schoolMath.ts";

const subjects = [
  { id: "math", name: "Mathematics", abbrev: "Math", grades: [["2", 5], ["1", 3], ["3", 2]] },
  { id: "cs", name: "Czech language", abbrev: "Cz", grades: [["1", 3], ["2", 5]] },
  { id: "physics", name: "Physics", abbrev: "Phy", grades: [["2", 10], ["1", 5]] },
] as const;

export function demoSchool(now: Date) {
  const today = pragueDateString(now);
  const marks: MarksSnapshot = {
    subjects: subjects.map(({ id, name, abbrev, grades }) => ({
      id, subjectInfo: { id, name, abbrev }, marks: grades.map(([markText, weight], index) => ({
        id: id + index, markText, weight, markDate: shiftIsoDays(today, -4 - index * 6),
        editDate: null, caption: ["Classwork", "Homework", "Quiz"][index]!, theme: null,
        teacherID: null, type: "", typeNote: null, subjectID: id, isNew: false, isPoints: false,
        calculatedMarkText: null, classRankText: null, pointsText: null, maxPoints: null,
      })),
      averageText: null, temporaryMark: null, subjectNote: null, temporaryMarkNote: null,
      pointsOnly: false, markPredictionEnabled: true,
    })),
  };
  const counts = { late: 0, soon: 0, school: 0, distanceTeaching: 0 };
  const absences: AbsenceSnapshot = {
    percentageThreshold: 25,
    absences: [{ ...counts, date: shiftIsoDays(today, -4), unsolved: 0, ok: 4, missed: 0 }],
    absencesPerSubject: subjects.map(({ name }, index) => ({
      ...counts, subjectName: name, lessonsCount: 18 + index * 2, base: 4 - index,
    })),
  };
  const homework: HomeworkSnapshot = {
    homeworks: subjects.slice(0, 2).map(({ id, name, abbrev }, index) => ({
      id, subjectID: id, subjectName: name, subjectAbbrev: abbrev, teacherName: null,
      title: index ? "Short reading reflection" : "Practice linear equations",
      content: index ? "Read the sample story and write three sentences about it." : "Solve exercises 1–5 on the practice sheet.",
      notice: null, assignedOn: today, dueOn: shiftIsoDays(today, 2 + index),
      isDone: false, isClosed: false, isElectronic: false, attachments: [],
    })),
  };
  return {
    student: { name: "Alex Demo", school: "Gradey Demo School", className: "8.A" },
    marks, absences, homework,
    timetable(date: string): TimetableWeek {
      const monday = mondayOfWeek(date);
      const hours = [
        { id: 1, caption: "1", beginTime: "08:00", endTime: "08:45" },
        { id: 2, caption: "2", beginTime: "08:55", endTime: "09:40" },
      ];
      return {
        weekStart: monday, kind: "weekly", hours,
        days: Array.from({ length: 5 }, (_, day) => {
          const date = shiftIsoDays(monday, day);
          return {
            id: date, date, dayOfWeek: day + 1, dayType: "workDay", dayDescription: "", isToday: date === today,
            lessons: hours.map((hour, slot) => {
              const subject = subjects[(day + slot) % subjects.length]!;
              return {
                id: date + slot, hour, subjectID: subject.id, subjectName: subject.name,
                subjectAbbrev: subject.abbrev, teacherName: null, teacherAbbrev: null,
                roomName: day === 1 && slot === 0 ? "Lab 2" : "Room 8", roomAbbrev: null,
                groups: [], cycles: [], theme: null, hasHomework: false, homeworkIDs: [],
                changeKind: day === 1 && slot === 0 ? "roomChanged" : "none", change: null,
              };
            }),
          };
        }),
      };
    },
  };
}
