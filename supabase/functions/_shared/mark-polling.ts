// A school's whole mark list is a few dozen subjects and a few hundred marks.
// School URLs are supplied by users, so anything beyond that is rejected
// before any per-mark work (hashing, history rows) starts.
export const MAX_SUBJECTS = 80;
export const MAX_MARKS = 4_000;

// A real school answers in a few seconds. A slower answer still counts as a
// success, but the account is polled less often so one user's server cannot
// keep taking a large share of the shared polling batch.
export const SLOW_PROVIDER_RESPONSE_MS = 5_000;
export const SLOW_PROVIDER_POLL_DELAY_MS = 60 * 60 * 1000;

/** Returns the response's subjects, or throws when its shape or size is not a mark list. */
export function validatedSubjects(response: unknown): Record<string, any>[] {
  const subjects = (response as Record<string, unknown> | null | undefined)?.Subjects;
  if (!Array.isArray(subjects)) throw new Error("provider_mark_list_invalid");
  if (subjects.length > MAX_SUBJECTS) throw new Error("provider_mark_list_too_large");

  let marks = 0;
  for (const subject of subjects) {
    if (subject == null || typeof subject !== "object" || Array.isArray(subject)) {
      throw new Error("provider_mark_list_invalid");
    }
    if (subject.Marks == null) continue;
    if (!Array.isArray(subject.Marks)) throw new Error("provider_mark_list_invalid");
    marks += subject.Marks.length;
    if (marks > MAX_MARKS) throw new Error("provider_mark_list_too_large");
  }
  return subjects;
}

/** Marks of one subject that are objects; anything else in the list is ignored. */
export function subjectMarks(subject: Record<string, any>): Record<string, any>[] {
  if (!Array.isArray(subject?.Marks)) return [];
  return subject.Marks.filter((mark: unknown) => mark != null && typeof mark === "object" && !Array.isArray(mark));
}

/** When to poll an account again after a successful poll that took `providerElapsedMs`. */
export function nextPollAfterSuccess(regularNextPoll: Date, providerElapsedMs: number, now = new Date()) {
  if (providerElapsedMs < SLOW_PROVIDER_RESPONSE_MS) return regularNextPoll;
  return new Date(Math.max(regularNextPoll.getTime(), now.getTime() + SLOW_PROVIDER_POLL_DELAY_MS));
}

/**
 * Runs `worker` over `items` with at most `concurrency` running at once, so one
 * slow school server holds up only its own slot. No new item starts after
 * `deadline`; items not started are left for the next run.
 */
export async function runWithConcurrency<T, R>(
  items: readonly T[],
  options: { concurrency: number; deadline: number; now?: () => number },
  worker: (item: T) => Promise<R | null>,
): Promise<R[]> {
  const now = options.now ?? Date.now;
  const results: R[] = [];
  let next = 0;
  const lane = async () => {
    while (next < items.length && now() < options.deadline) {
      const item = items[next++];
      const result = await worker(item);
      if (result != null) results.push(result);
    }
  };
  const lanes = Math.max(1, Math.min(options.concurrency, items.length));
  await Promise.all(Array.from({ length: lanes }, lane));
  return results;
}
