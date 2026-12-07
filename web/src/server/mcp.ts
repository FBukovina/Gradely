import { readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { registerAppResource, registerAppTool, RESOURCE_MIME_TYPE } from "@modelcontextprotocol/ext-apps/server";
import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import type { Hono } from "hono";
import { bodyLimit } from "hono/body-limit";
import { z } from "zod";
import {
  buildSubjectAbsenceRisks, overallStudyAverage, pragueDateString, prepareSubjectCalculation,
  shiftIsoDays, simulateSubjectGrade, subjectAverage, sumAbsenceDays,
} from "../shared/schoolMath.ts";
import type { MarksSnapshot } from "../shared/types.ts";
import { demoSchool } from "./demoSchool.ts";
import { DEFAULT_MCP_ORIGIN } from "./oauth.ts";
import { ProviderDataUnavailableError, ProviderReauthRequiredError, type SchoolProviderProxy } from "./schoolClient.ts";
import { clientIpHash, sha256Hex, SlidingWindowRateLimiter } from "./security.ts";
import type { StoredWebSession, WebDeviceStore } from "./store.ts";

const widgetUris = {
  show_grades: "ui://gradey/grades.html",
  show_timetable: "ui://gradey/timetable.html",
  absence_risk: "ui://gradey/absence.html",
  simulate_grade: "ui://gradey/simulation.html",
} as const;

const dateSchema = z.iso.date();
const subject = z.string().trim().min(1).max(120);
const language = { locale: z.enum(["cs", "en"]).optional().describe("Language for the summary and widget.") };
type Input = { locale?: "cs" | "en"; subject?: string; date?: string; mark?: string; weight?: number; from?: string; to?: string };
type Data = Record<string, unknown>;

const viewFile = () => readFile(process.env.VERCEL === "1"
  ? new URL("./mcp-widget.html", import.meta.url)
  : resolve(process.cwd(), "dist/mcp-widget/index.html"), "utf8");

export function createSchoolMcpServer(
  session: StoredWebSession, proxy: SchoolProviderProxy, now: Date, loadWidget = viewFile,
) {
  const server = new McpServer({ name: "gradey", version: "1.0.0" }, {
    instructions: "Gradey is an unofficial client of school systems. Data comes from the user's linked school account or from an explicitly selected synthetic demo. Calculated averages and simulations are estimates, not official final grades.",
  });
  const demo = session.kind === "demo" ? demoSchool(now) : null;
  const today = pragueDateString(now);
  const marks = async () => demo?.marks ?? proxy.fetchMarks(session, now);
  const absence = async () => demo?.absences ?? proxy.fetchAbsences(session, now);
  const timetable = async (date: string) => demo?.timetable(date) ?? proxy.fetchTimetable(session, date, "weekly", now);
  const homework = async () => demo?.homework ?? proxy.fetchHomeworks(session, shiftIsoDays(today, -14), shiftIsoDays(today, 45), now);
  const gradeList = (snapshot: MarksSnapshot) => snapshot.subjects.map((row) => ({
    id: row.id, name: row.subjectInfo.name, average: subjectAverage(row), markCount: row.marks.length,
  }));
  const matchesSubject = (given: string, values: string[]) => values.some((value) => value.localeCompare(given, "cs", { sensitivity: "base" }) === 0);
  const gradeData = (snapshot: MarksSnapshot) => ({ subjects: gradeList(snapshot), overallAverage: overallStudyAverage(snapshot.subjects) });
  const failure = (text: string): CallToolResult => ({ isError: true, content: [{ type: "text", text }] });

  const register = <S extends z.ZodRawShape>(
    name: string, title: string, description: string, shape: S,
    run: (input: Input, cs: boolean) => Promise<[Data, string]>,
    widget?: keyof typeof widgetUris,
  ) => {
    const inputSchema = z.object({ ...shape, ...language });
    const info = { title, description, inputSchema, annotations: { readOnlyHint: true, destructiveHint: false, openWorldHint: false } };
    const invoke = async (validated: unknown): Promise<CallToolResult> => {
      const input = validated as Input;
      const cs = input.locale === "cs";
      try {
        const [data, text] = await run(input, cs);
        return {
          content: [{ type: "text", text }],
          structuredContent: {
            ...data, fetchedAt: now.toISOString(), demo: Boolean(demo), locale: input.locale, view: widget,
          },
        };
      } catch (error) {
        if (error instanceof ProviderReauthRequiredError) {
          return failure(cs ? "Školní relace vypršela. Připojte konektor znovu v aplikaci Gradey." :
            "Your school session expired. Reconnect in the Gradey app.");
        }
        if (error instanceof ToolInputError) return failure(cs ? error.cs : error.message);
        if (error instanceof ProviderDataUnavailableError) {
          return failure(cs ? "Tento údaj není pro toto připojení EduPage dostupný." : "This data is not available for this EduPage connection.");
        }
        return failure(cs ? "Školní data se nepodařilo načíst. Zkuste to znovu." : "Could not load school data. Try again.");
      }
    };
    if (widget) {
      const uri = widgetUris[widget];
      registerAppTool(server, name, { ...info, _meta: { ui: { resourceUri: uri } } }, invoke);
      registerAppResource(server, title, uri, { mimeType: RESOURCE_MIME_TYPE }, async () => ({
        contents: [{ uri, mimeType: RESOURCE_MIME_TYPE, text: await loadWidget(),
          _meta: { ui: { domain: DEFAULT_MCP_ORIGIN, csp: { connectDomains: [], resourceDomains: [] }, prefersBorder: true } } }],
      }));
    } else {
      server.registerTool(name, info, invoke);
    }
  };

  register("get_overview", "School overview", "Read a school overview with estimated grade average, today's lessons and upcoming assignment count.", {}, async (_, cs) => {
    const [profile, snapshot, schedule, assignments] = await Promise.all([
      demo ? demo.student : proxy.fetchUser(session, now).then((user) => ({ name: user.fullName, school: user.schoolName, className: user.userClass?.abbrev ?? null })),
      marks(), timetable(today), !demo && session.provider === "eduPage" ? null : homework(),
    ]);
    const lessonsToday = (schedule.days.find((day) => day.date === today)?.lessons ?? []).map((lesson) => lesson.subjectName).filter(Boolean);
    const upcomingHomework = assignments?.homeworks.filter((item) => !item.isDone && !item.isClosed && item.dueOn && item.dueOn >= today).length ?? null;
    const average = overallStudyAverage(snapshot.subjects);
    return [{ student: profile, average, lessonsToday, upcomingHomework, date: today },
      cs ? `${profile.name}: ${lessonsToday.length} dnešních hodin.` :
        `${profile.name}: ${lessonsToday.length} lessons today.`];
  });

  register("show_grades", "Subject grades", "Read current subject grade counts and estimated averages.", {}, async (_, cs) => {
    const data = gradeData(await marks());
    const labels = data.subjects.slice(0, 12).map((entry) => entry.name + ": " + (entry.average?.toFixed(2) ?? "—")).join(", ");
    return [data, (cs ? "Odhadované průměry: " : "Estimated averages: ") + (labels || "—")];
  }, "show_grades");

  register("get_marks", "Individual marks", "Read individual marks, dates and weights for a named subject or ID.", { subject }, async (input, cs) => {
    const snapshot = await marks();
    const row = snapshot.subjects.find((item) => matchesSubject(input.subject!, [item.id, item.subjectInfo.name, item.subjectInfo.abbrev]));
    if (!row) throw new ToolInputError("Subject not found.", "Předmět nebyl nalezen.");
    const entries = row.marks.map(({ markText, markDate, weight, caption, isPoints, maxPoints }) => ({ mark: markText, date: markDate, weight, caption, isPoints, maxPoints }));
    return [{ subject: row.subjectInfo.name, marks: entries }, `${row.subjectInfo.name}: ${entries.length} ${cs ? "známek" : "marks"}.`];
  });

  register("show_timetable", "Weekly timetable", "Read lessons, times, rooms and schedule changes for the school week containing the date.", { date: dateSchema.optional() }, async (input, cs) => {
    const snapshot = await timetable(input.date ?? today);
    const days = snapshot.days.map(({ date, dayOfWeek, dayDescription, lessons }) => ({ date, dayOfWeek, dayDescription, lessons: lessons.map((lesson) => ({
      subject: lesson.subjectName, begin: lesson.hour.beginTime, end: lesson.hour.endTime,
      room: lesson.roomName ?? lesson.roomAbbrev, change: lesson.changeKind,
    })) }));
    return [{ weekStart: snapshot.weekStart, days }, (cs ? "Rozvrh týdne od " : "Timetable for week starting ") + snapshot.weekStart + "."];
  }, "show_timetable");

  register("get_absences", "Recorded absences", "Read recorded absence totals and counts by day, with an optional date range.", { from: dateSchema.optional(), to: dateSchema.optional() }, async (input, cs) => {
    const { from, to } = input;
    if (from && to && from > to) throw new ToolInputError("The start date must be before the end date.", "Datum začátku musí předcházet datu konce.");
    const days = (await absence()).absences.filter((day) => (!from || day.date.slice(0, 10) >= from) && (!to || day.date.slice(0, 10) <= to));
    const totals = sumAbsenceDays(days);
    return [{ days, totals }, cs ? `${days.length} dnů se záznamy absence.` : `${days.length} days with absence records.`];
  });

  register("absence_risk", "Absence thresholds", "Read each subject's attendance percentage, configured absence limit and estimated number of further misses to reach it.", {}, async (_, cs) => {
    if (!demo && session.provider === "eduPage") throw new ProviderDataUnavailableError();
    const risks = buildSubjectAbsenceRisks(await absence());
    const over = risks.filter((row) => row.exceedsThreshold).length;
    return [{ subjects: risks }, cs ? `${over} z ${risks.length} předmětů na limitu nebo nad ním.` : `${over} of ${risks.length} subjects at or above the configured limit.`];
  }, "absence_risk");

  register("get_homework", "Homework assignments", "Read homework titles, instructions, due dates and completion status from the past two weeks through the next 45 days.", {}, async (_, cs) => {
    const assignments = (await homework()).homeworks.map(({ title, subjectName, content, notice, dueOn, isDone, isClosed }) => ({
      title, subject: subjectName, instructions: content, notice, dueDate: dueOn, completed: isDone, closed: isClosed,
    }));
    return [{ assignments }, cs ? `${assignments.length} domácích úkolů.` : `${assignments.length} homework assignments.`];
  });

  register("simulate_grade", "Simulate a grade", "Estimate the effect of one hypothetical weighted grade on a subject average, without changing school records.", {
    subject, mark: z.enum(["1", "1-", "2", "2-", "3", "3-", "4", "4-", "5"]), weight: z.number().int().min(1).max(10),
  }, async (input, cs) => {
    const row = (await marks()).subjects.find((item) => matchesSubject(input.subject!, [item.id, item.subjectInfo.name, item.subjectInfo.abbrev]));
    if (!row) throw new ToolInputError("Subject not found.", "Předmět nebyl nalezen.");
    if (row.pointsOnly) throw new ToolInputError("This subject is graded with points only.", "Tento předmět používá pouze body.");
    const result = simulateSubjectGrade(prepareSubjectCalculation(row), input.mark!, input.weight!);
    if (!result) throw new ToolInputError("This mark cannot be simulated.", "Tuto známku nelze simulovat.");
    return [{ subject: row.subjectInfo.name, mark: input.mark, weight: input.weight, ...result },
      `${row.subjectInfo.name}: ${cs ? "odhad průměru" : "estimated average"} ${result.estimatedAverage.toFixed(2)}.`];
  }, "simulate_grade");
  return server;
}

class ToolInputError extends Error {
  constructor(message: string, readonly cs: string) { super(message); }
}

export function mountMcp(app: Hono, options: {
  store: WebDeviceStore; proxy: SchoolProviderProxy; metadataUrl: string; resource: string;
  now: () => Date; loadWidget?: () => Promise<string>;
}) {
  const rate = new SlidingWindowRateLimiter(180, 60_000);
  app.use("/mcp", bodyLimit({ maxSize: 128 * 1024 }));
  app.all("/mcp", async (c) => {
    c.header("Cache-Control", "no-store");
    const now = options.now();
    if (!rate.allow(clientIpHash(c.req.raw), now.getTime())) {
      return c.json({ error: "Too many MCP requests" }, 429, { "Retry-After": "60" });
    }
    const unauthorized = () => c.json({ error: "OAuth authorization is required" }, 401, {
      "WWW-Authenticate": 'Bearer resource_metadata="' + options.metadataUrl + '", scope="school:read"',
    });
    const bearer = /^Bearer ([A-Za-z0-9_-]{43})$/i.exec(c.req.header("Authorization") ?? "")?.[1];
    if (!bearer || !options.store.oauth) return unauthorized();
    try {
      const session = await options.store.oauth("oauth-session", { hash: sha256Hex(bearer), resource: options.resource });
      if (!session || (session.kind !== "ai_connector" && session.kind !== "demo")) return unauthorized();
      if (c.req.method !== "POST") return c.body(null, 405, { Allow: "POST" });
      const server = createSchoolMcpServer(session, options.proxy, now, options.loadWidget);
      const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
      try {
        await server.connect(transport);
        return await transport.handleRequest(c.req.raw);
      } finally {
        await server.close();
      }
    } catch {
      return c.json({ error: "Gradey MCP is temporarily unavailable" }, 503);
    }
  });
}
