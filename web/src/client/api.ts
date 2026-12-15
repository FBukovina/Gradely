import type {
  AbsenceSnapshot,
  AppleWebAuthConfigResponse,
  ConnectStartResponse,
  GradeyAccountHubResponse,
  GradeyAccountProfile,
  GradeyLinkedAccount,
  GradeyNotificationPreferences,
  HomeworkSnapshot,
  MarksSnapshot,
  PairingChallengeStatus,
  PasskeyCeremony,
  QRChallengeCreateResponse,
  QRChallengeStatusResponse,
  SchoolOverviewResponse,
  TimetableKind,
  TimetableWeek,
  UserProfile,
  WebAuthStateResponse,
  WebPasskey,
  WebPasskeyStatus,
  WebSessionSummary,
} from "../shared/types.ts";

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly code?: string,
  ) {
    super(message);
  }
}

let currentCsrfToken: string | null = null;

export function setCsrfToken(token: string | null | undefined): void {
  if (token) currentCsrfToken = token;
}

async function requestJson<T>(
  path: string,
  init: RequestInit = {},
): Promise<T> {
  const headers = new Headers(init.headers);
  headers.set("Accept", "application/json");
  headers.set("X-Gradey-Client", "web-v1");
  if (init.method && init.method !== "GET" && init.method !== "HEAD") {
    if (currentCsrfToken) {
      headers.set("X-CSRF-Token", currentCsrfToken);
    }
    if (init.body && !headers.has("Content-Type")) {
      headers.set("Content-Type", "application/json; charset=utf-8");
    }
  }

  const response = await fetch(path, {
    ...init,
    headers,
    credentials: "same-origin",
  });

  const rotatedCsrf = response.headers.get("X-Gradey-CSRF-Token");
  if (rotatedCsrf) {
    currentCsrfToken = rotatedCsrf;
  }

  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new ApiError(
      typeof data?.error === "string" ? data.error : `HTTP ${response.status}`,
      response.status,
      typeof data?.code === "string" ? data.code : undefined,
    );
  }
  return data as T;
}

export const webApi = {
  async checkSession(): Promise<WebAuthStateResponse> {
    const res = await requestJson<WebAuthStateResponse>("/api/auth/session");
    if (res.csrfToken) currentCsrfToken = res.csrfToken;
    return res;
  },

  async createQRChallenge(): Promise<QRChallengeCreateResponse> {
    return await requestJson<QRChallengeCreateResponse>("/api/auth/qr/challenges", {
      method: "POST",
      body: "{}",
    });
  },

  async pollQRChallenge(challengeId: string): Promise<QRChallengeStatusResponse> {
    return await requestJson<QRChallengeStatusResponse>(
      `/api/auth/qr/challenges/${encodeURIComponent(challengeId)}/status`,
    );
  },

  subscribeQRChallenge(
    challengeId: string,
    onStatus: (status: PairingChallengeStatus, requiresCode: boolean) => void,
    onError: () => void,
  ): () => void {
    const source = new EventSource(
      `/api/auth/qr/challenges/${encodeURIComponent(challengeId)}/events`,
      { withCredentials: true },
    );
    const handler = (event: MessageEvent) => {
      try {
        const parsed = JSON.parse(event.data) as QRChallengeStatusResponse;
        if (parsed?.status) onStatus(parsed.status, parsed.requiresCode === true);
      } catch {
        // Ignore malformed frame
      }
    };
    source.addEventListener("status", handler);
    source.onerror = () => {
      source.close();
      onError();
    };
    return () => {
      source.removeEventListener("status", handler);
      source.close();
    };
  },

  async claimQRChallenge(challengeId: string, code?: string): Promise<{
    authenticated: true;
    csrfToken: string;
    session: WebSessionSummary;
  }> {
    const res = await requestJson<{
      authenticated: true;
      csrfToken: string;
      session: WebSessionSummary;
    }>(`/api/auth/qr/challenges/${encodeURIComponent(challengeId)}/claim`, {
      method: "POST",
      body: JSON.stringify(code ? { code } : {}),
    });
    currentCsrfToken = res.csrfToken;
    return res;
  },

  subscribeSessionRevocation(onRevoked: () => void): () => void {
    const source = new EventSource("/api/auth/session/events", {
      withCredentials: true,
    });
    const handler = () => {
      source.close();
      onRevoked();
    };
    source.addEventListener("revoked", handler);
    return () => {
      source.removeEventListener("revoked", handler);
      source.close();
    };
  },

  async startConnect(request: string, confirmation?: { user13Plus: boolean; student13Plus: boolean }) {
    return await requestJson<ConnectStartResponse | {
      ageConfirmationRequired: true; client: ConnectStartResponse["client"];
    }>("/api/oauth/connect/start", {
      method: "POST",
      body: JSON.stringify({ request, ...confirmation }),
    });
  },

  async completeConnect(request: string, challengeId: string, code?: string): Promise<{ redirectTo: string }> {
    return await requestJson<{ redirectTo: string }>("/api/oauth/connect/complete", {
      method: "POST",
      body: JSON.stringify(code ? { request, challengeId, code } : { request, challengeId }),
    });
  },

  async cancelConnect(request: string): Promise<{ redirectTo: string }> {
    return await requestJson<{ redirectTo: string }>("/api/oauth/connect/cancel", {
      method: "POST",
      body: JSON.stringify({ request }),
    });
  },

  async logout(): Promise<void> {
    try {
      await requestJson("/api/auth/logout", { method: "POST", body: "{}" });
    } finally {
      currentCsrfToken = null;
    }
  },

  async passkeyStatus(): Promise<WebPasskeyStatus> {
    return await requestJson<WebPasskeyStatus>("/api/auth/passkeys");
  },

  async startPasskeyRegistration(): Promise<PasskeyCeremony> {
    return await requestJson<PasskeyCeremony>("/api/auth/passkeys/register/options", {
      method: "POST",
      body: "{}",
    });
  },

  async finishPasskeyRegistration(challengeId: string, response: unknown): Promise<WebPasskey> {
    const res = await requestJson<{ passkey: WebPasskey }>("/api/auth/passkeys/register", {
      method: "POST",
      body: JSON.stringify({ challengeId, response }),
    });
    return res.passkey;
  },

  async deletePasskey(passkeyId: string): Promise<{ deleted: boolean; credentialId: string | null }> {
    return await requestJson(`/api/auth/passkeys/${encodeURIComponent(passkeyId)}`, {
      method: "DELETE",
    });
  },

  async startPasskeyLogin(): Promise<PasskeyCeremony> {
    return await requestJson<PasskeyCeremony>("/api/auth/passkeys/login/options", {
      method: "POST",
      body: "{}",
    });
  },

  async finishPasskeyLogin(challengeId: string, response: unknown): Promise<{
    authenticated: true;
    csrfToken: string;
    session: WebSessionSummary;
  }> {
    const res = await requestJson<{
      authenticated: true;
      csrfToken: string;
      session: WebSessionSummary;
    }>("/api/auth/passkeys/login", {
      method: "POST",
      body: JSON.stringify({ challengeId, response }),
    });
    if (res.csrfToken) currentCsrfToken = res.csrfToken;
    return res;
  },

  async fetchOverview(): Promise<SchoolOverviewResponse> {
    return await requestJson<SchoolOverviewResponse>("/api/school/overview");
  },

  async fetchMarks(): Promise<MarksSnapshot> {
    return await requestJson<MarksSnapshot>("/api/school/marks");
  },

  async fetchTimetable(date: string, kind: TimetableKind): Promise<TimetableWeek> {
    const params = new URLSearchParams({ date, kind });
    return await requestJson<TimetableWeek>(`/api/school/timetable?${params.toString()}`);
  },

  async fetchAbsences(): Promise<AbsenceSnapshot> {
    return await requestJson<AbsenceSnapshot>("/api/school/absences");
  },

  async fetchHomeworks(from?: string, to?: string): Promise<HomeworkSnapshot> {
    const params = new URLSearchParams();
    if (from) params.set("from", from);
    if (to) params.set("to", to);
    const qs = params.toString();
    return await requestJson<HomeworkSnapshot>(`/api/school/homeworks${qs ? `?${qs}` : ""}`);
  },

  async fetchProfile(): Promise<{ user: UserProfile; session: WebSessionSummary }> {
    return await requestJson<{ user: UserProfile; session: WebSessionSummary }>(
      "/api/school/profile",
    );
  },

  async fetchAppleAuthConfig(): Promise<AppleWebAuthConfigResponse> {
    return await requestJson<AppleWebAuthConfigResponse>("/api/auth/apple/config");
  },

  async fetchAccountHub(): Promise<GradeyAccountHubResponse> {
    return await requestJson<GradeyAccountHubResponse>("/api/account/hub");
  },

  async updateProfileName(fullName: string): Promise<{ profile: GradeyAccountProfile }> {
    return await requestJson<{ profile: GradeyAccountProfile }>("/api/account/profile", {
      method: "PATCH",
      body: JSON.stringify({ fullName }),
    });
  },

  async updateNotificationPreferences(
    preferences: Partial<GradeyNotificationPreferences>,
  ): Promise<{ notificationPreferences: GradeyNotificationPreferences }> {
    return await requestJson<{ notificationPreferences: GradeyNotificationPreferences }>(
      "/api/account/notifications",
      {
        method: "PATCH",
        body: JSON.stringify(preferences),
      },
    );
  },

  async updateLinkedAccountNotifications(
    accountId: string,
    notificationsEnabled: boolean,
  ): Promise<{ linkedAccount: GradeyLinkedAccount }> {
    return await requestJson<{ linkedAccount: GradeyLinkedAccount }>(
      `/api/account/linked-accounts/${encodeURIComponent(accountId)}`,
      {
        method: "PATCH",
        body: JSON.stringify({ notificationsEnabled }),
      },
    );
  },

  async revokeWebSession(
    sessionId: string,
  ): Promise<{ revoked: boolean; signedOutSelf: boolean }> {
    return await requestJson<{ revoked: boolean; signedOutSelf: boolean }>(
      `/api/account/web-sessions/${encodeURIComponent(sessionId)}`,
      {
        method: "DELETE",
        body: "{}",
      },
    );
  },

  async revokeAllWebSessions(): Promise<{ revokedCount: number; signedOutSelf: boolean }> {
    return await requestJson<{ revokedCount: number; signedOutSelf: boolean }>(
      "/api/account/web-sessions/revoke-all",
      {
        method: "POST",
        body: "{}",
      },
    );
  },

  async exportAccountData(): Promise<{ exportPayload: Record<string, unknown> }> {
    return await requestJson<{ exportPayload: Record<string, unknown> }>("/api/account/export");
  },
};
