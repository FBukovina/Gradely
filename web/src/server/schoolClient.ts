import type {
  AbsenceSnapshot,
  HomeworkItem,
  HomeworkSnapshot,
  MarkItem,
  MarksSnapshot,
  SchoolOverviewResponse,
  SubjectMarks,
  TimetableKind,
  TimetableWeek,
  UserProfile,
} from "../shared/types.ts";
import {
  mapRawTimetableToWeek,
  mondayOfWeek,
  pragueDateString,
  shiftIsoDays,
} from "../shared/schoolMath.ts";
import {
  requireProviderHost,
  requireSafeProviderURL,
  schoolProviderFetch,
  sha256Hex,
} from "./security.ts";
import type { StoredWebSession, WebDeviceStore } from "./store.ts";

// Bakaláři's IIS servers answer HTTP 500 to Accept-Language: * (see poll-new-marks/index.ts).
const BAKALARI_ACCEPT_LANGUAGE = "cs-CZ";
const ACCESS_TOKEN_REFRESH_SKEW_MS = 5 * 60 * 1000;
const SCHOOL_REQUEST_TIMEOUT_MS = 18_000;
// School URLs are user-supplied, so a response is counted while it streams.
const MAX_SCHOOL_RESPONSE_BYTES = 4 * 1024 * 1024;
const MAX_TOKEN_RESPONSE_BYTES = 64 * 1024;
// Waits between re-reads of the stored secret after Bakaláři rejects a
// refresh token another server instance may have redeemed a moment earlier.
const REFRESH_RACE_RECHECK_MS = [300, 700, 1500];
// Semester timetables for absence estimates: a few weeks at a time, and kept
// briefly so repeated questions don't refetch the whole semester. A week two
// weeks past its Monday rarely changes (the app calls that settled).
const TIMETABLE_WEEK_CONCURRENCY = 4;
const TIMETABLE_WEEK_FRESH_MS = 15 * 60 * 1000;
const TIMETABLE_WEEK_SETTLED_MS = 12 * 60 * 60 * 1000;
const TIMETABLE_WEEK_SETTLED_AFTER_DAYS = 14;
const TIMETABLE_WEEK_CACHE_LIMIT = 600;

export class ProviderReauthRequiredError extends Error {
  constructor(message = "School session expired. Re-link this browser from Gradey.") {
    super(message);
  }
}

export type FetchLike = typeof fetch;

export interface TimetableWeeksResult {
  weeks: TimetableWeek[];
  /** Mondays of the weeks that couldn't be loaded. */
  failedWeekStarts: string[];
}

interface BakalariTokens {
  accessToken: string;
  refreshToken: string;
  tokenType: string;
  expiresIn: number;
}

export class SchoolProviderProxy {
  // Per-session single-flight lock so concurrent requests never redeem the same
  // single-use Bakaláři refresh token in parallel.
  private readonly refreshLocks = new Map<string, Promise<Record<string, unknown>>>();
  // Actual timetables by session and week, for absence estimates.
  private readonly timetableWeekCache = new Map<string, { week: TimetableWeek; fetchedAt: number }>();

  constructor(
    private readonly store: WebDeviceStore,
    private readonly fetchImpl: FetchLike = schoolProviderFetch,
    private readonly refreshRaceRecheckMs: readonly number[] = REFRESH_RACE_RECHECK_MS,
  ) {}

  async fetchOverview(
    session: StoredWebSession,
    now: Date = new Date(),
  ): Promise<SchoolOverviewResponse> {
    const weekStart = mondayOfWeek(now);
    const hwFrom = shiftIsoDays(pragueDateString(now), -14);
    const hwTo = shiftIsoDays(pragueDateString(now), 45);

    // Pre-warm/refresh the session secret once BEFORE firing parallel school API calls!
    await this.ensureValidSecret(session, false, now);

    const partialErrors: SchoolOverviewResponse["partialErrors"] = {};

    const [userRes, marksRes, absenceRes, timetableRes, hwRes] = await Promise.allSettled([
      this.fetchUser(session, now),
      this.fetchMarks(session, now),
      this.fetchAbsences(session, now),
      this.fetchTimetable(session, weekStart, "weekly", now),
      this.fetchHomeworks(session, hwFrom, hwTo, now),
    ]);

    const unwrap = <T>(
      res: PromiseSettledResult<T>,
      key: keyof SchoolOverviewResponse["partialErrors"],
      fallback: T,
    ): T => {
      if (res.status === "fulfilled") return res.value;
      if (res.reason instanceof ProviderReauthRequiredError) {
        throw res.reason;
      }
      partialErrors[key] =
        res.reason instanceof Error ? res.reason.message : "Failed to load section";
      return fallback;
    };

    // If every core section failed, surface the error rather than rendering empty lists.
    if (
      marksRes.status === "rejected" &&
      timetableRes.status === "rejected" &&
      userRes.status === "rejected"
    ) {
      throw marksRes.reason instanceof Error
        ? marksRes.reason
        : new Error("Could not reach school server");
    }

    if (
      marksRes.status === "rejected" &&
      marksRes.reason instanceof ProviderReauthRequiredError
    ) {
      throw marksRes.reason;
    }

    return {
      fetchedAt: now.toISOString(),
      user: unwrap(userRes, "user", null),
      marks: unwrap(marksRes, "marks", { subjects: [] }),
      absences: unwrap(absenceRes, "absences", {
        percentageThreshold: null,
        absences: [],
        absencesPerSubject: [],
      }),
      timetable: unwrap(timetableRes, "timetable", null),
      homeworks: unwrap(hwRes, "homeworks", { homeworks: [] }),
      partialErrors,
    };
  }

  async fetchUser(session: StoredWebSession, now: Date = new Date()): Promise<UserProfile> {
    if (session.provider === "eduPage") {
      const secret = await this.ensureValidSecret(session, false, now);
      const edu = (secret.eduPage ?? {}) as Record<string, any>;
      const student = edu.activeStudent as Record<string, any> | undefined;
      return {
        userUID: String(student?.id ?? edu.userID ?? session.providerUserId ?? "student"),
        fullName: String(student?.fullName ?? session.studentName),
        userClass: student?.className
          ? {
              id: String(student.classID ?? student.className),
              abbrev: String(student.className),
              name: String(student.className),
            }
          : null,
        schoolName: session.schoolName,
        userType: "student",
        userTypeText: "Student",
        studyYear: null,
      };
    }

    const raw = await this.bakalariGet(session, "api/3/user", {}, now);
    const cls = raw.Class;
    const rawSchool =
      displayableSchoolName(raw.SchoolOrganizationName) ??
      displayableSchoolName(raw.SchoolName) ??
      session.schoolName;
    return {
      userUID: String(raw.UserUID ?? session.providerUserId ?? ""),
      fullName: String(raw.FullName ?? session.studentName),
      userClass: cls
        ? {
            id: String(cls.Id ?? ""),
            abbrev: String(cls.Abbrev ?? ""),
            name: cls.Name ? String(cls.Name) : null,
          }
        : null,
      schoolName: rawSchool,
      userType: String(raw.UserType ?? "student"),
      userTypeText: String(raw.UserTypeText ?? "Student"),
      studyYear: typeof raw.StudyYear === "number" ? raw.StudyYear : null,
    };
  }

  async fetchMarks(session: StoredWebSession, now: Date = new Date()): Promise<MarksSnapshot> {
    if (session.provider === "eduPage") {
      const secret = await this.ensureValidSecret(session, false, now);
      const baseURL = canonicalSchoolDirectoryURL(
        requireSafeProviderURL(secret.baseURL ?? session.baseURL, "School URL"),
      );
      requireProviderHost("eduPage", baseURL);
      const raw = await this.fetchEduPageMarksRaw(secret, baseURL);
      return normalizeMarksResponse(raw);
    }
    const raw = await this.bakalariGet(session, "api/3/marks", {}, now);
    return normalizeMarksResponse(raw);
  }

  async fetchAbsences(session: StoredWebSession, now: Date = new Date()): Promise<AbsenceSnapshot> {
    if (session.provider === "eduPage") {
      return {
        percentageThreshold: null,
        absences: [],
        absencesPerSubject: [],
      };
    }
    const raw = await this.bakalariGet(session, "api/3/absence/student", {}, now);
    return normalizeAbsenceResponse(raw);
  }

  async fetchTimetable(
    session: StoredWebSession,
    dateOrMonday: string,
    kind: TimetableKind = "weekly",
    now: Date = new Date(),
  ): Promise<TimetableWeek> {
    const monday = mondayOfWeek(dateOrMonday);
    if (session.provider === "eduPage") {
      return { weekStart: monday, kind, hours: [], days: [] };
    }
    const raw =
      kind === "permanent"
        ? await this.bakalariGet(session, "api/3/timetable/permanent", {}, now)
        : await this.bakalariGet(session, "api/3/timetable/actual", { date: monday }, now);
    return mapRawTimetableToWeek(raw, monday, kind, now);
  }

  /**
   * Actual timetables of many weeks, for estimating absence per subject.
   * A week that fails is reported, not thrown, unless the school session
   * itself has to be linked again.
   */
  async fetchTimetableWeeks(
    session: StoredWebSession,
    weekStarts: string[],
    now: Date = new Date(),
  ): Promise<TimetableWeeksResult> {
    if (session.provider === "eduPage") return { weeks: [], failedWeekStarts: [] };
    const nowMs = now.getTime();
    const settledBefore = shiftIsoDays(pragueDateString(now), -TIMETABLE_WEEK_SETTLED_AFTER_DAYS);
    const results = new Map<string, TimetableWeek>();
    const failed: string[] = [];
    const missing: string[] = [];

    for (const weekStart of weekStarts) {
      const cached = this.timetableWeekCache.get(`${session.id}|${weekStart}`);
      const maxAge = weekStart <= settledBefore ? TIMETABLE_WEEK_SETTLED_MS : TIMETABLE_WEEK_FRESH_MS;
      if (cached && nowMs - cached.fetchedAt < maxAge) results.set(weekStart, cached.week);
      else missing.push(weekStart);
    }

    let next = 0;
    let reauth: ProviderReauthRequiredError | null = null;
    const worker = async () => {
      while (next < missing.length && !reauth) {
        const weekStart = missing[next++];
        if (weekStart === undefined) break;
        try {
          const week = await this.fetchTimetable(session, weekStart, "weekly", now);
          results.set(weekStart, week);
          this.rememberTimetableWeek(`${session.id}|${weekStart}`, week, nowMs);
        } catch (error) {
          if (error instanceof ProviderReauthRequiredError) reauth = error;
          else failed.push(weekStart);
        }
      }
    };
    await Promise.all(
      Array.from({ length: Math.min(TIMETABLE_WEEK_CONCURRENCY, missing.length) }, worker),
    );
    if (reauth) throw reauth;

    return {
      weeks: weekStarts.flatMap((weekStart) => results.get(weekStart) ?? []),
      failedWeekStarts: failed.sort(),
    };
  }

  private rememberTimetableWeek(key: string, week: TimetableWeek, fetchedAt: number) {
    this.timetableWeekCache.delete(key);
    this.timetableWeekCache.set(key, { week, fetchedAt });
    while (this.timetableWeekCache.size > TIMETABLE_WEEK_CACHE_LIMIT) {
      const oldest = this.timetableWeekCache.keys().next().value;
      if (oldest === undefined) break;
      this.timetableWeekCache.delete(oldest);
    }
  }

  async fetchHomeworks(
    session: StoredWebSession,
    from: string,
    to: string,
    now: Date = new Date(),
  ): Promise<HomeworkSnapshot> {
    if (session.provider === "eduPage") {
      return { homeworks: [] };
    }
    const raw = await this.bakalariGet(
      session,
      "api/3/homeworks",
      { from: from.slice(0, 10), to: to.slice(0, 10) },
      now,
    );
    return normalizeHomeworkResponse(raw);
  }

  // MARK: - Bakaláři Authenticated Request + Atomic Single-Flight Refresh

  private async bakalariGet(
    session: StoredWebSession,
    path: string,
    query: Record<string, string>,
    now: Date,
  ): Promise<Record<string, any>> {
    let secret = await this.ensureValidSecret(session, false, now);
    const baseURL = canonicalSchoolDirectoryURL(
      requireSafeProviderURL(secret.baseURL ?? session.baseURL, "School URL"),
    );

    let response = await this.sendBakalariGet(baseURL, path, query, secret);
    if (response.status === 401) {
      secret = await this.ensureValidSecret(session, true, now);
      response = await this.sendBakalariGet(baseURL, path, query, secret);
    }

    if (response.status === 401) {
      await this.store.revokeSessionByBrowser(session, "provider_token_rejected", now);
      throw new ProviderReauthRequiredError();
    }
    if (!response.ok) {
      throw new Error(`School server responded with HTTP ${response.status}`);
    }
    return JSON.parse(await readLimitedText(response, MAX_SCHOOL_RESPONSE_BYTES)) as Record<string, any>;
  }

  private async sendBakalariGet(
    baseURL: string,
    path: string,
    query: Record<string, string>,
    secret: Record<string, unknown>,
  ): Promise<Response> {
    const cleanRelPath = path.replace(/^\/+/, "");
    const url = new URL(cleanRelPath, canonicalSchoolDirectoryURL(baseURL));
    for (const [k, v] of Object.entries(query)) {
      url.searchParams.set(k, v);
    }
    return await this.fetchImpl(url.toString(), {
      method: "GET",
      headers: {
        Authorization: `${String(secret.tokenType || "Bearer")} ${String(secret.accessToken ?? "")}`,
        Accept: "application/json",
        "Accept-Language": BAKALARI_ACCEPT_LANGUAGE,
      },
      redirect: "error",
      signal: AbortSignal.timeout(SCHOOL_REQUEST_TIMEOUT_MS),
    });
  }

  /**
   * Makes sure the school still accepts this session's tokens, refreshing them
   * when they are due. Throws ProviderReauthRequiredError (and revokes the
   * session) when the school has signed it out.
   */
  async checkSchoolSession(session: StoredWebSession, now: Date = new Date()): Promise<void> {
    await this.ensureValidSecret(session, false, now);
  }

  private async ensureValidSecret(
    session: StoredWebSession,
    forceRefresh: boolean,
    now: Date,
  ): Promise<Record<string, unknown>> {
    const secret = await this.store.readSessionProviderSecret(session);
    if (!secret) {
      throw new ProviderReauthRequiredError();
    }
    if (session.provider !== "bakalari") {
      return secret;
    }

    const expiresAtMs = Date.parse(String(secret.expiresAt ?? ""));
    const needsRefresh =
      forceRefresh ||
      !Number.isFinite(expiresAtMs) ||
      expiresAtMs <= now.getTime() + ACCESS_TOKEN_REFRESH_SKEW_MS;

    if (!needsRefresh) {
      return secret;
    }

    const existingTask = this.refreshLocks.get(session.id);
    if (existingTask) {
      return await existingTask;
    }

    const refreshPromise = this.performBakalariRefresh(session, now).finally(() => {
      this.refreshLocks.delete(session.id);
    });
    this.refreshLocks.set(session.id, refreshPromise);
    return await refreshPromise;
  }

  private async performBakalariRefresh(
    session: StoredWebSession,
    now: Date,
  ): Promise<Record<string, unknown>> {
    const current = await this.store.readSessionProviderSecret(session);
    if (!current) {
      throw new ProviderReauthRequiredError();
    }
    const baseURL = canonicalSchoolDirectoryURL(
      requireSafeProviderURL(current.baseURL ?? session.baseURL, "School URL"),
    );
    const refreshToken = String(current.refreshToken ?? "").trim();
    if (!refreshToken) {
      await this.store.revokeSessionByBrowser(session, "missing_refresh_token", now);
      throw new ProviderReauthRequiredError();
    }

    const body = new URLSearchParams({
      client_id: "ANDR",
      grant_type: "refresh_token",
      refresh_token: refreshToken,
    });

    const response = await this.fetchImpl(new URL("api/login", baseURL).toString(), {
      method: "POST",
      headers: {
        Accept: "application/json",
        "Accept-Language": BAKALARI_ACCEPT_LANGUAGE,
        "Content-Type": "application/x-www-form-urlencoded; charset=utf-8",
      },
      body,
      redirect: "error",
      signal: AbortSignal.timeout(SCHOOL_REQUEST_TIMEOUT_MS),
    });

    if (response.status === 400 || response.status === 401) {
      const rotatedElsewhere = await this.secretRotatedElsewhere(session, refreshToken);
      if (rotatedElsewhere) return rotatedElsewhere;
      await this.store.revokeSessionByBrowser(session, "bakalari_refresh_rejected", now);
      throw new ProviderReauthRequiredError();
    }
    if (!response.ok) {
      throw new Error(`School token refresh failed with HTTP ${response.status}`);
    }

    const tokens = parseBakalariTokens(
      JSON.parse(await readLimitedText(response, MAX_TOKEN_RESPONSE_BYTES)),
    );
    const nextSecret: Record<string, unknown> = {
      provider: "bakalari",
      baseURL,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      tokenType: tokens.tokenType,
      expiresAt: new Date(now.getTime() + tokens.expiresIn * 1000).toISOString(),
      webSessionEstablishedAt:
        typeof current.webSessionEstablishedAt === "string"
          ? current.webSessionEstablishedAt
          : now.toISOString(),
    };

    await this.store.updateSessionProviderSecret(session, nextSecret);
    return nextSecret;
  }

  /**
   * The refresh lock only covers one server instance. Two instances (two
   * assistant tool calls at once, say) can redeem the same single-use refresh
   * token; the loser gets a rejection while the winner is still saving the
   * new tokens. Waiting briefly for that save keeps the session alive.
   */
  private async secretRotatedElsewhere(
    session: StoredWebSession,
    usedRefreshToken: string,
  ): Promise<Record<string, unknown> | null> {
    for (let attempt = 0; ; attempt += 1) {
      const latest = await this.store.readSessionProviderSecret(session);
      if (!latest) return null;
      const latestRefresh = String(latest.refreshToken ?? "").trim();
      if (latestRefresh && latestRefresh !== usedRefreshToken) return latest;
      const waitMs = this.refreshRaceRecheckMs[attempt];
      if (waitMs == null) return null;
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
  }

  private async fetchEduPageMarksRaw(
    secret: Record<string, unknown>,
    baseURL: string,
  ): Promise<Record<string, any>> {
    const eduPage = (secret.eduPage ?? {}) as Record<string, any>;
    const sessionID = String(eduPage.sessionID ?? "").trim();
    if (!sessionID) throw new ProviderReauthRequiredError();

    const url = new URL("znamky/", baseURL);
    url.searchParams.set("barNoSkin", "1");
    const response = await this.fetchImpl(url.toString(), {
      headers: {
        Accept: "text/html,application/xhtml+xml",
        Cookie: `PHPSESSID=${sessionID}`,
      },
      redirect: "error",
      signal: AbortSignal.timeout(SCHOOL_REQUEST_TIMEOUT_MS),
    });
    if (response.status === 401 || response.status === 403) {
      throw new ProviderReauthRequiredError();
    }
    if (!response.ok) throw new Error(`EduPage responded with HTTP ${response.status}`);
    const text = await readLimitedText(response, MAX_SCHOOL_RESPONSE_BYTES);
    if (
      text.includes("cmd=MainLogin") ||
      (text.includes('name="username"') && text.includes('name="password"'))
    ) {
      throw new ProviderReauthRequiredError();
    }
    return { Subjects: [] };
  }
}

async function readLimitedText(response: Response, maxBytes: number): Promise<string> {
  const declared = Number(response.headers.get("content-length") ?? "");
  if (Number.isFinite(declared) && declared > maxBytes) {
    await response.body?.cancel().catch(() => {});
    throw new Error("School server response is too large");
  }
  if (!response.body) return "";
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new Error("School server response is too large");
    }
    chunks.push(value);
  }
  return new TextDecoder().decode(Buffer.concat(chunks));
}

function canonicalSchoolDirectoryURL(rawBaseURL: string): string {
  const url = new URL(rawBaseURL.trim());
  const normalizedPath = url.pathname.replace(/\/{2,}/g, "/");
  url.pathname = normalizedPath.endsWith("/") ? normalizedPath : `${normalizedPath}/`;
  return url.toString();
}

function parseBakalariTokens(raw: unknown): BakalariTokens {
  const rec = raw && typeof raw === "object" ? (raw as Record<string, any>) : {};
  const accessToken = String(rec.access_token ?? rec.accessToken ?? "").trim();
  const refreshToken = String(rec.refresh_token ?? rec.refreshToken ?? "").trim();
  const tokenType = String(rec.token_type ?? rec.tokenType ?? "Bearer").trim() || "Bearer";
  const expiresIn = Number(rec.expires_in ?? rec.expiresIn ?? 0);
  if (!accessToken || !refreshToken || !Number.isFinite(expiresIn) || expiresIn <= 0) {
    throw new Error("Invalid Bakaláři token response");
  }
  return { accessToken, refreshToken, tokenType, expiresIn };
}

function displayableSchoolName(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const normalized = trimmed
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
  if (normalized === "nazev skoly") return null;
  return trimmed;
}

function normalizeMarksResponse(raw: Record<string, any>): MarksSnapshot {
  const rawSubjects = Array.isArray(raw.Subjects ?? raw.subjects)
    ? (raw.Subjects ?? raw.subjects)
    : [];

  const subjects: SubjectMarks[] = rawSubjects.map((s: any) => {
    const info = s.Subject ?? s.subjectInfo ?? {};
    const subjectID = String(info.Id ?? info.id ?? "");
    const rawMarks = Array.isArray(s.Marks ?? s.marks) ? (s.Marks ?? s.marks) : [];
    const marks: MarkItem[] = rawMarks.map((m: any) => {
      const markDate = String(m.MarkDate ?? m.markDate ?? "");
      const markText = String(m.MarkText ?? m.markText ?? "");
      const type = String(m.Type ?? m.type ?? "");
      const typeNote = m.TypeNote ?? m.typeNote ?? null;
      const caption = m.Caption ?? m.caption ?? null;
      const theme = m.Theme ?? m.theme ?? null;
      const rawWeight = m.Weight ?? m.weight;
      const weight =
        typeof rawWeight === "number"
          ? rawWeight
          : typeof rawWeight === "string" && rawWeight.trim()
            ? Number(rawWeight.replace(",", "."))
            : null;
      const isPoints = Boolean(m.IsPoints ?? m.isPoints ?? false);
      const pointsText = m.PointsText ?? m.pointsText ?? null;
      const maxPoints =
        typeof (m.MaxPoints ?? m.maxPoints) === "number"
          ? Number(m.MaxPoints ?? m.maxPoints)
          : null;
      const providerId = String(m.Id ?? m.id ?? "").trim();
      const id =
        providerId ||
        `local-mark-${sha256Hex(
          [subjectID, markDate, markText, type, caption ?? "", theme ?? "", String(weight)].join("|"),
        ).slice(0, 24)}`;

      return {
        id,
        markDate,
        editDate: m.EditDate ?? m.editDate ?? null,
        caption: caption ? String(caption) : null,
        theme: theme ? String(theme) : null,
        markText,
        teacherID: m.TeacherId ?? m.teacherID ?? null,
        type,
        typeNote: typeNote ? String(typeNote) : null,
        weight: weight != null && Number.isFinite(weight) ? weight : null,
        subjectID: String(m.SubjectId ?? m.subjectID ?? subjectID),
        isNew: Boolean(m.IsNew ?? m.isNew ?? false),
        isPoints,
        calculatedMarkText: m.CalculatedMarkText ?? m.calculatedMarkText ?? null,
        classRankText: m.ClassRankText ?? m.classRankText ?? null,
        pointsText: pointsText ? String(pointsText) : null,
        maxPoints,
      };
    });

    return {
      id: subjectID,
      subjectInfo: {
        id: subjectID,
        abbrev: String(info.Abbrev ?? info.abbrev ?? "").trim(),
        name: String(info.Name ?? info.name ?? "").trim(),
      },
      marks,
      averageText: s.AverageText != null ? String(s.AverageText).trim() || null : null,
      temporaryMark: s.TemporaryMark != null ? String(s.TemporaryMark).trim() || null : null,
      subjectNote: s.SubjectNote != null ? String(s.SubjectNote).trim() || null : null,
      temporaryMarkNote:
        s.TemporaryMarkNote != null ? String(s.TemporaryMarkNote).trim() || null : null,
      pointsOnly: Boolean(s.PointsOnly ?? s.pointsOnly ?? false),
      markPredictionEnabled: Boolean(s.MarkPredictionEnabled ?? s.markPredictionEnabled ?? false),
    };
  });

  return { subjects };
}

function normalizeAbsenceResponse(raw: Record<string, any>): AbsenceSnapshot {
  const threshold =
    typeof raw.PercentageThreshold === "number" ? raw.PercentageThreshold : null;
  const absences = Array.isArray(raw.Absences)
    ? raw.Absences.map((d: any) => ({
        date: String(d.Date ?? ""),
        unsolved: Number(d.Unsolved ?? 0),
        ok: Number(d.Ok ?? 0),
        missed: Number(d.Missed ?? 0),
        late: Number(d.Late ?? 0),
        soon: Number(d.Soon ?? 0),
        school: Number(d.School ?? 0),
        distanceTeaching: Number(d.DistanceTeaching ?? 0),
      }))
    : [];
  const absencesPerSubject = Array.isArray(raw.AbsencesPerSubject)
    ? raw.AbsencesPerSubject.map((s: any) => ({
        subjectName: String(s.SubjectName ?? "").trim(),
        lessonsCount: Number(s.LessonsCount ?? 0),
        base: Number(s.Base ?? 0),
        late: Number(s.Late ?? 0),
        soon: Number(s.Soon ?? 0),
        school: Number(s.School ?? 0),
        distanceTeaching: Number(s.DistanceTeaching ?? 0),
      }))
    : [];
  return { percentageThreshold: threshold, absences, absencesPerSubject };
}

function normalizeHomeworkResponse(raw: Record<string, any>): HomeworkSnapshot {
  const list = Array.isArray(raw.Homeworks) ? raw.Homeworks : [];
  const homeworks: HomeworkItem[] = list.map((hw: any) => {
    const content = String(hw.Content ?? "").trim();
    const firstLine = content.split(/\r?\n/).find((l: string) => l.trim().length > 0)?.trim() ?? "";
    const subjectName = hw.Subject?.Name ? String(hw.Subject.Name).trim() : null;
    const subjectAbbrev = hw.Subject?.Abbrev ? String(hw.Subject.Abbrev).trim() : null;
    return {
      id: String(hw.ID ?? hw.Id ?? ""),
      subjectID: hw.Subject?.Id ? String(hw.Subject.Id).trim() : null,
      subjectName,
      subjectAbbrev,
      teacherName: hw.Teacher?.Name ? String(hw.Teacher.Name).trim() : null,
      title: firstLine || subjectName || subjectAbbrev || "Homework",
      content,
      notice: hw.Notice ? String(hw.Notice).trim() || null : null,
      assignedOn: hw.DateStart ? String(hw.DateStart) : null,
      dueOn: hw.DateEnd ? String(hw.DateEnd) : null,
      isDone: Boolean(hw.Done ?? false),
      isClosed: Boolean(hw.Closed ?? false),
      isElectronic: Boolean(hw.Electronic ?? false),
      attachments: Array.isArray(hw.Attachments)
        ? hw.Attachments.map((a: any) => ({
            id: String(a.Id ?? ""),
            name: String(a.Name ?? a.Id ?? "Attachment").trim(),
            size: typeof a.Size === "number" && a.Size > 0 ? a.Size : null,
          }))
        : [],
    };
  });
  return { homeworks };
}
