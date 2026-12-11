Gradey 2.11 brings one passkey that signs you in everywhere: Gradey for Web in any browser, and Gradey on a new iPhone or iPad, without your school password. The password itself never leaves the device you typed it on.

## What's new

- **One passkey for the web and your devices:** in Settings → Linked devices, create a Gradey passkey with Face ID or Touch ID. It signs you in to Gradey for Web in any browser, and on a new iPhone or iPad you just tap Sign In with Passkey on the welcome screen: Gradey ID and your school in one go. Your school password stays only on the device where you entered it; Gradey keeps nothing but a separate school sign-in for the next new browser or device and deletes it once it's used.
- **Know when your passkey is used:** your iPhone and iPad tell you whenever your passkey signs in a new browser or device, or a new passkey is added, so you'd notice if it wasn't you.
- **A Recap worth watching:** every slide moves now, with your top 5 subjects, a wall of every mark, your average week by week and your time at school. Each month has its own music, and you can save the whole recap as a video.

## Co je nového (App Store, česky)

- **Jeden přístupový klíč pro web i zařízení:** v Nastavení → Propojená zařízení si přes Face ID nebo Touch ID vytvoříš přístupový klíč Gradey. Přihlásí tě do Gradey pro web v jakémkoli prohlížeči a na novém iPhonu nebo iPadu stačí na úvodní obrazovce klepnout na Přihlásit se přístupovým klíčem: Gradey ID i škola najednou. Heslo do školy zůstává jen v zařízení, kam ho zadáš. Gradey si drží jen samostatné přihlášení do školy pro další nový prohlížeč nebo zařízení a po použití ho smaže.
- **Víš, kdy se tvůj klíč použil:** iPhone a iPad ti dají vědět, když tvůj přístupový klíč přihlásí nový prohlížeč nebo zařízení, nebo když přibude nový klíč. Pokud to nejsi ty, hned to poznáš.
- **Recap, na který se dá koukat:** každý slajd se teď hýbe a ukáže tvých top 5 předmětů, zeď všech známek, průměr týden po týdnu a čas strávený ve škole. Každý měsíc má vlastní hudbu a celý Recap si můžeš uložit jako video.

## What's new on Mac (App Store)

Same as iOS, with Touch ID.

## Before release

- 2.11 (1) / Mac (55), 2.11 (2) (10 December), 2.11 (3), 2.11 (4) and 2.11 (5) (11 December, new Recap `c874894`; (4) never reached internal testers) and Mac (56) (11 December, Mac performance and stability fixes from PR #8, `d51f893`) are TestFlight builds for the user only. The server keeps school passkeys to the Gradey IDs in `SCHOOL_PASSKEY_USER_IDS` (only the user's), so everyone else sees no passkey section and no passkey button (the welcome-screen passkey button also shows only in TestFlight and debug builds: drop that gate in `PasskeySignInAvailability` before release); widen it (or set `*`) before 2.11 goes to the App Store.
- 2.10.1 (3) / (54) is in review. If 2.10.1 isn't released before 2.11 ships, copy its What's new lines here.
- Code: `0e97ad9` (passkeys), `19fd8f9` (rollout list), `f1889e0` (re-arm when Settings opens), then one passkey for web and app in 2.11 (2): migration `20261210220000`, new function `passkey-sign-in`, silent re-arm push from `send-apns`; security alerts, per-client sign-in limit and 30-day waiting sign-ins in 2.11 (3) (`bb78a13`, migration `20261210233000`, live 11 December). Passkey alerts also go only to the rollout list (`requestPasskeyAlert`): drop that gate together with the rollout gate. Backend and web went live on 10 December: migration `20261210180000`, functions `school-passkeys`, `keep-school-passkeys-alive`, `web-bff-gateway`, the hourly keep-alive cron and the apple-app-site-association file on gradey.openside.tech.
- Recap music was made with ElevenLabs Music; confirm the licence of that plan covers shipping it in the app before 2.11 goes to the App Store.
- The bundled icon is still the Santa hat. Any build that goes out after 24 December needs `python3 Scripts/make-app-icons.py --primary standard` first.

## Builds

- iPhone, iPad, and Apple Watch: **2.11 (5)**
- Mac and Mac widgets: **2.11 (56)**
