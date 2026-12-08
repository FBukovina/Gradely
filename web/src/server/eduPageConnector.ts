import type { AbsenceSnapshot, MarkItem, MarksSnapshot, ScheduledDay, TimetableHour, TimetableWeek } from "../shared/types.ts";
import { parseMarkValue, pragueDateString, shiftIsoDays } from "../shared/schoolMath.ts";

type RecordValue = Record<string, unknown>;
export const record = (value: unknown): RecordValue =>
  value && typeof value === "object" && !Array.isArray(value) ? value as RecordValue : {};
const array = (value: unknown): unknown[] => Array.isArray(value) ? value : [];
const str = (value: unknown) => typeof value === "string" || typeof value === "number" ? String(value) : "";
const numeric = (value: unknown) => {
  const text = str(value);
  const valueNum = Number(text.replace(",", "."));
  return text && Number.isFinite(valueNum) ? valueNum : null;
};
const int = (value: unknown) => Math.max(0, Math.round(numeric(value) ?? 0));

export function eduPageJson(html: string, key: string): RecordValue {
  let target = html.indexOf('"' + key + '"');
  for (let hit = 0; target >= 0 && hit < 32; hit++, target = html.indexOf('"' + key + '"', target + key.length + 2)) {
    let start = html.lastIndexOf("{", target);
    for (let candidate = 0; start >= 0 && candidate < 32; candidate++, start = start ? html.lastIndexOf("{", start - 1) : -1) {
      let depth = 0, quoted = false, escaped = false;
      for (let i = start; i < html.length; i++) {
        const char = html[i];
        if (quoted) {
          if (escaped) escaped = false;
          else if (char === "\\") escaped = true;
          else if (char === '"') quoted = false;
        } else if (char === '"') quoted = true;
        else if (char === "{") depth++;
        else if (char === "}" && --depth === 0) {
          if (i > target) {
            try {
              const decoded = record(JSON.parse(html.slice(start, i + 1)));
              if (Object.hasOwn(decoded, key)) return decoded;
            } catch { /* This brace did not begin a JSON object. */ }
          }
          break;
        }
      }
    }
  }
  throw new Error("School data is missing from the EduPage response");
}

function subjects(edu: RecordValue) {
  return new Map(array(edu.subjects).map(record).map((item) => [str(item.id), {
    name: str(item.name), abbrev: str(item.shortName),
  }]));
}

export function eduPageMarks(html: string, edu: RecordValue): MarksSnapshot {
  const root = eduPageJson(html, "vsetkyZnamky");
  const events = record(record(root.vsetkyUdalosti).edupage);
  const profiles = subjects(edu);
  const grouped = new Map<string, MarkItem[]>();
  for (const value of array(root.vsetkyZnamky)) {
    const mark = record(value);
    const id = str(mark.udalostid);
    const event = record(events[id]);
    const subjectID = str(event.PredmetID);
    if (!id || !subjectID || subjectID === "vsetky") continue;
    const markText = str(mark.data).split(" (")[0]!.trim();
    const type = str(event.p_typ_udalosti) || "1";
    const isPoints = type === "2" || type === "3";
    const parsedMark = parseMarkValue(markText);
    const weight = numeric(event.p_vaha);
    const marks = grouped.get(subjectID) ?? [];
    marks.push({
      id, subjectID, markDate: str(mark.datum), editDate: null, caption: str(event.p_meno) || null,
      theme: null, markText, teacherID: null, typeNote: type === "3" ? "%" : null,
      type: isPoints ? "points" : type === "1" && parsedMark !== null && parsedMark >= 1 && parsedMark <= 5 ? "grade" : "unsupported",
      weight: !isPoints && weight !== null ? weight / 20 : null, isNew: false, isPoints,
      calculatedMarkText: null, classRankText: null, pointsText: isPoints ? markText : null,
      maxPoints: type === "2" ? weight : type === "3" ? numeric(event.p_vaha_body) : null,
    });
    grouped.set(subjectID, marks);
  }
  return { subjects: [...grouped].map(([id, marks]) => {
    const profile = profiles.get(id);
    return {
      id, subjectInfo: { id, name: profile?.name || profile?.abbrev || id, abbrev: profile?.abbrev || id },
      marks, averageText: null, temporaryMark: null, subjectNote: null, temporaryMarkNote: null,
      pointsOnly: marks.every((mark) => mark.isPoints), markPredictionEnabled: false,
    };
  }).sort((a, b) => a.subjectInfo.name.localeCompare(b.subjectInfo.name, "cs")) };
}

export function eduPageAbsences(html: string, student: string): AbsenceSnapshot {
  const root = record(eduPageJson(html, "dateStats").dateStats);
  const key = student.replace(/\D/g, "");
  const raw = root[key] ?? root[student];
  if (!raw) throw new Error("EduPage attendance is unavailable");
  return { percentageThreshold: null, absencesPerSubject: [], absences: Object.entries(record(raw)).map(([date, value]) => {
    const stat = record(value);
    const ok = int(stat.excused), missed = int(stat.unexcused);
    return {
      date, unsolved: Math.max(0, int(stat.absent) - ok - missed), ok, missed,
      late: int(stat.late), soon: int(stat.early), school: 0, distanceTeaching: int(stat.distant),
    };
  }).filter((day) => day.unsolved + day.ok + day.missed + day.late + day.soon + day.distanceTeaching > 0)
    .sort((a, b) => a.date.localeCompare(b.date)) };
}

export function eduPageTimetable(html: string, edu: RecordValue, monday: string, now: Date): TimetableWeek {
  const dates = record(eduPageJson(html, "dates").dates);
  const profiles = subjects(edu);
  const hours = new Map<number, TimetableHour>();
  const days: ScheduledDay[] = [];
  for (let day = 0; day < 7; day++) {
    const date = shiftIsoDays(monday, day);
    const raw = record(dates[date]);
    if (!Array.isArray(raw.plan)) continue;
    const lessons = raw.plan.map(record).flatMap((item, index) => {
      const type = str(item.type ?? "lesson");
      const id = int(item.uniperiod);
      if (!id || item.header !== undefined || !["lesson", "event", "out", "absent", ""].includes(type)) return [];
      const hour = {
        id, caption: String(id), beginTime: str(item.starttime).replace("24:00", "23:59"),
        endTime: str(item.endtime).replace("24:00", "23:59"),
      };
      hours.set(id, hour);
      const flags = record(item.flags), original = record(flags.dp0);
      const subject = str(item.subjectid ?? original.subjectid);
      const canceled = item.removed === true || int(item.removed) === 1 || type === "absent" || !type;
      return [{
        id: date + "-" + index, hour, subjectID: subject || null,
        subjectName: (profiles.get(subject)?.name || str(item.subjectname ?? original.subjectname) || subject) || null,
        subjectAbbrev: profiles.get(subject)?.abbrev || str(item.subjectshort ?? original.subjectshort) || null,
        teacherName: null, teacherAbbrev: null, roomName: str(array(item.classroomnames)[0]) || null,
        roomAbbrev: null, groups: [], cycles: [], theme: null, hasHomework: false, homeworkIDs: [],
        change: null, changeKind: canceled ? "canceled" as const : "none" as const,
      }];
    });
    days.push({ id: date, date, dayOfWeek: day + 1, dayType: day < 5 ? "workDay" : "weekend",
      dayDescription: "", lessons, isToday: date === pragueDateString(now) });
  }
  return { weekStart: monday, kind: "weekly", hours: [...hours.values()].sort((a, b) => a.id - b.id), days };
}
