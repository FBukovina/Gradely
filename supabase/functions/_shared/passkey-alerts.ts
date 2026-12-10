// Security alerts about the person's passkey: whenever it signs in a browser
// or device that wasn't signed in before, or a new passkey is added, the
// person's iPhones and iPads show a notification, so a passkey used by
// someone else doesn't go unnoticed. The app holds the wording (APNs loc-keys
// in Localizable.xcstrings), so the alert reads in the app's language. The
// keys are the English text itself: an app build without them shows English
// instead of a raw key.

export type PasskeyAlert =
  | { event: "web_sign_in"; device: string }
  | { event: "device_sign_in" }
  | { event: "passkey_added" };

export const PASSKEY_ALERT_EVENTS = ["web_sign_in", "device_sign_in", "passkey_added"] as const;

/** The app's Localizable.xcstrings keys for each alert. */
export const PASSKEY_ALERT_KEYS: Record<PasskeyAlert["event"], { title: string; body: string }> = {
  web_sign_in: {
    title: "New sign-in to Gradey for Web",
    body:
      "Your passkey signed in to Gradey for Web in %@. Not you? Remove the passkey in Gradey Settings and sign that browser out.",
  },
  device_sign_in: {
    title: "Gradey signed in on a new device",
    body: "Your passkey signed Gradey in on a new iPhone, iPad or Mac. Not you? Remove the passkey in Gradey Settings.",
  },
  passkey_added: {
    title: "Passkey added to Gradey",
    body: "A passkey was added to your Gradey ID. Not you? Remove it in Gradey Settings.",
  },
};

/**
 * A browser name safe to put in a notification. It comes from the browser's
 * user agent, so only letters, digits and a few separators survive: no dots,
 * colons or slashes that could spell out a link.
 */
export function alertDeviceLabel(value: unknown): string {
  const text = typeof value === "string" ? value : "";
  const cleaned = text
    .replace(/[^\p{L}\p{N} ()·+-]/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 40)
    .trim();
  return cleaned || "Web Browser";
}

/** The APNs payload for an alert, or null for anything that isn't one. */
export function passkeyAlertPayload(raw: unknown): Record<string, unknown> | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  const event = record.event;
  if (typeof event !== "string" || !(PASSKEY_ALERT_EVENTS as readonly string[]).includes(event)) return null;
  const keys = PASSKEY_ALERT_KEYS[event as PasskeyAlert["event"]];
  return {
    aps: {
      alert: {
        "title-loc-key": keys.title,
        "loc-key": keys.body,
        "loc-args": event === "web_sign_in" ? [alertDeviceLabel(record.device)] : [],
      },
      sound: "default",
    },
    gradey: { securityAlert: event },
  };
}
