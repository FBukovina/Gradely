Gradey 2.11 brings one passkey that signs you in everywhere: Gradey for Web in any browser, and Gradey on a new iPhone or iPad, without your school password. The password itself never leaves the device you typed it on.

## What's new

- **One passkey for the web and your devices:** in Settings → Passkey, create a Gradey passkey with Face ID or Touch ID and check whether your school is ready for a new device. Your school password stays on the device where you entered it.
- **Redesigned Settings:** scan a QR code, see which browsers and apps have access, or disconnect them under Web & Apps. Manage school accounts and meals under School & Services.
- **Enhanced security** — Enter a six-digit code from Gradey when you link a browser. Check the destination before allowing an app to access your school data.
- **Know when your passkey is used:** your iPhone and iPad tell you whenever your passkey signs in a new browser or device, or a new passkey is added, so you'd notice if it wasn't you.
- **A Recap worth watching:** every slide moves now, with your top 5 subjects, a wall of every mark, your average week by week and your time at school. Each month has its own music, and you can save the whole recap as a video.

## Co je nového (App Store, česky)

- **Jeden přístupový klíč pro web i zařízení:** v Nastavení → Přístupový klíč si přes Face ID nebo Touch ID vytvoříš klíč Gradey a uvidíš, jestli je škola připravená na přihlášení z nového zařízení. Heslo do školy zůstává jen v zařízení, kam ho zadáš.
- **Přehlednější Nastavení:** v části Web a aplikace naskenuješ QR kód, uvidíš, které prohlížeče a aplikace mají přístup, a můžeš je odpojit. Školní účty a jídelnu najdeš v části Škola a služby.
- **Lepší zabezpečení** — Propojení prohlížeče potvrdíš šestimístným kódem z Gradey. Před připojením aplikace uvidíš, kam tvoje data půjdou.
- **Víš, kdy se tvůj klíč použil:** iPhone a iPad ti dají vědět, když tvůj přístupový klíč přihlásí nový prohlížeč nebo zařízení, nebo když přibude nový klíč. Pokud to nejsi ty, hned to poznáš.
- **Recap, na který se dá koukat:** každý slajd se teď hýbe a ukáže tvých top 5 předmětů, zeď všech známek, průměr týden po týdnu a čas strávený ve škole. Každý měsíc má vlastní hudbu a celý Recap si můžeš uložit jako video.

## What's new on Mac (App Store)

Same as iOS, with Touch ID. Scan QR codes on iPhone or iPad; manage connections on Mac.

## Internal TestFlight 2.11 (7)

- In Settings, open Gradey Club. Choose a print for your card, flip it for the invite QR, and check the next level and pending rewards. Check the first upcoming monthly icon before January. A new friend needs the beta too.
- In Web & Apps, expand ChatGPT & Claude. Copy the MCP address and approve a connection from a verified assistant. Check that removing it ends its access.
- When archiving this internal build, add `GRADEY_INTERNAL_BETA` to the Swift compilation conditions. Export for TestFlight Internal Only. A standard Release build keeps these entry points off. The beta shows privacy revision 4 before the new highlights, including when updating from build (6).

## Before release

- Build 2.11 (7) targets internal iOS TestFlight. The first signed-in launch after updating shows the 2.11 highlights once per installation. New installs go straight through onboarding.
- iOS builds (4), (5) and (6) reached internal testing. Mac (56) is a separate build and still needs export compliance. Version 2.10.1 is ready for distribution on both platforms.
- School passkeys remain limited to the Gradey IDs in `SCHOOL_PASSKEY_USER_IDS`. Revisit that rollout and the TestFlight and debug gate in `PasskeySignInAvailability` before public release. Only an app-created passkey can establish a native Gradey ID session. Revoking a browser removes the keys created in that browser.
- Code: `0e97ad9` (passkeys), `19fd8f9` (rollout list), `f1889e0` (re-arm when Settings opens), then one passkey for web and app in 2.11 (2): migration `20261210220000`, new function `passkey-sign-in`, silent re-arm push from `send-apns`; security alerts, per-client sign-in limit and 30-day waiting sign-ins in 2.11 (3) (`bb78a13`, migration `20261210233000`, live 11 December). Passkey alerts also go only to the rollout list (`requestPasskeyAlert`): drop that gate together with the rollout gate. Backend and web went live on 10 December: migration `20261210180000`, functions `school-passkeys`, `keep-school-passkeys-alive`, `web-bff-gateway`, the hourly keep-alive cron and the apple-app-site-association file on gradey.openside.tech.
- Recap music was made with ElevenLabs Music; confirm the licence of that plan covers shipping it in the app before 2.11 goes to the App Store.
- The bundled icon is still the Santa hat. Any build that goes out after 24 December needs `python3 Scripts/make-app-icons.py --primary standard` first.

## Builds

- iPhone, iPad, and Apple Watch: **2.11 (7)**
- Mac and Mac widgets: **2.11 (56)**
