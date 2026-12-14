import { eligibleTransaction, testFlightApproval } from "./connector-beta.ts";

Deno.test("TestFlight eligibility checks the app, receipt type, version and lifetime", () => {
  const now = Date.now();
  const tx = {
    receiptType: "Sandbox",
    applicationVersion: "7",
    bundleId: "com.bukovinafilip.BakalariMarks",
    receiptCreationDate: now,
  };
  if (!eligibleTransaction(tx, now)) throw new Error("expected beta");
  for (const change of [
    { receiptType: "Production" }, { receiptType: "Xcode" }, { bundleId: "another.app" },
    { applicationVersion: "2.10.1" }, { receiptCreationDate: now - 91 * 86_400_000 },
    { receiptCreationDate: now + 3600000 }, { receiptCreationDate: undefined },
  ]) {
    if (eligibleTransaction({ ...tx, ...change }, now)) throw new Error(JSON.stringify(change));
  }
});

Deno.test("An app-reported version or unsigned receipt is never beta authorization", async () => {
  for (const input of [null, true, "7", {}, "e30.e30.invalid", "x".repeat(20000)]) {
    if (await testFlightApproval(input, Date.now())) throw new Error("expected rejection");
  }
});
