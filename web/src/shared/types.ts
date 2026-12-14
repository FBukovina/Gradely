// Shared domain models mirroring Gradey's Swift models (BakalariModels, TimetableModels, HomeworkModels).

export type SchoolProvider = "bakalari" | "eduPage";

export type GradeBand = "excellent" | "good" | "average" | "poor" | "neutral";

export type AbsenceRiskLevel =
  | "unavailable"
  | "safe"
  | "watch"
  | "high"
  | "overLimit";

export type LessonChangeKind =
  | "none"
  | "canceled"
  | "substitution"
  | "roomChanged"
  | "added";

export type DayType =
  | "workDay"
  | "weekend"
  | "celebration"
  | "holiday"
  | "directorDay"
  | "undefined";

export type TimetableKind = "weekly" | "permanent";

export interface ClassInfo {
  id: string;
  abbrev: string;
  name: string | null;
}

export interface UserProfile {
  userUID: string;
  fullName: string;
  userClass: ClassInfo | null;
  schoolName: string | null;
  userType: string;
  userTypeText: string;
  studyYear: number | null;
}

export interface MarkItem {
  id: string;
  markDate: string;
  editDate: string | null;
  caption: string | null;
  theme: string | null;
  markText: string;
  teacherID: string | null;
  type: string;
  typeNote: string | null;
  weight: number | null;
  subjectID: string;
  isNew: boolean;
  isPoints: boolean;
  calculatedMarkText: string | null;
  classRankText: string | null;
  pointsText: string | null;
  maxPoints: number | null;
}

export interface SubjectInfo {
  id: string;
  abbrev: string;
  name: string;
}

export interface SubjectMarks {
  id: string;
  subjectInfo: SubjectInfo;
  marks: MarkItem[];
  averageText: string | null;
  temporaryMark: string | null;
  subjectNote: string | null;
  temporaryMarkNote: string | null;
  pointsOnly: boolean;
  markPredictionEnabled: boolean;
}

export interface MarksSnapshot {
  subjects: SubjectMarks[];
}

export interface AbsenceDay {
  date: string;
  unsolved: number;
  ok: number;
  missed: number;
  late: number;
  soon: number;
  school: number;
  distanceTeaching: number;
}

export interface AbsencePerSubject {
  subjectName: string;
  lessonsCount: number;
  base: number;
  late: number;
  soon: number;
  school: number;
  distanceTeaching: number;
}

/** Where per-subject absence comes from: Bakaláři, an estimate from the timetable, or nowhere. */
export type AbsenceSubjectsSource = "school" | "timetable" | "unavailable";

export interface UnassignedAbsenceDay {
  date: string;
  /** Lessons missed that day by Bakaláři's count. */
  missedLessons: number;
  /** The day's taught lessons, any of which could be the missed ones. */
  lessons: { hour: string; subject: string }[];
}

export interface AbsenceSnapshot {
  percentageThreshold: number | null;
  absences: AbsenceDay[];
  absencesPerSubject: AbsencePerSubject[];
  /** Set by /api/school/absences, which estimates the subjects when the school hides them. */
  subjectsSource?: AbsenceSubjectsSource;
  /** Days missed only in part, left out of the estimate. */
  unassignedDays?: UnassignedAbsenceDay[];
  /** Mondays of weeks whose timetable couldn't be loaded for the estimate. */
  missingWeekStarts?: string[];
}

export interface TimetableHour {
  id: number;
  caption: string;
  beginTime: string;
  endTime: string;
}

export interface TimetableChange {
  changeSubject: string | null;
  day: string | null;
  hours: string | null;
  changeType: string | null;
  description: string | null;
  time: string | null;
  typeAbbrev: string | null;
  typeName: string | null;
}

export interface ScheduledLesson {
  id: string;
  hour: TimetableHour;
  subjectID: string | null;
  subjectName: string | null;
  subjectAbbrev: string | null;
  teacherName: string | null;
  teacherAbbrev: string | null;
  roomName: string | null;
  roomAbbrev: string | null;
  groups: string[];
  cycles: string[];
  theme: string | null;
  hasHomework: boolean;
  homeworkIDs: string[];
  change: TimetableChange | null;
  changeKind: LessonChangeKind;
}

export interface ScheduledDay {
  id: string;
  date: string | null;
  dayOfWeek: number;
  dayType: DayType;
  dayDescription: string;
  lessons: ScheduledLesson[];
  isToday: boolean;
}

export interface TimetableEntityRef {
  id: string;
  abbrev: string;
  name: string;
}

export interface TimetableWeek {
  weekStart: string;
  kind: TimetableKind;
  hours: TimetableHour[];
  days: ScheduledDay[];
  /** The week's subject list, with raw ids. Absence estimates resolve substitutions with it. */
  subjects?: TimetableEntityRef[];
}

export interface SchoolAttachment {
  id: string;
  name: string;
  size: number | null;
}

export interface HomeworkItem {
  id: string;
  subjectID: string | null;
  subjectName: string | null;
  subjectAbbrev: string | null;
  teacherName: string | null;
  title: string;
  content: string;
  notice: string | null;
  assignedOn: string | null;
  dueOn: string | null;
  isDone: boolean;
  isClosed: boolean;
  isElectronic: boolean;
  attachments: SchoolAttachment[];
}

export interface HomeworkSnapshot {
  homeworks: HomeworkItem[];
}

// MARK: - QR Pairing & Linked Web Devices

export type PairingChallengeStatus =
  | "pending"
  | "scanned"
  | "approved"
  | "claimed"
  | "expired"
  | "rejected";

export interface QRChallengeCreateResponse {
  challengeId: string;
  qrPayload: string;
  expiresAt: string;
  ttlSeconds: number;
}

/** The /connect page's QR challenge for an AI assistant. */
export interface ConnectStartResponse extends QRChallengeCreateResponse {
  /** verified is false when Gradey doesn't know the host the code goes to. */
  client: { name: string; host: string; verified: boolean };
}

export interface QRChallengeStatusResponse {
  challengeId: string;
  status: PairingChallengeStatus;
  expiresAt: string;
  /** Approved from an app that shows a code the browser has to send back. */
  requiresCode?: boolean;
}

export interface MobileChallengePreview extends ConnectionDetails {
  challengeId: string;
  browserName: string;
  osName: string;
  deviceLabel: string;
  createdAt: string;
  expiresAt: string;
}

interface ConnectionDetails {
  connectionKind?: "browser" | "connector" | "unknown";
  /** AI connectors only: the host the authorization code goes to. */
  connectorHost?: string;
  /** AI connectors only: true when that host belongs to an assistant Gradey knows. */
  connectorVerified?: boolean;
}

export interface LinkedWebDevice extends ConnectionDetails {
  id: string;
  provider: SchoolProvider;
  studentName: string;
  className: string | null;
  schoolName: string | null;
  browserName: string;
  osName: string;
  deviceLabel: string;
  firstLoginAt: string;
  lastActiveAt: string;
  expiresAt: string;
  /** This browser can sign back in with a passkey, without the phone. */
  hasPasskey?: boolean;
}

/** A passkey of the person: it signs in to Gradey on the web and in the app. */
export interface WebPasskey {
  id: string;
  /** Where it was made: in a browser or in the Gradey app. */
  createdFrom: "web" | "app";
  /** Saved while signed in to this browser. */
  thisBrowser: boolean;
  createdAt: string;
  lastUsedAt: string | null;
  /** Synced through a passkey manager such as iCloud Keychain. */
  backedUp: boolean;
}

export interface WebPasskeyStatus {
  /** The server can register and check passkeys. */
  available: boolean;
  passkeys: WebPasskey[];
  /**
   * A browser that never linked can sign in with a passkey right now. Null when
   * the server doesn't offer that to this person (or keeps no waiting sign-in).
   */
  schoolSignInReady?: boolean | null;
}

/** A started passkey registration or sign-in: the browser answers `options`. */
export interface PasskeyCeremony {
  challengeId: string;
  options: Record<string, unknown>;
}

export interface WebSessionSummary {
  id: string;
  provider: SchoolProvider;
  studentName: string;
  className: string | null;
  schoolName: string | null;
  baseURL: string;
  browserName: string;
  osName: string;
  deviceLabel: string;
  firstLoginAt: string;
  lastActiveAt: string;
  expiresAt: string;
}

export interface WebAuthStateResponse {
  authenticated: boolean;
  csrfToken?: string;
  session?: WebSessionSummary;
}

export interface SchoolOverviewResponse {
  fetchedAt: string;
  user: UserProfile | null;
  marks: MarksSnapshot;
  absences: AbsenceSnapshot;
  timetable: TimetableWeek | null;
  homeworks: HomeworkSnapshot;
  partialErrors: Partial<Record<"user" | "marks" | "absences" | "timetable" | "homeworks", string>>;
}

// MARK: - Gradey ID Account Hub (mirrors GradeyAccountModels.swift & account-settings Edge Function)

export type LinkedAccountProvider = "bakalari" | "eduPage" | "stravaCZ";

export type LinkedAccountStatus =
  | "active"
  | "action_required"
  | "paused"
  | "linking"
  | "failed";

export type NotificationLockScreenDetail =
  | "private_summary"
  | "mark_and_subject"
  | "full_details";

export interface GradeyAccountProfile {
  id: string;
  email: string | null;
  fullName: string | null;
  avatarURL: string | null;
  activeSchoolAccountId: string | null;
  createdAt: string | null;
}

export interface GradeyLinkedAccount {
  id: string;
  provider: LinkedAccountProvider;
  providerUserID: string | null;
  displayName: string;
  schoolName: string | null;
  canteenName: string | null;
  status: LinkedAccountStatus;
  notificationsEnabled: boolean;
  lastPolledAt: string | null;
  lastSyncedAt: string | null;
  actionRequiredReason: string | null;
}

export interface GradeyNotificationPreferences {
  new_marks_enabled: boolean;
  lock_screen_detail: NotificationLockScreenDetail;
  quiet_hours_enabled: boolean;
  quiet_hours_start_minute: number;
  quiet_hours_end_minute: number;
  quiet_hours_time_zone: string;
  updated_at: string | null;
}

export interface GradeyAccountHubResponse {
  profile: GradeyAccountProfile;
  linkedAccounts: GradeyLinkedAccount[];
  notificationPreferences: GradeyNotificationPreferences;
  webDevices: LinkedWebDevice[];
  currentSessionId: string;
}

export interface AppleWebAuthConfigResponse {
  directWebSignInConfigured: boolean;
  servicesId: string | null;
  supabaseUrl: string | null;
}
