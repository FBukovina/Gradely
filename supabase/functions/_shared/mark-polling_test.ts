import {
  MAX_MARKS,
  nextPollAfterSuccess,
  runWithConcurrency,
  SLOW_PROVIDER_POLL_DELAY_MS,
  SLOW_PROVIDER_RESPONSE_MS,
  subjectMarks,
  validatedSubjects,
} from "./mark-polling.ts";

function assertThrows(run: () => unknown, message: string) {
  try {
    run();
  } catch (error) {
    if (error instanceof Error && error.message === message) return;
    throw new Error(`Expected ${message}, got ${error instanceof Error ? error.message : error}`);
  }
  throw new Error(`Expected ${message}, nothing was thrown`);
}

Deno.test("mark lists whose Subjects or Marks are not arrays are rejected", () => {
  assertThrows(() => validatedSubjects({ Subjects: "x".repeat(100_000) }), "provider_mark_list_invalid");
  assertThrows(() => validatedSubjects({}), "provider_mark_list_invalid");
  assertThrows(() => validatedSubjects(null), "provider_mark_list_invalid");
  assertThrows(
    () => validatedSubjects({ Subjects: [{ Subject: { Id: "MAT" }, Marks: "x".repeat(2_000_000) }] }),
    "provider_mark_list_invalid",
  );
  assertThrows(() => validatedSubjects({ Subjects: [{ Marks: { length: 1 } }] }), "provider_mark_list_invalid");
  assertThrows(() => validatedSubjects({ Subjects: ["MAT"] }), "provider_mark_list_invalid");
});

Deno.test("oversized mark lists are rejected", () => {
  assertThrows(
    () => validatedSubjects({ Subjects: [{ Marks: Array.from({ length: MAX_MARKS + 1 }, () => ({})) }] }),
    "provider_mark_list_too_large",
  );
});

Deno.test("well-formed mark lists pass validation", () => {
  const subjects = validatedSubjects({ Subjects: [{ Marks: [{ Id: "1" }] }, { Marks: [] }, { Marks: null }] });
  if (subjects.length !== 3) throw new Error(`Unexpected subjects: ${subjects.length}`);
});

Deno.test("subject marks skip anything that is not a mark object", () => {
  if (subjectMarks({ Marks: "12345" }).length !== 0) throw new Error("String marks must be ignored");
  if (subjectMarks({ Marks: [{ Id: "1" }, "2", null, [3]] }).length !== 1) {
    throw new Error("Only mark objects must be kept");
  }
});

Deno.test("slow successful polls are scheduled later", () => {
  const now = new Date("2026-12-13T10:00:00Z");
  const regular = new Date(now.getTime() + 15 * 60 * 1000);

  if (nextPollAfterSuccess(regular, SLOW_PROVIDER_RESPONSE_MS - 1, now).getTime() !== regular.getTime()) {
    throw new Error("Fast polls must keep the regular schedule");
  }
  const slow = nextPollAfterSuccess(regular, 29_000, now);
  if (slow.getTime() !== now.getTime() + SLOW_PROVIDER_POLL_DELAY_MS) {
    throw new Error(`Slow polls must be delayed, got ${slow.toISOString()}`);
  }
});

Deno.test("one slow account does not hold up the rest of the batch", async () => {
  const started = Date.now();
  const finishedAt = new Map<string, number>();
  const accounts = ["slow", "a", "b", "c", "d", "e", "f", "g"];

  const results = await runWithConcurrency(
    accounts,
    { concurrency: 3, deadline: started + 1_000 },
    async (account) => {
      await new Promise((resolve) => setTimeout(resolve, account === "slow" ? 600 : 20));
      finishedAt.set(account, Date.now() - started);
      return account;
    },
  );

  if (results.length !== accounts.length) throw new Error(`Expected every account, got ${results}`);
  for (const account of accounts.filter((account) => account !== "slow")) {
    if ((finishedAt.get(account) ?? Infinity) >= 300) {
      throw new Error(`${account} waited for the slow account: ${finishedAt.get(account)} ms`);
    }
  }
});

Deno.test("no account starts after the batch deadline", async () => {
  let clock = 0;
  const started: number[] = [];
  const results = await runWithConcurrency(
    [1, 2, 3, 4, 5],
    { concurrency: 2, deadline: 2, now: () => clock },
    async (item) => {
      started.push(item);
      clock += 1;
      return item === 2 ? null : item;
    },
  );

  if (JSON.stringify(started) !== JSON.stringify([1, 2])) throw new Error(`Unexpected starts: ${started}`);
  if (JSON.stringify(results) !== JSON.stringify([1])) throw new Error(`Unexpected results: ${results}`);
});
