// Redirects to the newest Gradey for Android APK.
//
// Each GitHub release of FBukovina/Gradey-android ships a versioned APK
// (gradey-0.7.apk) plus gradey-update.json, whose name never changes and whose
// `apkUrl` points at that release's APK. Reading the manifest from
// releases/latest keeps the web's download link current without a redeploy.

const REPO_URL = "https://github.com/FBukovina/Gradey-android";
export const ANDROID_MANIFEST_URL = `${REPO_URL}/releases/latest/download/gradey-update.json`;
export const ANDROID_RELEASES_URL = `${REPO_URL}/releases/latest`;
const APK_URL_PREFIX = `${REPO_URL}/releases/download/`;
const CACHE_MS = 10 * 60_000;

export interface AndroidDownloadOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
}

/** Returns a function resolving the current APK URL, or the releases page if the manifest can't be read. */
export function createAndroidApkResolver(options: AndroidDownloadOptions = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const now = options.now ?? Date.now;
  let cached: { url: string; until: number } | null = null;

  return async function resolveApkUrl(): Promise<string> {
    if (cached && cached.until > now()) return cached.url;
    try {
      const response = await fetchImpl(ANDROID_MANIFEST_URL, {
        redirect: "follow",
        signal: AbortSignal.timeout(5_000),
      });
      if (!response.ok) throw new Error(`manifest ${response.status}`);
      const manifest = (await response.json()) as { apkUrl?: unknown };
      const apkUrl = typeof manifest.apkUrl === "string" ? manifest.apkUrl : "";
      // Only ever redirect to an APK in this repository's releases.
      if (!apkUrl.startsWith(APK_URL_PREFIX) || !apkUrl.endsWith(".apk")) {
        throw new Error("manifest apkUrl is not a Gradey release APK");
      }
      cached = { url: apkUrl, until: now() + CACHE_MS };
      return apkUrl;
    } catch {
      // Don't cache the fallback, so the next request tries the manifest again.
      return ANDROID_RELEASES_URL;
    }
  };
}
