import { absenceTermFor, estimateAbsencesPerSubject } from "../shared/absenceFallback.ts";
import { pragueDateString } from "../shared/schoolMath.ts";
import type { AbsenceSnapshot, SubjectInfo } from "../shared/types.ts";
import type { SchoolProviderProxy } from "./schoolClient.ts";
import type { StoredWebSession } from "./store.ts";

/**
 * The absence snapshot with per-subject rows: Bakaláři's own, or, when the
 * school hides them, the Gradey app's estimate from this semester's actual
 * timetables. The result always says which (subjectsSource).
 */
export async function withSubjectAbsence(
  proxy: Pick<SchoolProviderProxy, "fetchTimetableWeeks">,
  session: StoredWebSession,
  snapshot: AbsenceSnapshot,
  now: Date,
  markSubjects: SubjectInfo[] = [],
): Promise<AbsenceSnapshot> {
  if (snapshot.absencesPerSubject.length > 0) {
    return { ...snapshot, subjectsSource: "school", unassignedDays: [], missingWeekStarts: [] };
  }
  const unavailable = (missingWeekStarts: string[] = []): AbsenceSnapshot => ({
    ...snapshot,
    subjectsSource: "unavailable",
    unassignedDays: [],
    missingWeekStarts,
  });
  if (snapshot.absences.length === 0 || session.provider !== "bakalari") return unavailable();

  const term = absenceTermFor(snapshot.absences, pragueDateString(now));
  const loaded = await proxy.fetchTimetableWeeks(session, term.weekStarts, now);
  const estimate = estimateAbsencesPerSubject(snapshot, loaded.weeks, term, markSubjects);
  if (estimate.absencesPerSubject.length === 0) return unavailable(loaded.failedWeekStarts);
  return {
    ...snapshot,
    absencesPerSubject: estimate.absencesPerSubject,
    subjectsSource: "timetable",
    unassignedDays: estimate.unassignedDays,
    missingWeekStarts: loaded.failedWeekStarts,
  };
}
