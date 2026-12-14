import { version as webVersion } from "../../../package.json";
import { AssistantGuide } from "../components/AssistantGuide.tsx";
import { AssistantLogo } from "../components/AssistantLogo.tsx";
import { useCallback, useEffect, useState, type ReactNode } from "react";
import { webApi } from "../api.ts";
import { translate, type WebLocale } from "../../shared/i18n.ts";
import { parseStudentDisplayName, type ChristmasOverride } from "../../shared/schoolMath.ts";
import type {
  GradeyAccountHubResponse,
  GradeyLinkedAccount,
  GradeyNotificationPreferences,
  LinkedWebDevice,
  NotificationLockScreenDetail,
  UserProfile,
  WebPasskeyStatus,
  WebSessionSummary,
} from "../../shared/types.ts";
import { formatDateTime, formatShortDate, Icon } from "../components/Primitives.tsx";
import {
  createPasskey,
  forgetPasskeyCredential,
  passkeyAlreadySaved,
  passkeyCancelled,
  passkeysSupported,
} from "../passkeys.ts";
import type { ThemeMode } from "./QRLoginScreen.tsx";

type SettingsDestination =
  | "account"
  | "linkedDevices"
  | "connected"
  | "notifications"
  | "privacy"
  | "preferences"
  | "about";

interface SettingsSectionViewProps {
  user: UserProfile | null;
  session: WebSessionSummary;
  navRequest?: { seq: number; target: "overview" | "account" };
  locale: WebLocale;
  onChangeLocale: (locale: WebLocale) => void;
  chronicallyOnline: boolean;
  onChangeChronicallyOnline: (enabled: boolean) => void;
  theme: ThemeMode;
  onChangeTheme: (theme: ThemeMode) => void;
  isChristmas: boolean;
  christmasOverride: ChristmasOverride;
  onChangeChristmasOverride: (next: ChristmasOverride) => void;
  onLogout: () => void;
  onForcedSignOut: () => void;
  isLoggingOut: boolean;
}

const HELP_HOST = "https://help.bukovinafilip.com";
const GITHUB_REPO_URL = "https://github.com/FBukovina/Gradely";
const OPENSIDE_URL = "https://openside.tech";
const FILIP_EMAIL = "filip@openside.tech";
const TOMAS_EMAIL = "tom@openside.tech";
const FILIP_INSTAGRAM = "https://www.instagram.com/bukovinafilip";

function minuteToTimeInput(minuteOfDay: number): string {
  const safe = Math.max(0, Math.min(1439, Math.floor(minuteOfDay)));
  const hh = String(Math.floor(safe / 60)).padStart(2, "0");
  const mm = String(safe % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

function timeInputToMinute(value: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m;
}

export function SettingsSectionView({
  user,
  session,
  navRequest,
  locale,
  onChangeLocale,
  chronicallyOnline,
  onChangeChronicallyOnline,
  theme,
  onChangeTheme,
  isChristmas,
  christmasOverride,
  onChangeChristmasOverride,
  onLogout,
  onForcedSignOut,
  isLoggingOut,
}: SettingsSectionViewProps) {
  // Centered iOS NavigationStack model: `null` = root Overview, non-null = pushed subpage
  const [destination, setDestination] = useState<SettingsDestination | null>(() =>
    navRequest?.target === "account" ? "account" : null,
  );

  const [hub, setHub] = useState<GradeyAccountHubResponse | null>(null);
  const [isLoadingHub, setIsLoadingHub] = useState(true);
  const [actionError, setActionError] = useState<string | null>(null);

  // Account name editing
  const [nameDraft, setNameDraft] = useState("");
  const [hasEditedName, setHasEditedName] = useState(false);
  const [isSavingName, setIsSavingName] = useState(false);
  const [savedNameFeedback, setSavedNameFeedback] = useState(false);

  // Linked devices actions
  const [revokingDeviceId, setRevokingDeviceId] = useState<string | null>(null);
  const [confirmRevokeAll, setConfirmRevokeAll] = useState(false);
  const [isRevokingAll, setIsRevokingAll] = useState(false);

  // Connected services & notification mutations
  const [mutatingAccountId, setMutatingAccountId] = useState<string | null>(null);
  const [isSavingNotifications, setIsSavingNotifications] = useState(false);

  // Privacy export & modals
  const [isExporting, setIsExporting] = useState(false);
  const [creditsOpen, setCreditsOpen] = useState(false);
  const [confirmingLogout, setConfirmingLogout] = useState(false);

  // Passkey for this browser
  const [canUsePasskey] = useState(() => passkeysSupported());
  const [passkeyStatus, setPasskeyStatus] = useState<WebPasskeyStatus | null>(null);
  const [isPasskeyBusy, setIsPasskeyBusy] = useState(false);
  const [passkeyMessage, setPasskeyMessage] = useState<string | null>(null);

  const t = useCallback(
    (key: Parameters<typeof translate>[1], params?: Record<string, string | number>) =>
      translate(locale, key, params, chronicallyOnline),
    [locale, chronicallyOnline],
  );

  // Respond to sidebar clicks ("Settings" pops to root overview; sidebar profile opens "Account")
  useEffect(() => {
    if (!navRequest || navRequest.seq === 0) return;
    setDestination(navRequest.target === "account" ? "account" : null);
    setActionError(null);
  }, [navRequest?.seq, navRequest?.target]);

  const loadHub = useCallback(async () => {
    setIsLoadingHub(true);
    try {
      const res = await webApi.fetchAccountHub();
      setHub(res);
      setNameDraft(res.profile.fullName ?? "");
      setHasEditedName(false);
    } catch {
      // Graceful offline fallback
    } finally {
      setIsLoadingHub(false);
    }
  }, []);

  useEffect(() => {
    void loadHub();
  }, [loadHub]);

  const anyModalOpen = confirmingLogout || confirmRevokeAll || creditsOpen;

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      if (anyModalOpen) {
        if (!isLoggingOut) setConfirmingLogout(false);
        if (!isRevokingAll) setConfirmRevokeAll(false);
        setCreditsOpen(false);
        return;
      }
      if (destination !== null && document.activeElement?.tagName !== "INPUT") {
        setDestination(null);
        setActionError(null);
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [anyModalOpen, destination, isLoggingOut, isRevokingAll]);

  const openPage = (next: SettingsDestination) => {
    setDestination(next);
    setActionError(null);
    window.scrollTo({ top: 0, behavior: "instant" as ScrollBehavior });
  };

  const goBackToOverview = () => {
    setDestination(null);
    setActionError(null);
  };

  const classAbbrev = user?.userClass?.abbrev ?? session.className ?? null;
  const schoolName = user?.schoolName ?? session.schoolName ?? null;
  const providerLabel = session.provider === "eduPage" ? "EduPage" : "Bakaláři";

  const parsedSchoolStudent = parseStudentDisplayName(
    user?.fullName ?? session.studentName,
    classAbbrev,
    session.provider,
  );

  const gradeyFullName = hub?.profile.fullName?.trim() || "";
  const profileDisplayName = gradeyFullName || parsedSchoolStudent.fullName;
  const profileInitials =
    gradeyFullName
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase() ?? "")
      .join("") || parsedSchoolStudent.initials;

  const profileOverviewSubtitle = [
    t("settings.profile.gradeyID"),
    hub?.profile.email || classAbbrev || providerLabel,
  ]
    .filter(Boolean)
    .join(" · ");

  // Live overview subtitles (mirrors GradeyAccountHubView.overviewSubtitle)
  const schoolAccounts = (hub?.linkedAccounts ?? []).filter(
    (a) => a.provider === "bakalari" || a.provider === "eduPage",
  );
  const canteenAccounts = (hub?.linkedAccounts ?? []).filter((a) => a.provider === "stravaCZ");
  const hasAttentionNeeded = (hub?.linkedAccounts ?? []).some(
    (a) => a.status === "action_required" || a.status === "failed",
  );

  const connectedOverviewSubtitle = [
    schoolAccounts.length > 0 || session
      ? t("settings.overview.school.active")
      : t("settings.overview.school.notConnected"),
    canteenAccounts.length > 0
      ? t("settings.overview.canteen.connected")
      : t("settings.overview.canteen.notConnected"),
  ].join(" · ");

  const prefs = hub?.notificationPreferences ?? {
    new_marks_enabled: true,
    lock_screen_detail: "mark_and_subject" as const,
    quiet_hours_enabled: false,
    quiet_hours_start_minute: 22 * 60,
    quiet_hours_end_minute: 6 * 60,
    quiet_hours_time_zone: "Europe/Prague",
    updated_at: null,
  };

  const notificationsOverviewSubtitle = !prefs.new_marks_enabled
    ? t("settings.overview.notifications.off")
    : prefs.quiet_hours_enabled
      ? t("settings.overview.notifications.quietUntil", {
          time: minuteToTimeInput(prefs.quiet_hours_end_minute),
        })
      : t("settings.overview.notifications.on");

  const webDevices: LinkedWebDevice[] =
    hub?.webDevices && hub.webDevices.length > 0
      ? hub.webDevices
      : [
          {
            id: session.id,
            provider: session.provider,
            studentName: session.studentName,
            className: session.className,
            schoolName: session.schoolName,
            browserName: session.browserName,
            osName: session.osName,
            deviceLabel: session.deviceLabel,
            firstLoginAt: session.firstLoginAt,
            lastActiveAt: session.lastActiveAt,
            expiresAt: session.expiresAt,
          },
        ];

  const activeLanguageDisplay = locale === "cs" ? "Čeština" : "English";
  const preferencesOverviewSubtitle = [
    activeLanguageDisplay,
    t(`settings.theme.${theme}`),
    isChristmas ? t("settings.christmas.badge") : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const helpLang = locale === "cs" ? "cs" : "en";
  const privacyPolicyURL = `${HELP_HOST}/${helpLang}/articles/10-privacy-policy`;
  const termsOfUseURL = `${HELP_HOST}/${helpLang}/articles/11-terms-and-conditions`;
  const helpCenterURL = `${HELP_HOST}/${helpLang}`;

  // Handlers
  const trimmedNameDraft = nameDraft.trim();
  const nameTooLong = trimmedNameDraft.length > 80;
  const canSaveName =
    hasEditedName && !nameTooLong && trimmedNameDraft !== (hub?.profile.fullName ?? "");

  const handleSaveName = async () => {
    if (!canSaveName || isSavingName) return;
    setIsSavingName(true);
    setActionError(null);
    try {
      const res = await webApi.updateProfileName(trimmedNameDraft);
      setHub((prev) => (prev ? { ...prev, profile: { ...prev.profile, ...res.profile } } : prev));
      setNameDraft(res.profile.fullName ?? "");
      setHasEditedName(false);
      setSavedNameFeedback(true);
      setTimeout(() => setSavedNameFeedback(false), 2200);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update profile name");
    } finally {
      setIsSavingName(false);
    }
  };

  const handleUpdateNotifications = async (patch: Partial<GradeyNotificationPreferences>) => {
    const timezone =
      Intl.DateTimeFormat().resolvedOptions().timeZone || prefs.quiet_hours_time_zone;
    const optimistic: GradeyNotificationPreferences = {
      ...prefs,
      ...patch,
      quiet_hours_time_zone: timezone,
    };
    setHub((prev) => (prev ? { ...prev, notificationPreferences: optimistic } : prev));
    setIsSavingNotifications(true);
    setActionError(null);
    try {
      const res = await webApi.updateNotificationPreferences({
        ...optimistic,
      });
      setHub((prev) =>
        prev ? { ...prev, notificationPreferences: res.notificationPreferences } : prev,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not save notification settings");
      void loadHub();
    } finally {
      setIsSavingNotifications(false);
    }
  };

  const handleToggleAccountNotifications = async (
    account: GradeyLinkedAccount,
    enabled: boolean,
  ) => {
    setMutatingAccountId(account.id);
    setActionError(null);
    setHub((prev) =>
      prev
        ? {
            ...prev,
            linkedAccounts: prev.linkedAccounts.map((a) =>
              a.id === account.id ? { ...a, notificationsEnabled: enabled } : a,
            ),
          }
        : prev,
    );
    try {
      const res = await webApi.updateLinkedAccountNotifications(account.id, enabled);
      setHub((prev) =>
        prev
          ? {
              ...prev,
              linkedAccounts: prev.linkedAccounts.map((a) =>
                a.id === account.id ? res.linkedAccount : a,
              ),
            }
          : prev,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not update school notifications");
      void loadHub();
    } finally {
      setMutatingAccountId(null);
    }
  };

  useEffect(() => {
    if (!canUsePasskey) return;
    let cancelled = false;
    webApi
      .passkeyStatus()
      .then((status) => {
        if (!cancelled) setPasskeyStatus(status);
      })
      .catch(() => {
        // Without the status the row stays hidden.
      });
    return () => {
      cancelled = true;
    };
  }, [canUsePasskey]);

  const handleCreatePasskey = async () => {
    setIsPasskeyBusy(true);
    setPasskeyMessage(null);
    try {
      const passkey = await createPasskey();
      setPasskeyStatus((prev) => ({
        available: true,
        passkeys: [...(prev?.passkeys ?? []), passkey],
      }));
    } catch (error) {
      if (passkeyCancelled(error)) return;
      setPasskeyMessage(
        passkeyAlreadySaved(error) ? t("settings.passkey.exists") : t("settings.passkey.error"),
      );
    } finally {
      setIsPasskeyBusy(false);
    }
  };

  const handleRemovePasskey = async (passkeyId: string) => {
    setIsPasskeyBusy(true);
    setPasskeyMessage(null);
    try {
      const result = await webApi.deletePasskey(passkeyId);
      void forgetPasskeyCredential(result.credentialId);
      setPasskeyStatus((prev) =>
        prev ? { ...prev, passkeys: prev.passkeys.filter((p) => p.id !== passkeyId) } : prev,
      );
      setPasskeyMessage(t("settings.passkey.removed"));
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not remove the passkey");
    } finally {
      setIsPasskeyBusy(false);
    }
  };

  const hasPasskey = (passkeyStatus?.passkeys.length ?? 0) > 0;

  const handleRevokeDevice = async (device: LinkedWebDevice) => {
    if (device.id === session.id) {
      setConfirmingLogout(true);
      return;
    }
    setRevokingDeviceId(device.id);
    setActionError(null);
    try {
      const res = await webApi.revokeWebSession(device.id);
      if (res.signedOutSelf) {
        onForcedSignOut();
        return;
      }
      setHub((prev) =>
        prev ? { ...prev, webDevices: prev.webDevices.filter((d) => d.id !== device.id) } : prev,
      );
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not sign out browser");
    } finally {
      setRevokingDeviceId(null);
    }
  };

  const handleRevokeAllDevices = async () => {
    setIsRevokingAll(true);
    setActionError(null);
    try {
      await webApi.revokeAllWebSessions();
      onForcedSignOut();
    } catch (err) {
      setIsRevokingAll(false);
      setConfirmRevokeAll(false);
      setActionError(err instanceof Error ? err.message : "Could not sign out all web sessions");
    }
  };

  const handleExportData = async () => {
    if (isExporting) return;
    setIsExporting(true);
    setActionError(null);
    try {
      const { exportPayload } = await webApi.exportAccountData();
      const blob = new Blob([JSON.stringify(exportPayload, null, 2)], {
        type: "application/json;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      const todayIso = new Date().toISOString().slice(0, 10);
      link.href = url;
      link.download = `gradey-data-${todayIso}.json`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      setActionError(err instanceof Error ? err.message : "Could not export Gradey data");
    } finally {
      setIsExporting(false);
    }
  };

  const destinationTitle: Record<SettingsDestination, string> = {
    account: t("settings.dest.account"),
    linkedDevices: t("settings.dest.linkedDevices"),
    connected: t("settings.dest.connected"),
    notifications: t("settings.dest.notifications"),
    privacy: t("settings.dest.privacy"),
    preferences: t("settings.dest.preferences"),
    about: t("settings.dest.about"),
  };

  return (
    <div className="settings-ios-stage">
      {/* ROOT OVERVIEW (1:1 with iOS GradeyAccountHubView.overview) */}
      {destination === null ? (
        <div key="overview" className="settings-ios-column settings-stage-enter-overview">
          <div className="settings-overview-header-block">
            <h1 className="settings-display-title">{t("settings.title")}</h1>

            <div className="settings-surface">
              <button
                type="button"
                className="settings-profile-button"
                onClick={() => openPage("account")}
              >
                <AccountAvatar
                  initials={profileInitials}
                  avatarURL={hub?.profile.avatarURL ?? null}
                  size={48}
                />
                <div className="settings-nav-copy">
                  <span className="settings-profile-name">{profileDisplayName}</span>
                  <span className="settings-nav-subtitle">{profileOverviewSubtitle}</span>
                </div>
                {classAbbrev && <span className="settings-subtle-badge">{classAbbrev}</span>}
                <Icon name="arrow-right-01" size={15} className="settings-disclosure" />
              </button>
            </div>
          </div>

          {/* Primary Group */}
          <div className="settings-surface">
            <SettingsOverviewRow
              icon="laptop-phone-sync"
              title={t("settings.dest.linkedDevices")}
              subtitle={t("settings.overview.linkedDevicesCount", { count: webDevices.length })}
              onSelect={() => openPage("linkedDevices")}
            />
            <div className="settings-row-divider settings-row-divider-indented" />
            <SettingsOverviewRow
              icon="link-04"
              title={t("settings.dest.connected")}
              subtitle={connectedOverviewSubtitle}
              warningLabel={hasAttentionNeeded ? t("settings.status.actionRequired") : undefined}
              onSelect={() => openPage("connected")}
            />
            <div className="settings-row-divider settings-row-divider-indented" />
            <SettingsOverviewRow
              icon="notification-01"
              title={t("settings.dest.notifications")}
              subtitle={notificationsOverviewSubtitle}
              onSelect={() => openPage("notifications")}
            />
            <div className="settings-row-divider settings-row-divider-indented" />
            <SettingsOverviewRow
              icon="security-lock"
              title={t("settings.dest.privacy")}
              onSelect={() => openPage("privacy")}
            />
          </div>

          {/* App Group */}
          <div className="settings-master-group">
            <div className="settings-group-label">{t("settings.group.app")}</div>
            <div className="settings-surface">
              <SettingsOverviewRow
                icon="settings-02"
                title={t("settings.dest.preferences")}
                subtitle={preferencesOverviewSubtitle}
                onSelect={() => openPage("preferences")}
              />
              <div className="settings-row-divider settings-row-divider-indented" />
              <SettingsOverviewRow
                icon="help-circle"
                title={t("settings.dest.about")}
                trailingValue={webVersion}
                onSelect={() => openPage("about")}
              />
            </div>
          </div>

          {/* Quick Sign Out Group */}
          <div className="settings-surface">
            <SettingsActionRow
              icon="logout-01"
              title={t("settings.account.logoutRowTitle")}
              destructive
              accessory="none"
              disabled={isLoggingOut}
              onClick={() => setConfirmingLogout(true)}
              testId="logout-button"
            />
          </div>
        </div>
      ) : (
        /* PUSHED SUBPAGE (1:1 with iOS compactRoute & iPhone glass back bar) */
        <div key={destination} className="settings-ios-column settings-stage-enter-detail">
          <header className="settings-ios-navbar">
            <button
              type="button"
              className="settings-glass-back"
              onClick={goBackToOverview}
              aria-label={t("action.back")}
            >
              <Icon name="arrow-left-01" size={18} />
            </button>
            <h1 className="settings-ios-navbar-title">{destinationTitle[destination]}</h1>
            <div className="settings-ios-navbar-slot">
              {(isLoadingHub || isSavingNotifications) && (
                <Icon name="refresh-04" size={15} className="spin" color="var(--text-tertiary)" />
              )}
            </div>
          </header>

          {actionError && (
            <div className="settings-error-banner" role="alert">
              <Icon name="alert-circle" size={16} color="var(--band-poor)" />
              <span>{actionError}</span>
            </div>
          )}

          {/* 1. ACCOUNT */}
          {destination === "account" && (
            <div className="settings-detail-stack">
              {/* Identity Hero */}
              <div className="settings-identity-hero">
                <AccountAvatar
                  initials={profileInitials}
                  avatarURL={hub?.profile.avatarURL ?? null}
                  size={60}
                />
                <div className="settings-nav-copy">
                  <div className="settings-device-title-line">
                    <h2 className="settings-identity-name">{profileDisplayName}</h2>
                    <span className="settings-active-pill">
                      <Icon name="checkmark-badge-02" size={12} />
                      <span>{t("settings.profile.gradeyID")}</span>
                    </span>
                  </div>
                  <span className="settings-nav-subtitle" style={{ whiteSpace: "normal" }}>
                    {[classAbbrev, schoolName].filter(Boolean).join(" · ") || providerLabel}
                  </span>
                </div>
              </div>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.account.profile.title")}</h3>
                <div className="settings-surface settings-surface-padded">
                  <div className="settings-field-group">
                    <div className="settings-field-label-row">
                      <label className="settings-field-label" htmlFor="gradey-full-name-input">
                        {t("settings.account.name.title")}
                      </label>
                      {savedNameFeedback && (
                        <span className="settings-saved-pill">
                          <Icon name="tick-02" size={12} />
                          <span>{t("settings.account.name.saved")}</span>
                        </span>
                      )}
                    </div>
                    <input
                      id="gradey-full-name-input"
                      type="text"
                      className="settings-brand-input"
                      placeholder={t("settings.account.name.placeholder")}
                      value={nameDraft}
                      onChange={(e) => {
                        setNameDraft(e.target.value);
                        setHasEditedName(true);
                      }}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && canSaveName) {
                          void handleSaveName();
                        }
                      }}
                    />
                    <span className="settings-field-caption">
                      {t("settings.account.name.caption")}
                    </span>

                    {nameTooLong && (
                      <div className="settings-inline-error">
                        <Icon name="alert-circle" size={14} color="var(--band-poor)" />
                        <span>{t("settings.account.name.tooLong")}</span>
                      </div>
                    )}

                    {(canSaveName || isSavingName) && (
                      <button
                        type="button"
                        className="settings-tinted-btn"
                        disabled={!canSaveName || isSavingName}
                        onClick={() => void handleSaveName()}
                      >
                        {isSavingName ? (
                          <Icon name="refresh-04" size={15} className="spin" />
                        ) : (
                          <span>{t("settings.account.name.save")}</span>
                        )}
                      </button>
                    )}
                  </div>

                  <div className="settings-row-divider" style={{ margin: "18px 0 14px" }} />

                  <SettingsValueRow
                    label={t("settings.account.appleID.title")}
                    value={hub?.profile.email || t("settings.account.appleConnected")}
                    compact
                  />
                  <div className="settings-row-divider" style={{ margin: "14px 0" }} />
                  <div className="settings-value-row" data-compact="true">
                    <span className="settings-value-label">
                      {t("settings.account.gradeyIdStatus")}
                    </span>
                    <span className="settings-verified-inline">
                      <Icon name="checkmark-badge-02" size={15} color="var(--brand-primary)" />
                      <span>{t("settings.account.gradeyIdVerified")}</span>
                    </span>
                  </div>
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.studentSection")}</h3>
                <div className="settings-surface">
                  <SettingsValueRow
                    label={t("settings.studentName")}
                    value={parsedSchoolStudent.fullName}
                  />
                  {classAbbrev && (
                    <>
                      <div className="settings-row-divider settings-row-divider-text" />
                      <SettingsValueRow label={t("settings.class")} value={classAbbrev} />
                    </>
                  )}
                  {schoolName && (
                    <>
                      <div className="settings-row-divider settings-row-divider-text" />
                      <SettingsValueRow
                        label={t("settings.school")}
                        value={schoolName}
                        multiline
                      />
                    </>
                  )}
                  {user?.userTypeText && (
                    <>
                      <div className="settings-row-divider settings-row-divider-text" />
                      <SettingsValueRow label={t("settings.role")} value={user.userTypeText} />
                    </>
                  )}
                  {user?.studyYear != null && (
                    <>
                      <div className="settings-row-divider settings-row-divider-text" />
                      <SettingsValueRow
                        label={t("settings.studyYear")}
                        value={String(user.studyYear)}
                        tabular
                      />
                    </>
                  )}
                  <div className="settings-row-divider settings-row-divider-text" />
                  <SettingsValueRow label={t("settings.provider")} value={providerLabel} />
                </div>
              </section>

              <section className="settings-section-block">
                <div className="settings-surface">
                  <SettingsActionRow
                    icon="logout-01"
                    title={t("settings.account.logoutRowTitle")}
                    subtitle={t("settings.account.logoutRowSubtitle")}
                    destructive
                    accessory="none"
                    disabled={isLoggingOut}
                    onClick={() => setConfirmingLogout(true)}
                    testId="logout-button"
                  />
                </div>
              </section>
            </div>
          )}

          {/* 2. LINKED DEVICES */}
          {destination === "linkedDevices" && (
            <div className="settings-detail-stack">
              <div className="settings-hero-note">
                <div className="settings-hero-note-heading">
                  <Icon name="laptop-phone-sync" size={22} color="var(--brand-primary)" />
                  <h3>{t("settings.session.heroTitle")}</h3>
                </div>
                <p>{t("settings.session.heroBody")}</p>
              </div>

              <SettingsFootnote icon="smart-phone-01" text={t("settings.session.macHint")} />

              <details className="settings-assistants">
                <summary>
                  <span className="assistant-pair" aria-hidden="true">
                    <AssistantLogo host="chatgpt.com" verified size={22} />
                    <AssistantLogo host="claude.ai" verified size={22} />
                  </span>
                  <span>ChatGPT &amp; Claude</span>
                  <span className="assistant-beta">{t("assistants.beta")}</span>
                  <Icon name="arrow-right-01" size={16} />
                </summary>
                <p>{t("assistants.requirement")}</p>
                <AssistantGuide locale={locale} devices={webDevices} />
              </details>

              {canUsePasskey && passkeyStatus?.available && (
                <section className="settings-section-block" data-testid="passkey-settings">
                  <h3 className="settings-detail-header">{t("settings.passkey.section")}</h3>
                  <div className="settings-surface">
                    {passkeyStatus.passkeys.length === 0 ? (
                      <SettingsActionRow
                        icon="key-01"
                        title={t("settings.passkey.create")}
                        subtitle={t("settings.passkey.createSubtitle")}
                        accessory={isPasskeyBusy ? "spinner" : "none"}
                        disabled={isPasskeyBusy}
                        onClick={() => void handleCreatePasskey()}
                        testId="passkey-create-button"
                      />
                    ) : (
                      passkeyStatus.passkeys.map((passkey, index) => (
                        <div key={passkey.id}>
                          {index > 0 && (
                            <div className="settings-row-divider settings-row-divider-indented" />
                          )}
                          <div className="settings-linked-device-row">
                            <div className="settings-linked-device-top">
                              <SettingsIcon name="key-01" />
                              <div className="settings-nav-copy">
                                <span className="settings-row-title settings-semibold">
                                  {t(
                                    passkey.thisBrowser
                                      ? "settings.passkey.title"
                                      : passkey.createdFrom === "app"
                                        ? "settings.passkey.titleApp"
                                        : "settings.passkey.titleOther",
                                  )}
                                </span>
                                <span className="settings-nav-subtitle" style={{ whiteSpace: "normal" }}>
                                  {[
                                    t("settings.passkey.created", {
                                      date: formatShortDate(passkey.createdAt, locale),
                                    }),
                                    passkey.lastUsedAt
                                      ? t("settings.passkey.lastUsed", {
                                        date: formatShortDate(passkey.lastUsedAt, locale),
                                      })
                                      : null,
                                  ]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </span>
                              </div>
                              <button
                                type="button"
                                className="settings-revoke-pill"
                                disabled={isPasskeyBusy}
                                onClick={() => void handleRemovePasskey(passkey.id)}
                                data-testid="passkey-remove-button"
                              >
                                {isPasskeyBusy ? (
                                  <Icon name="refresh-04" size={13} className="spin" />
                                ) : (
                                  <span>{t("settings.passkey.remove")}</span>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      ))
                    )}
                  </div>
                  <p className="settings-passkey-message">
                    {passkeyMessage ??
                      t(
                        !hasPasskey || passkeyStatus.schoolSignInReady == null
                          ? "settings.passkey.note"
                          : passkeyStatus.schoolSignInReady
                            ? "settings.passkey.readyNote"
                            : "settings.passkey.waitingNote",
                      )}
                  </p>
                </section>
              )}

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.sessionSection")}</h3>
                <div className="settings-surface">
                  {webDevices.map((dev, index) => {
                    const isCurrent = dev.id === session.id;
                    const isRevoking = revokingDeviceId === dev.id;
                    const devIcon = dev.osName.toLowerCase().includes("ios")
                      ? "smart-phone-01"
                      : "laptop";
                    return (
                      <div key={dev.id}>
                        {index > 0 && (
                          <div className="settings-row-divider settings-row-divider-indented" />
                        )}
                        <div className="settings-linked-device-row">
                          <div className="settings-linked-device-top">
                            {dev.connectionKind === "connector" ? (
                              <AssistantLogo host={dev.connectorHost} verified={dev.connectorVerified} size={22}
                                fallback={<SettingsIcon name="ai-chat-02" />} />
                            ) : <SettingsIcon name={devIcon} />}
                            <div className="settings-nav-copy">
                              <div className="settings-device-title-line">
                                <span className="settings-row-title settings-semibold">
                                  {dev.browserName}
                                </span>
                                {isCurrent && (
                                  <span className="settings-active-pill">
                                    {t("settings.session.currentBadge")}
                                  </span>
                                )}
                              </div>
                              <span className="settings-nav-subtitle" style={{ whiteSpace: "normal" }}>
                                {[dev.connectorHost || dev.osName, dev.schoolName || dev.studentName]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </span>
                            </div>

                            <button
                              type="button"
                              className="settings-revoke-pill"
                              disabled={isRevoking || isLoggingOut}
                              onClick={() => void handleRevokeDevice(dev)}
                            >
                              {isRevoking ? (
                                <Icon name="refresh-04" size={13} className="spin" />
                              ) : (
                                <span>{t(dev.connectionKind === "connector" ? "settings.linkedDevices.disconnect" : "settings.linkedDevices.revoke.button")}</span>
                              )}
                            </button>
                          </div>

                          <div className="settings-linked-device-times tabular">
                            <div>
                              {t("settings.firstLogin")} · {formatDateTime(dev.firstLoginAt, locale)}
                            </div>
                            <div>
                              {t("settings.lastActive")} · {formatDateTime(dev.lastActiveAt, locale)}
                            </div>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {webDevices.length > 1 && (
                  <div className="settings-surface" style={{ marginTop: "14px" }}>
                    <SettingsActionRow
                      icon="logout-01"
                      title={t("settings.linkedDevices.revokeAll.action")}
                      destructive
                      accessory="none"
                      disabled={isRevokingAll}
                      onClick={() => setConfirmRevokeAll(true)}
                    />
                  </div>
                )}
              </section>
            </div>
          )}

          {/* 3. CONNECTED SERVICES */}
          {destination === "connected" && (
            <div className="settings-detail-stack">
              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.connected.school.title")}</h3>
                <div className="settings-surface">
                  {(schoolAccounts.length > 0
                    ? schoolAccounts
                    : [
                        {
                          id: `local-${session.id}`,
                          provider: session.provider,
                          providerUserID: null,
                          displayName: parsedSchoolStudent.fullName,
                          schoolName: schoolName ?? providerLabel,
                          canteenName: null,
                          status: "active" as const,
                          notificationsEnabled: true,
                          lastPolledAt: null,
                          lastSyncedAt: session.lastActiveAt,
                          actionRequiredReason: null,
                        },
                      ]
                  ).map((acc, idx) => {
                    const isRealCloudAccount = !acc.id.startsWith("local-");
                    const isInUse =
                      hub?.profile.activeSchoolAccountId === acc.id || schoolAccounts.length <= 1;
                    const syncTs = acc.lastSyncedAt || acc.lastPolledAt;
                    const syncLabel = acc.lastSyncedAt
                      ? t("settings.connected.lastSync")
                      : t("settings.connected.lastChecked");
                    return (
                      <div key={acc.id}>
                        {idx > 0 && (
                          <div className="settings-row-divider settings-row-divider-indented" />
                        )}
                        <div className="settings-connected-account-row">
                          <div className="settings-connected-top">
                            <SettingsIcon name="school" />
                            <div className="settings-nav-copy">
                              <span className="settings-row-title settings-semibold">
                                {parseStudentDisplayName(
                                  acc.displayName,
                                  classAbbrev,
                                  acc.provider === "eduPage" ? "eduPage" : "bakalari",
                                ).fullName || acc.displayName}
                              </span>
                              <span className="settings-nav-subtitle" style={{ whiteSpace: "normal" }}>
                                {acc.schoolName ||
                                  (acc.provider === "eduPage" ? "EduPage" : "Bakaláři")}
                              </span>
                            </div>
                            <span
                              className="settings-active-pill"
                              data-warning={acc.status !== "active"}
                            >
                              <Icon
                                name={acc.status === "active" ? "tick-02" : "alert-02"}
                                size={12}
                              />
                              <span>
                                {acc.status !== "active"
                                  ? acc.actionRequiredReason || t("settings.status.actionRequired")
                                  : isInUse && schoolAccounts.length > 1
                                    ? t("settings.status.inUse")
                                    : t("settings.status.active")}
                              </span>
                            </span>
                          </div>

                          <div className="settings-connected-sub">
                            {syncTs && (
                              <div className="settings-sync-caption tabular">
                                {syncLabel} · {formatDateTime(syncTs, locale)}
                              </div>
                            )}

                            {isRealCloudAccount && (
                              <div className="settings-inline-toggle-row">
                                <span>{t("settings.connected.markNotifications")}</span>
                                <IOSSwitch
                                  checked={acc.notificationsEnabled}
                                  disabled={
                                    mutatingAccountId === acc.id || !prefs.new_marks_enabled
                                  }
                                  onChange={(enabled) =>
                                    void handleToggleAccountNotifications(acc, enabled)
                                  }
                                />
                              </div>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.connected.canteen.title")}</h3>
                <div className="settings-surface">
                  {canteenAccounts.length === 0 ? (
                    <div className="settings-feature-row">
                      <SettingsIcon name="restaurant-02" color="var(--text-secondary)" />
                      <div className="settings-nav-copy">
                        <span className="settings-row-title">
                          {t("settings.connected.canteen.emptyTitle")}
                        </span>
                        <span className="settings-feature-desc">
                          {t("settings.connected.canteen.emptyBody")}
                        </span>
                      </div>
                    </div>
                  ) : (
                    canteenAccounts.map((canteen, idx) => (
                      <div key={canteen.id}>
                        {idx > 0 && (
                          <div className="settings-row-divider settings-row-divider-indented" />
                        )}
                        <div className="settings-connected-account-row">
                          <div className="settings-connected-top">
                            <SettingsIcon name="restaurant-02" />
                            <div className="settings-nav-copy">
                              <span className="settings-row-title settings-semibold">
                                {canteen.displayName}
                              </span>
                              <span className="settings-nav-subtitle">
                                {canteen.canteenName || "Strava.cz"}
                              </span>
                            </div>
                            <span className="settings-active-pill">
                              <span>{t("settings.status.active")}</span>
                            </span>
                          </div>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </section>

              <SettingsFootnote icon="information-circle" text={t("settings.connected.mobileNote")} />
            </div>
          )}

          {/* 4. NOTIFICATIONS */}
          {destination === "notifications" && (
            <div className="settings-detail-stack">
              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.notifications.marksTitle")}</h3>
                <div className="settings-surface settings-surface-padded">
                  <div className="settings-switch-row">
                    <span className="settings-row-title">
                      {t("settings.notifications.marksToggle")}
                    </span>
                    <IOSSwitch
                      checked={prefs.new_marks_enabled}
                      disabled={isSavingNotifications}
                      onChange={(enabled) =>
                        void handleUpdateNotifications({ new_marks_enabled: enabled })
                      }
                    />
                  </div>

                  <div className="settings-row-divider" style={{ margin: "16px 0" }} />

                  <div className="settings-switch-row settings-switch-row-wrap">
                    <span className="settings-row-title">
                      {t("settings.notifications.lockScreen")}
                    </span>
                    <div className="segmented-control">
                      {(
                        [
                          ["private_summary", t("settings.notifications.privateSummary")],
                          ["mark_and_subject", t("settings.notifications.markAndSubject")],
                          ["full_details", t("settings.notifications.fullDetails")],
                        ] as Array<[NotificationLockScreenDetail, string]>
                      ).map(([value, label]) => (
                        <button
                          key={value}
                          type="button"
                          className="segmented-btn"
                          disabled={!prefs.new_marks_enabled || isSavingNotifications}
                          data-active={prefs.lock_screen_detail === value}
                          onClick={() =>
                            void handleUpdateNotifications({ lock_screen_detail: value })
                          }
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">
                  {t("settings.notifications.quietHoursTitle")}
                </h3>
                <div className="settings-surface settings-surface-padded">
                  <div className="settings-switch-row">
                    <span className="settings-row-title">
                      {t("settings.notifications.quietHoursToggle")}
                    </span>
                    <IOSSwitch
                      checked={prefs.quiet_hours_enabled}
                      disabled={!prefs.new_marks_enabled || isSavingNotifications}
                      onChange={(enabled) =>
                        void handleUpdateNotifications({ quiet_hours_enabled: enabled })
                      }
                    />
                  </div>

                  <div className="settings-row-divider" style={{ margin: "16px 0" }} />

                  <div className="settings-time-grid">
                    <label className="settings-switch-row">
                      <span className="settings-value-label">
                        {t("settings.notifications.starts")}
                      </span>
                      <input
                        type="time"
                        className="settings-time-pill tabular"
                        disabled={
                          !prefs.new_marks_enabled ||
                          !prefs.quiet_hours_enabled ||
                          isSavingNotifications
                        }
                        value={minuteToTimeInput(prefs.quiet_hours_start_minute)}
                        onChange={(e) => {
                          const m = timeInputToMinute(e.target.value);
                          if (m != null) {
                            void handleUpdateNotifications({ quiet_hours_start_minute: m });
                          }
                        }}
                      />
                    </label>

                    <label className="settings-switch-row">
                      <span className="settings-value-label">
                        {t("settings.notifications.ends")}
                      </span>
                      <input
                        type="time"
                        className="settings-time-pill tabular"
                        disabled={
                          !prefs.new_marks_enabled ||
                          !prefs.quiet_hours_enabled ||
                          isSavingNotifications
                        }
                        value={minuteToTimeInput(prefs.quiet_hours_end_minute)}
                        onChange={(e) => {
                          const m = timeInputToMinute(e.target.value);
                          if (m != null) {
                            void handleUpdateNotifications({ quiet_hours_end_minute: m });
                          }
                        }}
                      />
                    </label>
                  </div>
                </div>
              </section>

              <SettingsFootnote
                icon="information-circle"
                text={t("settings.notifications.syncedNote")}
              />
            </div>
          )}

          {/* 5. PRIVACY & DATA */}
          {destination === "privacy" && (
            <div className="settings-detail-stack">
              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.privacy.documentsSection")}</h3>
                <div className="settings-surface">
                  <SettingsExternalLinkRow
                    icon="security-lock"
                    title={t("settings.privacy.privacyPolicy")}
                    subtitle={t("settings.privacy.privacyCaption")}
                    href={privacyPolicyURL}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsExternalLinkRow
                    icon="left-to-right-list-bullet"
                    title={t("settings.privacy.termsOfUse")}
                    subtitle={t("settings.privacy.termsCaption")}
                    href={termsOfUseURL}
                  />
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.privacy.exportTitle")}</h3>
                <div className="settings-surface">
                  <SettingsActionRow
                    icon="file-export"
                    title={
                      isExporting
                        ? t("settings.privacy.exportPreparing")
                        : t("settings.privacy.exportPrepare")
                    }
                    subtitle={t("settings.privacy.exportCaption")}
                    accessory={isExporting ? "spinner" : "disclosure"}
                    disabled={isExporting}
                    onClick={() => void handleExportData()}
                  />
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.privacy.securitySection")}</h3>
                <div className="settings-surface">
                  <SettingsFeatureRow
                    icon="security-check"
                    title={t("settings.privacy.zeroPasswords.title")}
                    description={t("settings.privacy.zeroPasswords.body")}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsFeatureRow
                    icon="key-01"
                    title={t("settings.privacy.isolatedTokens.title")}
                    description={t("settings.privacy.isolatedTokens.body")}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsFeatureRow
                    icon="view"
                    title={t("settings.privacy.readOnly.title")}
                    description={t("settings.privacy.readOnly.body")}
                  />
                </div>
              </section>

              <SettingsFootnote icon="information-circle" text={t("settings.privacy.deleteNote")} />
            </div>
          )}

          {/* 6. LANGUAGE & PREFERENCES */}
          {destination === "preferences" && (
            <div className="settings-detail-stack">
              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.language")}</h3>
                <div className="settings-surface">
                  <SettingsLanguageRow
                    label="English"
                    checked={locale === "en"}
                    onSelect={() => onChangeLocale("en")}
                  />
                  <div className="settings-row-divider settings-row-divider-text" />
                  <SettingsLanguageRow
                    label="Čeština"
                    checked={locale === "cs"}
                    onSelect={() => onChangeLocale("cs")}
                  />
                </div>

                {/* Chronically Online Toggle (1:1 with AppLanguagePicker.swift) */}
                <div
                  className="settings-surface settings-surface-padded"
                  style={{ marginTop: "8px" }}
                >
                  <div className="settings-switch-row">
                    <div className="settings-nav-copy">
                      <span className="settings-row-title">
                        {t("settings.language.chronicallyOnline.title")}
                      </span>
                      <span className="settings-nav-subtitle" style={{ whiteSpace: "normal" }}>
                        {t("settings.language.chronicallyOnline.subtitle")}
                      </span>
                    </div>
                    <IOSSwitch checked={chronicallyOnline} onChange={onChangeChronicallyOnline} />
                  </div>
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.theme")}</h3>
                <div className="settings-theme-cards" role="radiogroup" aria-label={t("settings.theme")}>
                  {(
                    [
                      ["system", "laptop", t("settings.theme.system")],
                      ["light", "sun-01", t("settings.theme.light")],
                      ["dark", "moon-02", t("settings.theme.dark")],
                    ] as Array<[ThemeMode, string, string]>
                  ).map(([mode, iconName, label]) => {
                    const active = theme === mode;
                    return (
                      <button
                        key={mode}
                        type="button"
                        role="radio"
                        aria-checked={active}
                        className="settings-theme-card"
                        data-active={active}
                        onClick={() => onChangeTheme(mode)}
                      >
                        <Icon
                          name={iconName}
                          size={20}
                          color={active ? "var(--brand-primary)" : "var(--text-secondary)"}
                        />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.christmas.section")}</h3>
                <div className="settings-surface">
                  <SettingsOptionRow
                    icon="snow"
                    title={t("settings.christmas.auto")}
                    subtitle={t("settings.christmas.autoDesc")}
                    checked={christmasOverride === "auto"}
                    onSelect={() => onChangeChristmasOverride("auto")}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsOptionRow
                    icon="sparkles"
                    title={t("settings.christmas.on")}
                    subtitle={t("settings.christmas.onDesc")}
                    checked={christmasOverride === "on"}
                    onSelect={() => onChangeChristmasOverride("on")}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsOptionRow
                    icon="sun-01"
                    title={t("settings.christmas.off")}
                    subtitle={t("settings.christmas.offDesc")}
                    checked={christmasOverride === "off"}
                    onSelect={() => onChangeChristmasOverride("off")}
                  />
                </div>
              </section>

              <SettingsFootnote
                icon="information-circle"
                text={t("settings.preferences.localNote")}
              />
            </div>
          )}

          {/* 7. SUPPORT & ABOUT */}
          {destination === "about" && (
            <div className="settings-detail-stack">
              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.support.section")}</h3>
                <div className="settings-surface">
                  <SettingsExternalLinkRow
                    icon="message-multiple-01"
                    title={t("settings.support.helpCenter")}
                    subtitle={t("settings.support.helpCenterSub")}
                    href={helpCenterURL}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsExternalLinkRow
                    icon="mail-01"
                    title={t("settings.support.contact")}
                    subtitle={FILIP_EMAIL}
                    href={`mailto:${FILIP_EMAIL}`}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsExternalLinkRow
                    icon="github-01"
                    title={t("settings.support.github")}
                    subtitle={t("settings.support.githubSub")}
                    href={GITHUB_REPO_URL}
                  />
                </div>
              </section>

              <section className="settings-section-block">
                <h3 className="settings-detail-header">{t("settings.about.section")}</h3>
                <div className="settings-surface">
                  <SettingsActionRow
                    icon="user-group"
                    title={t("settings.about.credits")}
                    subtitle={t("settings.about.creditsSub")}
                    onClick={() => setCreditsOpen(true)}
                  />
                  <div className="settings-row-divider settings-row-divider-indented" />
                  <SettingsExternalLinkRow
                    icon="sparkles"
                    title={t("settings.about.changelog")}
                    subtitle={t("settings.about.changelogSub")}
                    href="/changelog"
                  />
                  <div className="settings-row-divider settings-row-divider-text" />
                  <SettingsValueRow
                    label={t("settings.about.version")}
                    value={webVersion + " (web)"}
                    tabular
                  />
                  <div className="settings-row-divider settings-row-divider-text" />
                  <SettingsValueRow
                    label={t("settings.about.ecosystem")}
                    value={t("settings.about.ecosystemValue")}
                  />
                  <div className="settings-row-divider settings-row-divider-text" />
                  <SettingsValueRow
                    label={t("settings.about.accessMode")}
                    value={t("settings.about.accessModeValue")}
                  />
                </div>
              </section>
            </div>
          )}
        </div>
      )}

      {/* Credits Sheet (1:1 with CreditsView.swift) */}
      {creditsOpen && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="credits-modal-title"
          onClick={() => setCreditsOpen(false)}
        >
          <div
            className="modal-sheet settings-credits-sheet"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="settings-modal-header">
              <h2 id="credits-modal-title" className="settings-modal-display">
                {t("settings.about.credits")}
              </h2>
              <button
                type="button"
                className="settings-modal-close"
                onClick={() => setCreditsOpen(false)}
                aria-label={t("action.close")}
              >
                <Icon name="cancel-01" size={15} />
              </button>
            </div>

            <a
              className="settings-surface settings-surface-padded settings-openside-block"
              href={OPENSIDE_URL}
              target="_blank"
              rel="noopener noreferrer"
            >
              <span className="settings-group-label" style={{ padding: 0 }}>
                {t("credits.madeBy")}
              </span>
              <div className="settings-openside-wordmark">
                <span>Open</span>
                <span style={{ color: "#732ed1" }}>Side</span>
              </div>
              <span className="settings-inline-brand-link">
                <span>openside.tech</span>
                <Icon name="arrow-up-right-01" size={13} />
              </span>
            </a>

            <div className="settings-surface">
              <div className="settings-credit-person">
                <SettingsIcon name="user" />
                <div className="settings-nav-copy">
                  <span className="settings-credit-role">{t("credits.leadDeveloper")}</span>
                  <span className="settings-credit-name">Filip Bukovina</span>
                  <div className="settings-credit-links">
                    <a href={`mailto:${FILIP_EMAIL}`} className="settings-inline-brand-link">
                      <Icon name="mail-01" size={13} />
                      <span>{FILIP_EMAIL}</span>
                    </a>
                    <a
                      href={FILIP_INSTAGRAM}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="settings-inline-brand-link"
                    >
                      <Icon name="arrow-up-right-01" size={13} />
                      <span>@bukovinafilip</span>
                    </a>
                  </div>
                </div>
              </div>

              <div className="settings-row-divider settings-row-divider-indented" />

              <div className="settings-credit-person">
                <SettingsIcon name="user" />
                <div className="settings-nav-copy">
                  <span className="settings-credit-role">{t("credits.leadGraphics")}</span>
                  <span className="settings-credit-name">Tomáš Vlk</span>
                  <div className="settings-credit-links">
                    <a href={`mailto:${TOMAS_EMAIL}`} className="settings-inline-brand-link">
                      <Icon name="mail-01" size={13} />
                      <span>{TOMAS_EMAIL}</span>
                    </a>
                  </div>
                </div>
              </div>
            </div>

            <div className="settings-surface settings-surface-padded">
              <div className="settings-row-title settings-semibold">
                {t("credits.bakalariTitle")}
              </div>
              <div className="settings-feature-desc" style={{ marginTop: "4px" }}>
                {t("credits.bakalariBody")}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sign Out of This Browser Confirmation Modal */}
      {confirmingLogout && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="logout-confirm-title"
          onClick={() => {
            if (!isLoggingOut) setConfirmingLogout(false);
          }}
        >
          <div
            className="modal-sheet settings-confirm-sheet"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="settings-confirm-header">
              <div className="settings-confirm-icon" aria-hidden="true">
                <Icon name="logout-01" size={20} color="var(--band-poor)" />
              </div>
              <div>
                <h2 id="logout-confirm-title" className="settings-confirm-title">
                  {t("settings.logoutConfirm.title")}
                </h2>
                <p className="settings-confirm-body">
                  {hasPasskey ? t("settings.logoutConfirm.bodyPasskey") : t("settings.logoutConfirm.body")}
                </p>
              </div>
            </div>

            <div className="settings-confirm-actions">
              <button
                type="button"
                className="icon-btn"
                disabled={isLoggingOut}
                onClick={() => setConfirmingLogout(false)}
              >
                <span>{t("action.cancel")}</span>
              </button>
              <button
                type="button"
                className="settings-danger-btn"
                disabled={isLoggingOut}
                onClick={onLogout}
                data-testid="logout-confirm-button"
              >
                <Icon
                  name={isLoggingOut ? "refresh-04" : "logout-01"}
                  size={15}
                  className={isLoggingOut ? "spin" : ""}
                />
                <span>{t("action.logout")}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Revoke All Web Sessions Confirmation Modal */}
      {confirmRevokeAll && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-labelledby="revoke-all-title"
          onClick={() => {
            if (!isRevokingAll) setConfirmRevokeAll(false);
          }}
        >
          <div
            className="modal-sheet settings-confirm-sheet"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="settings-confirm-header">
              <div className="settings-confirm-icon" aria-hidden="true">
                <Icon name="logout-01" size={20} color="var(--band-poor)" />
              </div>
              <div>
                <h2 id="revoke-all-title" className="settings-confirm-title">
                  {t("settings.linkedDevices.revokeAll.title")}
                </h2>
                <p className="settings-confirm-body">{t("settings.linkedDevices.revokeAll.body")}</p>
              </div>
            </div>

            <div className="settings-confirm-actions">
              <button
                type="button"
                className="icon-btn"
                disabled={isRevokingAll}
                onClick={() => setConfirmRevokeAll(false)}
              >
                <span>{t("action.cancel")}</span>
              </button>
              <button
                type="button"
                className="settings-danger-btn"
                disabled={isRevokingAll}
                onClick={() => void handleRevokeAllDevices()}
              >
                <Icon
                  name={isRevokingAll ? "refresh-04" : "logout-01"}
                  size={15}
                  className={isRevokingAll ? "spin" : ""}
                />
                <span>{t("settings.linkedDevices.revokeAll.action")}</span>
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function AccountAvatar({
  initials,
  avatarURL,
  size = 48,
}: {
  initials: string;
  avatarURL: string | null;
  size?: number;
}) {
  const [imgFailed, setImgFailed] = useState(false);
  if (avatarURL && !imgFailed) {
    return (
      <img
        src={avatarURL}
        alt=""
        className="settings-avatar-img"
        style={{ width: `${size}px`, height: `${size}px` }}
        onError={() => setImgFailed(true)}
      />
    );
  }
  return (
    <div
      className="settings-avatar"
      style={{
        width: `${size}px`,
        height: `${size}px`,
        fontSize: `${Math.round(size * 0.36)}px`,
      }}
      aria-hidden="true"
    >
      {initials || <Icon name="user" size={Math.round(size * 0.42)} />}
    </div>
  );
}

function SettingsIcon({ name, color }: { name: string; color?: string }) {
  return (
    <span className="settings-icon-frame" style={{ color: color ?? "var(--brand-primary)" }}>
      <Icon name={name} size={18} />
    </span>
  );
}

function IOSSwitch({
  checked,
  disabled = false,
  onChange,
}: {
  checked: boolean;
  disabled?: boolean;
  onChange: (next: boolean) => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      disabled={disabled}
      className="ios-switch"
      data-checked={checked}
      onClick={() => onChange(!checked)}
    >
      <span className="ios-switch-thumb" />
    </button>
  );
}

function SettingsOverviewRow({
  icon,
  title,
  subtitle,
  warningLabel,
  trailingValue,
  onSelect,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  warningLabel?: string;
  trailingValue?: string;
  onSelect: () => void;
}) {
  return (
    <button type="button" className="settings-nav-row" onClick={onSelect}>
      <SettingsIcon name={icon} />
      <div className="settings-nav-copy">
        <span className="settings-row-title">{title}</span>
        {warningLabel && (
          <span className="settings-warning-line">
            <Icon name="alert-circle" size={13} />
            <span>{warningLabel}</span>
          </span>
        )}
        {subtitle && <span className="settings-nav-subtitle">{subtitle}</span>}
      </div>
      {trailingValue && <span className="settings-trailing-meta tabular">{trailingValue}</span>}
      <Icon name="arrow-right-01" size={14} className="settings-disclosure" />
    </button>
  );
}

function SettingsValueRow({
  label,
  value,
  tabular = false,
  multiline = false,
  compact = false,
}: {
  label: string;
  value: string;
  tabular?: boolean;
  multiline?: boolean;
  compact?: boolean;
}) {
  return (
    <div className="settings-value-row" data-multiline={multiline} data-compact={compact}>
      <span className="settings-value-label">{label}</span>
      <span className={`settings-value-text ${tabular ? "tabular" : ""}`.trim()}>{value}</span>
    </div>
  );
}

function SettingsActionRow({
  icon,
  title,
  subtitle,
  destructive = false,
  accessory = "disclosure",
  disabled = false,
  onClick,
  testId,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  destructive?: boolean;
  accessory?: "disclosure" | "spinner" | "none";
  disabled?: boolean;
  onClick: () => void;
  testId?: string;
}) {
  const tint = destructive ? "var(--band-poor)" : undefined;
  return (
    <button
      type="button"
      className="settings-action-row"
      data-destructive={destructive}
      disabled={disabled}
      onClick={onClick}
      data-testid={testId}
    >
      <SettingsIcon name={icon} color={tint} />
      <div className="settings-nav-copy">
        <span className="settings-row-title" style={tint ? { color: tint } : undefined}>
          {title}
        </span>
        {subtitle && <span className="settings-nav-subtitle">{subtitle}</span>}
      </div>
      {accessory === "disclosure" && (
        <Icon name="arrow-right-01" size={14} className="settings-disclosure" />
      )}
      {accessory === "spinner" && (
        <Icon name="refresh-04" size={15} className="spin" color="var(--brand-primary)" />
      )}
    </button>
  );
}

function SettingsExternalLinkRow({
  icon,
  title,
  subtitle,
  href,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  href: string;
}) {
  const isMail = href.startsWith("mailto:");
  return (
    <a
      className="settings-action-row settings-link-row"
      href={href}
      target={isMail ? undefined : "_blank"}
      rel={isMail ? undefined : "noopener noreferrer"}
    >
      <SettingsIcon name={icon} />
      <div className="settings-nav-copy">
        <span className="settings-row-title">{title}</span>
        {subtitle && <span className="settings-nav-subtitle">{subtitle}</span>}
      </div>
      <Icon
        name={isMail ? "arrow-right-01" : "arrow-up-right-01"}
        size={14}
        className="settings-disclosure"
      />
    </a>
  );
}

function SettingsLanguageRow({
  label,
  checked,
  onSelect,
}: {
  label: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="settings-language-row"
      role="radio"
      aria-checked={checked}
      data-checked={checked}
      onClick={onSelect}
    >
      <span className="settings-row-title">{label}</span>
      <span className="settings-check-slot" aria-hidden="true">
        {checked && <Icon name="checkmark-circle-02" size={19} color="var(--brand-primary)" />}
      </span>
    </button>
  );
}

function SettingsOptionRow({
  icon,
  title,
  subtitle,
  checked,
  onSelect,
}: {
  icon: string;
  title: string;
  subtitle?: string;
  checked: boolean;
  onSelect: () => void;
}) {
  return (
    <button
      type="button"
      className="settings-option-row"
      role="radio"
      aria-checked={checked}
      data-checked={checked}
      onClick={onSelect}
    >
      <SettingsIcon name={icon} />
      <div className="settings-nav-copy">
        <span className="settings-row-title">{title}</span>
        {subtitle && <span className="settings-nav-subtitle">{subtitle}</span>}
      </div>
      <span className="settings-check-slot" aria-hidden="true">
        {checked && <Icon name="checkmark-circle-02" size={19} color="var(--brand-primary)" />}
      </span>
    </button>
  );
}

function SettingsFeatureRow({
  icon,
  title,
  description,
}: {
  icon: string;
  title: string;
  description: ReactNode;
}) {
  return (
    <div className="settings-feature-row">
      <SettingsIcon name={icon} />
      <div className="settings-nav-copy">
        <span className="settings-row-title">{title}</span>
        <span className="settings-feature-desc">{description}</span>
      </div>
    </div>
  );
}

function SettingsFootnote({ icon, text }: { icon: string; text: string }) {
  return (
    <div className="settings-footnote">
      <Icon name={icon} size={14} color="var(--text-secondary)" />
      <span>{text}</span>
    </div>
  );
}
