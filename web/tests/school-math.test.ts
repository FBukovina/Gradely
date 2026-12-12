import { describe, expect, it } from "vitest";
import { parseMarkValue, prepareSubjectCalculation } from "../src/shared/schoolMath.ts";

describe("schoolMath minus mark parsing", () => {
  it("parses minus marks as +0.50 instead of +0.70", () => {
    expect(parseMarkValue("1-")).toBe(1.5);
    expect(parseMarkValue("2-")).toBe(2.5);
    expect(parseMarkValue("3-")).toBe(3.5);
    expect(parseMarkValue("4-")).toBe(4.5);
    expect(parseMarkValue("5-")).toBe(5.5);
  });

  it("uses 1.50 for 1- in weighted average calculations", () => {
    const prepared = prepareSubjectCalculation({
      id: "math",
      subjectInfo: { id: "math", abbrev: "M", name: "Matematika" },
      averageText: null,
      temporaryMark: null,
      subjectNote: null,
      temporaryMarkNote: null,
      pointsOnly: false,
      markPredictionEnabled: false,
      marks: [
        {
          id: "m1",
          markDate: "2026-11-10",
          editDate: null,
          caption: "Test",
          theme: null,
          markText: "1-",
          teacherID: null,
          type: "X",
          typeNote: null,
          weight: 1,
          subjectID: "math",
          isNew: false,
          isPoints: false,
          calculatedMarkText: null,
          pointsText: null,
          maxPoints: null,
          classRankText: null,
        },
      ],
    });
    expect(prepared.calculatedAverage).toBe(1.5);
  });
});
