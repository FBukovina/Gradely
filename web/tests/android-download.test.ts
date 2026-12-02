import { describe, expect, it } from "vitest";
import {
  ANDROID_MANIFEST_URL,
  ANDROID_RELEASES_URL,
  createAndroidApkResolver,
} from "../src/server/androidDownload.ts";

const apk = "https://github.com/FBukovina/Gradey-android/releases/download/v0.7/gradey-0.7.apk";

function stubFetch(body: unknown, status = 200) {
  const calls: string[] = [];
  const fetchImpl = (async (url: string) => {
    calls.push(url);
    return new Response(JSON.stringify(body), { status });
  }) as unknown as typeof fetch;
  return { fetchImpl, calls };
}

describe("Android APK link", () => {
  it("redirects to the APK named in the latest release manifest and caches it", async () => {
    const { fetchImpl, calls } = stubFetch({ apkUrl: apk, versionName: "0.7" });
    let now = 0;
    const resolve = createAndroidApkResolver({ fetchImpl, now: () => now });
    expect(await resolve()).toBe(apk);
    now = 5 * 60_000;
    expect(await resolve()).toBe(apk);
    expect(calls).toEqual([ANDROID_MANIFEST_URL]);
    now = 11 * 60_000;
    await resolve();
    expect(calls).toHaveLength(2);
  });

  it("falls back to the releases page for a foreign URL or a failed fetch", async () => {
    const foreign = stubFetch({ apkUrl: "https://evil.example/gradey.apk" });
    expect(await createAndroidApkResolver({ fetchImpl: foreign.fetchImpl })()).toBe(ANDROID_RELEASES_URL);
    const failed = stubFetch({}, 404);
    expect(await createAndroidApkResolver({ fetchImpl: failed.fetchImpl })()).toBe(ANDROID_RELEASES_URL);
  });
});
