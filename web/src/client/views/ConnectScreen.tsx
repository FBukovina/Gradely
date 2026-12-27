import { AssistantLogo } from "../components/AssistantLogo.tsx";
import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { ApiError, webApi } from "../api.ts";
import { detectDefaultLocale, translate, type TranslationKey, type WebLocale } from "../../shared/i18n.ts";
import type { PairingChallengeStatus } from "../../shared/types.ts";
import { GradeyWordmark, Icon } from "../components/Primitives.tsx";

// The consent page an AI assistant (ChatGPT, Claude, ...) sends the user to.
// It works like the QR sign-in: Gradey on the phone approves a challenge
// labelled with the assistant's name, and the server hands the assistant an
// authorization code instead of giving this browser a session.

const LOCALE_PREF_KEY = "gradey.ui.locale";
const THEME_PREF_KEY = "gradey.ui.theme";

type Phase =
  | "loading"
  | "eligibility"
  | PairingChallengeStatus
  | "code"
  | "completing"
  | "done"
  | "notAvailable"
  | "expiredRequest"
  | "error";

interface ClientInfo {
  name: string;
  host: string;
  verified: boolean;
}

export function ConnectScreen() {
  const request = new URLSearchParams(window.location.search).get("request") ?? "";
  const [locale, setLocale] = useState<WebLocale>(() => {
    const saved = localStorage.getItem(LOCALE_PREF_KEY);
    return saved === "cs" || saved === "en" ? saved : detectDefaultLocale();
  });
  const [client, setClient] = useState<ClientInfo | null>(null);
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [qrPayload, setQrPayload] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [ttlSeconds, setTtlSeconds] = useState(60);
  const [secondsLeft, setSecondsLeft] = useState(60);
  const [phase, setPhase] = useState<Phase>("loading");
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmCode, setConfirmCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const completingRef = useRef(false);
  const mountedRef = useRef(true);
  const [user13Plus, setUser13Plus] = useState(false);
  const [student13Plus, setStudent13Plus] = useState(false);
  const declaration = useRef<{ user13Plus: boolean; student13Plus: boolean } | undefined>(undefined);

  const t = useCallback(
    (key: TranslationKey, params?: Record<string, string | number>) => translate(locale, key, params),
    [locale],
  );
  const clientName = client?.name ?? "AI";

  useEffect(() => {
    const media = window.matchMedia("(prefers-color-scheme: dark)");
    const saved = localStorage.getItem(THEME_PREF_KEY);
    const apply = () => {
      const resolved = saved === "light" || saved === "dark" ? saved : media.matches ? "dark" : "light";
      document.documentElement.setAttribute("data-theme", resolved);
      document.documentElement.lang = locale;
    };
    apply();
    media.addEventListener("change", apply);
    return () => media.removeEventListener("change", apply);
  }, [locale]);

  const changeLocale = (next: WebLocale) => {
    localStorage.setItem(LOCALE_PREF_KEY, next);
    setLocale(next);
  };

  const loadChallenge = useCallback(
    async (nextNotice: string | null) => {
      if (!request) {
        setPhase("expiredRequest");
        return;
      }
      setPhase("loading");
      setNotice(nextNotice);
      try {
        const started = await webApi.startConnect(request, declaration.current);
        if (!mountedRef.current) return;
        if ("ageConfirmationRequired" in started) {
          setClient(started.client);
          setPhase("eligibility");
          return;
        }
        const svg = await QRCode.toString(started.qrPayload, {
          type: "svg",
          margin: 0,
          errorCorrectionLevel: "M",
          color: { dark: "#0B1211", light: "#FFFFFF" },
        });
        if (!mountedRef.current) return;
        const expMs = Date.parse(started.expiresAt);
        setClient(started.client);
        setChallengeId(started.challengeId);
        setQrPayload(started.qrPayload);
        setQrSvg(svg);
        setExpiresAtMs(expMs);
        setTtlSeconds(started.ttlSeconds || 60);
        setSecondsLeft(Math.max(1, Math.ceil((expMs - Date.now()) / 1000)));
        setConfirmCode("");
        setCodeError(null);
        setPhase("pending");
      } catch (error) {
        if (!mountedRef.current) return;
        setPhase(error instanceof ApiError && error.code === "request_expired" ? "expiredRequest" : "error");
      }
    },
    [request],
  );

  const complete = useCallback(
    async (id: string, code?: string) => {
      if (completingRef.current) return;
      completingRef.current = true;
      setPhase(code ? "code" : "completing");
      setCodeError(null);
      try {
        const { redirectTo } = await webApi.completeConnect(request, id, code);
        if (!mountedRef.current) return;
        setPhase("done");
        window.location.assign(redirectTo);
      } catch (error) {
        if (!mountedRef.current) return;
        const errorCode = error instanceof ApiError ? error.code : undefined;
        if (errorCode === "confirmation_code_invalid" || errorCode === "confirmation_code_busy") {
          setConfirmCode("");
          setCodeError(t("login.code.wrong"));
          setPhase("code");
        } else if (errorCode === "confirmation_code_required") {
          setPhase("code");
        } else if (errorCode === "connector_not_available") {
          setPhase("notAvailable");
        } else if (errorCode === "request_expired") {
          setPhase("expiredRequest");
        } else if (errorCode === "confirmation_code_locked") {
          void loadChallenge(t("login.code.locked"));
        } else {
          void loadChallenge(t("login.code.expired"));
        }
      } finally {
        completingRef.current = false;
      }
    },
    [loadChallenge, request, t],
  );

  const cancel = async () => {
    try {
      const { redirectTo } = await webApi.cancelConnect(request);
      window.location.assign(redirectTo);
    } catch {
      setPhase("expiredRequest");
    }
  };

  useEffect(() => {
    mountedRef.current = true;
    void loadChallenge(null);
    return () => {
      mountedRef.current = false;
    };
  }, [loadChallenge]);

  // Challenge status over SSE, with polling when a proxy blocks the stream.
  useEffect(() => {
    if (!challengeId || (phase !== "pending" && phase !== "scanned")) return;
    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const handle = (status: PairingChallengeStatus, requiresCode = false) => {
      if (!mountedRef.current) return;
      if (status === "scanned") setPhase("scanned");
      else if (status === "approved" && requiresCode) setPhase("code");
      else if (status === "approved") void complete(challengeId);
      else if (status === "rejected") void loadChallenge(t("connect.rejected"));
      else if (status === "expired") void loadChallenge(null);
    };
    const unsubscribe = webApi.subscribeQRChallenge(challengeId, handle, () => {
      if (pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          const polled = await webApi.pollQRChallenge(challengeId);
          handle(polled.status, polled.requiresCode === true);
        } catch {
          // The countdown makes a new code.
        }
      }, 2000);
    });
    return () => {
      unsubscribe();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [challengeId, phase, complete, loadChallenge, t]);

  useEffect(() => {
    if (!expiresAtMs || (phase !== "pending" && phase !== "scanned")) return;
    const timer = setInterval(() => {
      const remaining = Math.ceil((expiresAtMs - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(timer);
        void loadChallenge(null);
      } else {
        setSecondsLeft(remaining);
      }
    }, 500);
    return () => clearInterval(timer);
  }, [expiresAtMs, phase, loadChallenge]);

  const finished = phase === "notAvailable" || phase === "expiredRequest";
  const progressPct = Math.min(100, Math.max(0, (secondsLeft / ttlSeconds) * 100));

  return (
    <div className="aurora-canvas auth-shell">
      <header className="auth-topbar">
        <GradeyWordmark width={118} height={32} />
        <div className="segmented-control" role="group" aria-label="Language">
          <button type="button" className="segmented-btn" data-active={locale === "en"} onClick={() => changeLocale("en")}>
            EN
          </button>
          <button type="button" className="segmented-btn" data-active={locale === "cs"} onClick={() => changeLocale("cs")}>
            CS
          </button>
        </div>
      </header>

      <main className="auth-main">
        <div>
          {finished ? (
            <>
              <h1 className="connect-heading">
                {phase === "notAvailable" ? t("connect.notAvailable.title") : t("connect.expired.title")}
              </h1>
              <p className="connect-subheading">
                {phase === "notAvailable" ? t("connect.notAvailable.body") : t("connect.expired.body")}
              </p>
              <a className="plain-brand-link assistant-help" href="/assistants">
                {t("assistants.guide")}
                <Icon name="arrow-right-01" size={15} />
              </a>
            </>
          ) : (
            <>
              {client && <AssistantLogo host={client.host} verified={client.verified} size={38} />}
              <h1 className="connect-heading">{t("connect.heading", { client: clientName })}</h1>
              <p className="connect-subheading">{t("connect.subheading", { client: clientName })}</p>
              {client?.verified && (
                <div className="assistant-origin">
                  <Icon name="security-check" size={16} />
                  <span>{t("assistants.checkHost", { host: client.host })}</span>
                </div>
              )}
              {client?.verified && (
                <div className="assistant-origin" data-testid="connect-started-by-you">
                  <Icon name="alert-circle" size={16} />
                  <span>{t("connect.startedByYou")}</span>
                </div>
              )}
              {client?.verified && client.host === "oauth-redirect.googleusercontent.com" && (
                <div className="assistant-origin" data-testid="connect-gemini">
                  <Icon name="information-circle" size={16} />
                  <span>{t("connect.gemini")}</span>
                </div>
              )}
              {phase !== "eligibility" && <ol className="auth-steps">
                <li className="auth-step">
                  <span className="auth-step-num">1</span>
                  <span>{t("connect.step1")}</span>
                </li>
                <li className="auth-step">
                  <span className="auth-step-num">2</span>
                  <span>{t("connect.step2", { client: clientName })}</span>
                </li>
                <li className="auth-step">
                  <span className="auth-step-num">3</span>
                  <span>{t("connect.step3", { host: client?.host || clientName })}</span>
                </li>
              </ol>}
              <a className="plain-brand-link assistant-help" href={`/privacy/${locale}`} target="_blank" rel="noreferrer">
                {t("settings.privacy.privacyPolicy")}
                <Icon name="arrow-up-right-01" size={15} />
              </a>
              {client && !client.verified && (
                <div className="connect-notice connect-unverified" role="alert" data-testid="connect-unverified">
                  <Icon name="alert-circle" size={16} />
                  <span>{t("connect.unverified", { host: client.host })}</span>
                </div>
              )}
              <div className="auth-links">
                {qrPayload && (phase === "pending" || phase === "scanned") && (
                  <a className="plain-brand-link" href={qrPayload} data-testid="connect-open-app">
                    <Icon name="smart-phone-01" size={15} />
                    <span>{t("connect.openInApp")}</span>
                    <Icon name="arrow-right-01" size={13} />
                  </a>
                )}
                <button type="button" className="plain-brand-link connect-cancel" onClick={() => void cancel()}>
                  <span>{t("action.cancel")}</span>
                </button>
              </div>
              {notice && (
                <div className="connect-notice">
                  <Icon name="information-circle" size={16} />
                  <span>{notice}</span>
                </div>
              )}
            </>
          )}
        </div>

        {phase === "eligibility" && (
          <form className="connect-eligibility" aria-labelledby="age-heading" onSubmit={(event) => {
            event.preventDefault();
            if (!user13Plus || !student13Plus) return;
            declaration.current = { user13Plus, student13Plus };
            void loadChallenge(null);
          }}>
            <h2 id="age-heading">{t("connect.age.title")}</h2>
            <p>{t("connect.age.note")}</p>
            <label>
              <input type="checkbox" required checked={user13Plus} onChange={e => setUser13Plus(e.target.checked)} />
              {t("connect.age.user")}
            </label>
            <label>
              <input type="checkbox" required checked={student13Plus} onChange={e => setStudent13Plus(e.target.checked)} />
              {t("connect.age.student")}
            </label>
            <button type="submit" className="settings-primary-btn" disabled={!user13Plus || !student13Plus}>
              {t("connect.age.continue")}
            </button>
          </form>
        )}
        {!finished && phase !== "eligibility" && (
          <div className="qr-stage">
            <div className="qr-frame" data-testid="connect-qr">
              {qrSvg && phase !== "error" ? (
                <div style={{ width: "100%", height: "100%" }} dangerouslySetInnerHTML={{ __html: qrSvg }} />
              ) : null}

              {phase === "loading" && (
                <div className="qr-overlay">
                  <Icon name="refresh-04" size={24} className="spin" color="var(--brand-on-white)" />
                  <div style={{ fontSize: "13.5px", fontWeight: 600 }}>{t("login.regenerating")}</div>
                </div>
              )}

              {phase === "scanned" && (
                <div className="qr-overlay">
                  <Icon name="laptop-phone-sync" size={28} color="var(--brand-on-white)" />
                  <div style={{ fontSize: "15px", fontWeight: 700 }}>{t("login.scanned.title")}</div>
                  <div style={{ fontSize: "13px", color: "rgba(11, 18, 17, 0.68)" }}>
                    {t("connect.scanned.body", { client: clientName })}
                  </div>
                </div>
              )}

              {phase === "code" && challengeId && (
                <form
                  className="qr-overlay"
                  onSubmit={(event) => {
                    event.preventDefault();
                    if (confirmCode.length === 6) void complete(challengeId, confirmCode);
                  }}
                >
                  <Icon name="security-check" size={28} color="var(--brand-on-white)" />
                  <div style={{ fontSize: "15px", fontWeight: 700 }}>{t("login.code.title")}</div>
                  <div style={{ fontSize: "13px", color: "rgba(11, 18, 17, 0.68)" }}>{t("connect.code.body")}</div>
                  <input
                    className="qr-code-input tabular"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    autoFocus
                    maxLength={7}
                    aria-label={t("login.code.title")}
                    placeholder="000000"
                    value={confirmCode}
                    onChange={(event) => {
                      const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
                      setConfirmCode(digits);
                      if (digits.length === 6) void complete(challengeId, digits);
                    }}
                  />
                  {codeError && (
                    <div role="alert" style={{ fontSize: "13px", fontWeight: 600, color: "#d83e4f" }}>
                      {codeError}
                    </div>
                  )}
                </form>
              )}

              {(phase === "completing" || phase === "done") && (
                <div className="qr-overlay">
                  <Icon name="checkmark-circle-02" size={28} color="var(--brand-on-white)" />
                  <div style={{ fontSize: "15px", fontWeight: 700 }}>
                    {phase === "done"
                      ? t("connect.done", { host: client?.host || clientName })
                      : t("connect.completing")}
                  </div>
                </div>
              )}

              {phase === "error" && (
                <div className="qr-overlay">
                  <Icon name="alert-circle" size={26} color="#d83e4f" />
                  <div style={{ fontSize: "13.5px", fontWeight: 600 }}>{t("login.error")}</div>
                  <button
                    type="button"
                    className="icon-btn"
                    style={{ color: "#0b1211", borderColor: "rgba(11,18,17,0.2)" }}
                    onClick={() => void loadChallenge(null)}
                  >
                    <Icon name="refresh-04" size={14} />
                    <span>{t("action.retry")}</span>
                  </button>
                </div>
              )}
            </div>

            {(phase === "pending" || phase === "scanned") && (
              <div className="qr-expiry tabular">
                <div className="qr-progress-track">
                  <div className="qr-progress-fill" style={{ width: `${progressPct}%` }} />
                </div>
                <span>{t("login.expiresIn", { seconds: secondsLeft })}</span>
              </div>
            )}
          </div>
        )}
      </main>

      <footer className="connect-footer">
        <Icon name="security-lock" size={14} />
        <span>{t("connect.revokeNote")}</span>
      </footer>
    </div>
  );
}
