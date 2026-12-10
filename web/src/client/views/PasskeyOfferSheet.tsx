import { useEffect, useState } from "react";
import { webApi } from "../api.ts";
import { translate, type WebLocale } from "../../shared/i18n.ts";
import { Icon } from "../components/Primitives.tsx";
import { createPasskey, passkeyAlreadySaved, passkeyCancelled, passkeysSupported } from "../passkeys.ts";

const DISMISSED_KEY = "gradey.passkeyOffer.dismissed";

function dismissedSessions(): string[] {
  try {
    const parsed = JSON.parse(window.localStorage.getItem(DISMISSED_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((id): id is string => typeof id === "string") : [];
  } catch {
    return [];
  }
}

function rememberDismissed(sessionId: string): void {
  try {
    const next = [sessionId, ...dismissedSessions().filter((id) => id !== sessionId)].slice(0, 20);
    window.localStorage.setItem(DISMISSED_KEY, JSON.stringify(next));
  } catch {
    // Private mode: the offer may come back next time, which is fine.
  }
}

/**
 * Offered once right after a QR sign-in: save a passkey so the next sign-in
 * in this browser needs no phone.
 */
export function PasskeyOfferSheet({
  sessionId,
  locale,
  onClose,
}: {
  sessionId: string;
  locale: WebLocale;
  onClose: () => void;
}) {
  const t = (key: Parameters<typeof translate>[1]) => translate(locale, key);
  const [visible, setVisible] = useState(false);
  const [isCreating, setIsCreating] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [done, setDone] = useState(false);

  useEffect(() => {
    let cancelled = false;
    if (!passkeysSupported() || dismissedSessions().includes(sessionId)) {
      onClose();
      return;
    }
    webApi
      .passkeyStatus()
      .then((status) => {
        if (cancelled) return;
        if (status.available && status.passkeys.length === 0) setVisible(true);
        else onClose();
      })
      .catch(() => {
        if (!cancelled) onClose();
      });
    return () => {
      cancelled = true;
    };
  }, [onClose, sessionId]);

  if (!visible) return null;

  const close = () => {
    rememberDismissed(sessionId);
    onClose();
  };

  const create = async () => {
    setIsCreating(true);
    setMessage(null);
    try {
      await createPasskey();
      rememberDismissed(sessionId);
      setDone(true);
    } catch (error) {
      if (passkeyCancelled(error)) return;
      if (passkeyAlreadySaved(error)) {
        rememberDismissed(sessionId);
        setMessage(t("settings.passkey.exists"));
        return;
      }
      setMessage(t("settings.passkey.error"));
    } finally {
      setIsCreating(false);
    }
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="passkey-offer-title"
      data-testid="passkey-offer"
      onClick={() => {
        if (!isCreating) close();
      }}
    >
      <div className="modal-sheet settings-confirm-sheet" onClick={(event) => event.stopPropagation()}>
        <div className="settings-confirm-header">
          <div className="settings-confirm-icon passkey-offer-icon" aria-hidden="true">
            <Icon name={done ? "checkmark-circle-02" : "key-01"} size={20} color="var(--brand-primary)" />
          </div>
          <div>
            <h2 id="passkey-offer-title" className="settings-confirm-title">
              {t("passkey.offer.title")}
            </h2>
            <p className="settings-confirm-body">
              {done ? t("passkey.offer.done") : t("passkey.offer.body")}
            </p>
            {message && (
              <p role="alert" className="passkey-offer-message">
                {message}
              </p>
            )}
          </div>
        </div>

        <div className="settings-confirm-actions">
          {done ? (
            <button type="button" className="settings-primary-btn" onClick={onClose}>
              <span>{t("action.close")}</span>
            </button>
          ) : (
            <>
              <button type="button" className="icon-btn" disabled={isCreating} onClick={close}>
                <span>{t("passkey.offer.later")}</span>
              </button>
              <button
                type="button"
                className="settings-primary-btn"
                disabled={isCreating}
                onClick={() => void create()}
                data-testid="passkey-offer-create"
              >
                {isCreating ? (
                  <Icon name="refresh-04" size={14} className="spin" />
                ) : (
                  <Icon name="key-01" size={14} />
                )}
                <span>{t("passkey.offer.create")}</span>
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}
