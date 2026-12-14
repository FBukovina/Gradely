import { useCallback, useEffect, useRef, useState } from "react";
import QRCode from "qrcode";
import { ApiError, webApi } from "../api.ts";
import { translate, type WebLocale } from "../../shared/i18n.ts";
import { formatChristmasCountdown, type ChristmasOverride } from "../../shared/schoolMath.ts";
import type { PairingChallengeStatus, WebSessionSummary } from "../../shared/types.ts";
import { GradeyWordmark, Icon } from "../components/Primitives.tsx";
import { SnowfallOverlay } from "../components/SnowfallOverlay.tsx";
import {
  PasskeySignInError,
  passkeyCancelled,
  passkeysSupported,
  signInWithPasskey,
} from "../passkeys.ts";

export type ThemeMode = "system" | "light" | "dark";

interface QRLoginScreenProps {
  locale: WebLocale;
  onChangeLocale: (locale: WebLocale) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  isChristmas: boolean;
  christmasOverride: ChristmasOverride;
  onChangeChristmasOverride: (next: ChristmasOverride) => void;
  onAuthenticated: (session: WebSessionSummary, method: "qr" | "passkey") => void;
  reauthNotice?: string | null;
}

export function QRLoginScreen({
  locale,
  onChangeLocale,
  theme,
  onChangeTheme,
  isChristmas,
  christmasOverride,
  onChangeChristmasOverride,
  onAuthenticated,
  reauthNotice,
}: QRLoginScreenProps) {
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [appLink, setAppLink] = useState<string | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);
  const [expiresAtMs, setExpiresAtMs] = useState<number | null>(null);
  const [ttlSeconds, setTtlSeconds] = useState<number>(60);
  const [secondsLeft, setSecondsLeft] = useState<number>(60);
  const [status, setStatus] = useState<
    PairingChallengeStatus | "loading" | "claiming" | "code" | "error"
  >("loading");
  const [confirmCode, setConfirmCode] = useState("");
  const [codeError, setCodeError] = useState<string | null>(null);
  const [isSubmittingCode, setIsSubmittingCode] = useState(false);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [gradeyIdModalOpen, setGradeyIdModalOpen] = useState(false);
  const [canUsePasskey] = useState(() => passkeysSupported());
  const [isPasskeyBusy, setIsPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState<string | null>(null);
  const claimingRef = useRef<string | null>(null);
  const submittingCodeRef = useRef(false);
  const mountedRef = useRef(true);

  const t = useCallback(
    (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
      translate(locale, key, params),
    [locale],
  );

  const loadNewChallenge = useCallback(
    async (notice?: string | null) => {
      try {
        setStatus("loading");
        if (notice !== undefined) setStatusMessage(notice);
        const created = await webApi.createQRChallenge();
        if (!mountedRef.current) return;

        const svg = await QRCode.toString(created.qrPayload, {
          type: "svg",
          margin: 0,
          errorCorrectionLevel: "M",
          color: {
            dark: "#0B1211",
            light: "#FFFFFF",
          },
        });
        if (!mountedRef.current) return;

        const expMs = Date.parse(created.expiresAt);
        setChallengeId(created.challengeId);
        setAppLink(created.qrPayload.startsWith("gradey://pair?") ? created.qrPayload : null);
        setQrSvg(svg);
        setExpiresAtMs(expMs);
        setTtlSeconds(created.ttlSeconds || 60);
        setSecondsLeft(Math.max(1, Math.ceil((expMs - Date.now()) / 1000)));
        setConfirmCode("");
        setCodeError(null);
        setStatus("pending");
      } catch {
        if (!mountedRef.current) return;
        setStatus("error");
      }
    },
    [],
  );

  const claimApprovedChallenge = useCallback(
    async (id: string) => {
      if (claimingRef.current === id) return;
      claimingRef.current = id;
      setStatus("claiming");
      try {
        const res = await webApi.claimQRChallenge(id);
        if (!mountedRef.current) return;
        onAuthenticated(res.session, "qr");
      } catch {
        claimingRef.current = null;
        if (mountedRef.current) {
          void loadNewChallenge(null);
        }
      }
    },
    [loadNewChallenge, onAuthenticated],
  );

  const signInWithSavedPasskey = useCallback(async () => {
    if (isPasskeyBusy) return;
    setIsPasskeyBusy(true);
    setPasskeyMessage(null);
    try {
      const session = await signInWithPasskey();
      if (!mountedRef.current) return;
      onAuthenticated(session, "passkey");
    } catch (error) {
      if (!mountedRef.current || passkeyCancelled(error)) return;
      const code = error instanceof PasskeySignInError ? error.code : "";
      const messages: Record<string, Parameters<typeof translate>[1]> = {
        passkey_unknown: "login.passkey.unknown",
        passkey_not_ready: "login.passkey.notReady",
        passkey_no_browser: "login.passkey.noBrowser",
        passkey_busy: "login.passkey.busy",
        provider_reauth_required: "login.passkey.reauth",
      };
      setPasskeyMessage(t(messages[code] ?? "login.passkey.failed"));
    } finally {
      if (mountedRef.current) setIsPasskeyBusy(false);
    }
  }, [isPasskeyBusy, onAuthenticated, t]);

  const submitConfirmCode = useCallback(
    async (id: string, code: string) => {
      if (code.length !== 6 || submittingCodeRef.current) return;
      submittingCodeRef.current = true;
      setIsSubmittingCode(true);
      setCodeError(null);
      try {
        const res = await webApi.claimQRChallenge(id, code);
        if (!mountedRef.current) return;
        onAuthenticated(res.session, "qr");
      } catch (error) {
        if (!mountedRef.current) return;
        const errorCode = error instanceof ApiError ? error.code : undefined;
        if (errorCode === "confirmation_code_invalid" || errorCode === "confirmation_code_busy") {
          setConfirmCode("");
          setCodeError(t("login.code.wrong"));
        } else if (errorCode === "confirmation_code_locked") {
          void loadNewChallenge(t("login.code.locked"));
        } else {
          void loadNewChallenge(t("login.code.expired"));
        }
      } finally {
        submittingCodeRef.current = false;
        if (mountedRef.current) setIsSubmittingCode(false);
      }
    },
    [loadNewChallenge, onAuthenticated, t],
  );

  useEffect(() => {
    mountedRef.current = true;
    void loadNewChallenge(reauthNotice ?? null);
    return () => {
      mountedRef.current = false;
    };
  }, [loadNewChallenge, reauthNotice]);

  // Subscribe via SSE with automatic polling fallback so pairing works across all proxies
  useEffect(() => {
    if (!challengeId || (status !== "pending" && status !== "scanned")) return;

    let pollTimer: ReturnType<typeof setInterval> | null = null;
    const handleRemoteStatus = (nextStatus: PairingChallengeStatus, requiresCode = false) => {
      if (!mountedRef.current) return;
      if (nextStatus === "scanned") {
        setStatus("scanned");
      } else if (nextStatus === "approved" && requiresCode) {
        setStatus("code");
      } else if (nextStatus === "approved") {
        void claimApprovedChallenge(challengeId);
      } else if (nextStatus === "rejected") {
        void loadNewChallenge(t("login.rejected"));
      } else if (nextStatus === "expired") {
        void loadNewChallenge(null);
      }
    };

    const startPollingFallback = () => {
      if (pollTimer) return;
      pollTimer = setInterval(async () => {
        try {
          const polled = await webApi.pollQRChallenge(challengeId);
          handleRemoteStatus(polled.status, polled.requiresCode === true);
        } catch {
          // Handled by countdown auto-regeneration
        }
      }, 2000);
    };

    const unsubscribeSse = webApi.subscribeQRChallenge(
      challengeId,
      handleRemoteStatus,
      startPollingFallback,
    );

    return () => {
      unsubscribeSse();
      if (pollTimer) clearInterval(pollTimer);
    };
  }, [challengeId, status, claimApprovedChallenge, loadNewChallenge, t]);

  // 60-second countdown & automatic regeneration
  useEffect(() => {
    if (!expiresAtMs || (status !== "pending" && status !== "scanned")) return;

    const timer = setInterval(() => {
      const remaining = Math.ceil((expiresAtMs - Date.now()) / 1000);
      if (remaining <= 0) {
        clearInterval(timer);
        void loadNewChallenge(null);
      } else {
        setSecondsLeft(remaining);
      }
    }, 500);

    return () => clearInterval(timer);
  }, [expiresAtMs, status, loadNewChallenge]);

  const progressPct = Math.min(100, Math.max(0, (secondsLeft / ttlSeconds) * 100));

  return (
    <div className="aurora-canvas auth-shell">
      {isChristmas && <SnowfallOverlay />}
      <header className="auth-topbar">
        <a className="changelog-home" href="/" aria-label="Gradey">
          <GradeyWordmark width={118} height={32} />
        </a>

        <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
          <div className="segmented-control" role="group" aria-label="Language">
            <button
              type="button"
              className="segmented-btn"
              data-active={locale === "en"}
              onClick={() => onChangeLocale("en")}
            >
              EN
            </button>
            <button
              type="button"
              className="segmented-btn"
              data-active={locale === "cs"}
              onClick={() => onChangeLocale("cs")}
            >
              CS
            </button>
          </div>

          <button
            type="button"
            className="icon-btn"
            onClick={() =>
              onChangeTheme(theme === "dark" ? "light" : theme === "light" ? "system" : "dark")
            }
            title={t("settings.theme")}
          >
            <Icon
              name={theme === "dark" ? "moon-02" : theme === "light" ? "sun-01" : "laptop"}
              size={15}
            />
          </button>

          <button
            type="button"
            className="icon-btn"
            onClick={() =>
              onChangeChristmasOverride(
                christmasOverride === "on"
                  ? "off"
                  : christmasOverride === "off"
                    ? "auto"
                    : "on",
              )
            }
            title={t("settings.christmas.section")}
            style={
              isChristmas
                ? { borderColor: "var(--brand-border)", color: "var(--brand-primary)" }
                : undefined
            }
          >
            <Icon name="snow" size={15} />
          </button>
        </div>
      </header>

      <main className="auth-main">
        <div>
          <h1
            style={{
              fontSize: "38px",
              fontWeight: 700,
              letterSpacing: "-0.025em",
              lineHeight: 1.12,
              margin: "0 0 10px",
            }}
          >
            {t("login.heading")}
          </h1>
          <p
            style={{
              fontSize: "16px",
              color: "var(--text-secondary)",
              margin: 0,
              lineHeight: 1.5,
              maxWidth: "440px",
            }}
          >
            {t("login.subheading")}
          </p>
          {isChristmas && (
            <div className="today-christmas-line" style={{ marginTop: "10px" }}>
              {formatChristmasCountdown(locale)}
            </div>
          )}

          {appLink && (status === "pending" || status === "scanned") && (
            <a className="plain-brand-link login-app-link" href={appLink} data-testid="login-open-app">
              <Icon name="smart-phone-01" size={18}/>{t("connect.openInApp")}
              <Icon name="arrow-right-01" size={15}/>
            </a>
          )}
          <ol className="auth-steps">
            <li className="auth-step">
              <span className="auth-step-num">1</span>
              <span>{t("login.step1")}</span>
            </li>
            <li className="auth-step">
              <span className="auth-step-num">2</span>
              <span>{t("login.step2")}</span>
            </li>
            <li className="auth-step">
              <span className="auth-step-num">3</span>
              <span>{t("login.step3")}</span>
            </li>
          </ol>

          <div className="auth-links">
            <button
              type="button"
              className="plain-brand-link"
              onClick={() => setGradeyIdModalOpen(true)}
            >
              <Icon name="apple" size={15} />
              <span>{t("login.gradeyIdLink")}</span>
              <Icon name="arrow-right-01" size={13} />
            </button>
            <a
              className="plain-brand-link"
              href="https://apps.apple.com/app/id6775929101"
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="app-store" size={15} />
              <span>{t("login.appStoreLink")}</span>
              <Icon name="arrow-up-right-01" size={13} />
            </a>
            <a className="plain-brand-link" href="/api/android/latest">
              <Icon name="android" size={15} />
              <span>{t("login.androidLink")}</span>
              <Icon name="download-04" size={13} />
            </a>
          </div>

          {statusMessage && (
            <div
              style={{
                marginTop: "22px",
                display: "flex",
                alignItems: "center",
                gap: "8px",
                fontSize: "13.5px",
                color: "var(--accent-orange)",
              }}
            >
              <Icon name="information-circle" size={16} />
              <span>{statusMessage}</span>
            </div>
          )}
        </div>

        <div className="qr-stage">
          <div className="qr-frame" data-testid="qr-code-container">
            {qrSvg && status !== "error" ? (
              <div
                style={{ width: "100%", height: "100%" }}
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            ) : null}

            {status === "loading" && (
              <div className="qr-overlay">
                <Icon name="refresh-04" size={24} className="spin" color="var(--brand-on-white)" />
                <div style={{ fontSize: "13.5px", fontWeight: 600 }}>{t("login.regenerating")}</div>
              </div>
            )}

            {status === "scanned" && (
              <div className="qr-overlay">
                <Icon name="laptop-phone-sync" size={28} color="var(--brand-on-white)" />
                <div style={{ fontSize: "15px", fontWeight: 700 }}>{t("login.scanned.title")}</div>
                <div style={{ fontSize: "13px", color: "rgba(11, 18, 17, 0.68)" }}>
                  {t("login.scanned.body")}
                </div>
              </div>
            )}

            {status === "code" && challengeId && (
              <form
                className="qr-overlay"
                data-testid="qr-confirm-code-form"
                onSubmit={(event) => {
                  event.preventDefault();
                  void submitConfirmCode(challengeId, confirmCode);
                }}
              >
                <Icon name="security-check" size={28} color="var(--brand-on-white)" />
                <div style={{ fontSize: "15px", fontWeight: 700 }}>{t("login.code.title")}</div>
                <div style={{ fontSize: "13px", color: "rgba(11, 18, 17, 0.68)" }}>
                  {t("login.code.body")}
                </div>
                <input
                  className="qr-code-input tabular"
                  data-testid="qr-confirm-code-input"
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  autoFocus
                  maxLength={7}
                  aria-label={t("login.code.title")}
                  placeholder="000000"
                  value={confirmCode}
                  disabled={isSubmittingCode}
                  onChange={(event) => {
                    const digits = event.target.value.replace(/\D/g, "").slice(0, 6);
                    setConfirmCode(digits);
                    if (digits.length === 6) void submitConfirmCode(challengeId, digits);
                  }}
                />
                {codeError && (
                  <div role="alert" style={{ fontSize: "13px", fontWeight: 600, color: "#d83e4f" }}>
                    {codeError}
                  </div>
                )}
              </form>
            )}

            {status === "claiming" && (
              <div className="qr-overlay">
                <Icon name="checkmark-circle-02" size={28} color="var(--brand-on-white)" />
                <div style={{ fontSize: "15px", fontWeight: 700 }}>{t("login.completing")}</div>
              </div>
            )}

            {status === "error" && (
              <div className="qr-overlay">
                <Icon name="alert-circle" size={26} color="#d83e4f" />
                <div style={{ fontSize: "13.5px", fontWeight: 600 }}>{t("login.error")}</div>
                <button
                  type="button"
                  className="icon-btn"
                  style={{ color: "#0b1211", borderColor: "rgba(11,18,17,0.2)" }}
                  onClick={() => void loadNewChallenge(null)}
                >
                  <Icon name="refresh-04" size={14} />
                  <span>{t("action.retry")}</span>
                </button>
              </div>
            )}
          </div>

          {(status === "pending" || status === "scanned") && (
            <div className="qr-expiry tabular" data-testid="qr-expiry-indicator">
              <div className="qr-progress-track">
                <div className="qr-progress-fill" style={{ width: `${progressPct}%` }} />
              </div>
              <span>{t("login.expiresIn", { seconds: secondsLeft })}</span>
            </div>
          )}

          {canUsePasskey && (
            <div className="passkey-login">
              <button
                type="button"
                className="icon-btn passkey-login-button"
                data-testid="passkey-login-button"
                disabled={isPasskeyBusy || status === "claiming"}
                onClick={() => void signInWithSavedPasskey()}
              >
                {isPasskeyBusy ? (
                  <Icon name="refresh-04" size={15} className="spin" />
                ) : (
                  <Icon name="key-01" size={15} />
                )}
                <span>{isPasskeyBusy ? t("login.passkey.working") : t("login.passkey.button")}</span>
              </button>
              {passkeyMessage && (
                <div role="alert" className="passkey-login-message">
                  <Icon name="information-circle" size={15} />
                  <span>{passkeyMessage}</span>
                </div>
              )}
            </div>
          )}
        </div>
      </main>

      <footer
        style={{
          maxWidth: "1040px",
          width: "100%",
          margin: "0 auto",
          display: "flex",
          alignItems: "center",
          gap: "7px",
          flexWrap: "wrap",
          fontSize: "12.5px",
          color: "var(--text-tertiary)",
        }}
      >
        <Icon name="security-lock" size={14} />
        <span>{t("login.securityNote")}</span>
        <nav className="login-footer-links">
          <a className="login-footer-link" href="/assistants">{t("assistants.title")}</a>
          <a className="login-footer-link" href="/changelog">{t("changelog.link")}</a>
        </nav>
      </footer>

      {gradeyIdModalOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="gradey-id-sheet-title"
          onClick={() => setGradeyIdModalOpen(false)}
        >
          <div
            className="modal-sheet settings-credits-sheet"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="settings-modal-header">
              <div style={{ display: "flex", alignItems: "center", gap: "14px" }}>
                <div className="gradey-id-hero-badge" aria-hidden="true">
                  <Icon name="user-check-02" size={24} />
                </div>
                <div>
                  <h2 id="gradey-id-sheet-title" className="settings-modal-display" style={{ fontSize: "26px" }}>
                    {t("login.gradeyIdSheet.title")}
                  </h2>
                  <div className="settings-nav-subtitle" style={{ whiteSpace: "normal" }}>
                    {t("login.gradeyIdSheet.subtitle")}
                  </div>
                </div>
              </div>
              <button
                type="button"
                className="settings-modal-close"
                onClick={() => setGradeyIdModalOpen(false)}
                aria-label={t("action.close")}
              >
                <Icon name="cancel-01" size={15} />
              </button>
            </div>

            <div className="settings-surface">
              <div className="settings-feature-row">
                <span className="settings-icon-frame" style={{ color: "var(--brand-primary)" }}>
                  <Icon name="laptop-phone-sync" size={17} />
                </span>
                <div className="settings-nav-copy">
                  <span className="settings-row-title settings-semibold">
                    {t("login.gradeyIdSheet.qrExplainerTitle")}
                  </span>
                  <span className="settings-feature-desc">
                    {t("login.gradeyIdSheet.qrExplainerBody")}
                  </span>
                </div>
              </div>

              <div className="settings-row-divider settings-row-divider-indented" />

              <div className="settings-feature-row">
                <span className="settings-icon-frame" style={{ color: "var(--brand-primary)" }}>
                  <Icon name="security-check" size={17} />
                </span>
                <div className="settings-nav-copy">
                  <span className="settings-row-title settings-semibold">
                    {t("login.gradeyIdSheet.whyTitle")}
                  </span>
                  <span className="settings-feature-desc">
                    {t("login.gradeyIdSheet.whyBody")}
                  </span>
                </div>
              </div>
            </div>

            <div className="settings-footnote">
              <Icon name="apple" size={15} color="var(--text-secondary)" />
              <span>{t("login.gradeyIdSheet.httpsNote")}</span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
