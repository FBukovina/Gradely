# Gradey 2.11

## What's new on iPhone and iPad

• Web & Apps in Settings shows which browsers and apps can access your school account. You can disconnect any of them from there.

• When linking a browser, enter the six-digit code shown in Gradey. Before approving an app, check where your data will go.

• Find school accounts and meals together under School & Services.

• Watch your Recap, see how your average changed week by week and revisit your top five subjects. Save the whole story as a video.

## Novinky pro iPhone a iPad

• V Nastavení v části Web a aplikace uvidíš, které prohlížeče a aplikace mají přístup ke školnímu účtu. Každé propojení můžeš kdykoli zrušit.

• Při připojení prohlížeče zadáš šestimístný kód z Gradey. U aplikací předem uvidíš, kam tvoje data půjdou.

• Školní účty i jídelnu teď najdeš společně v části Škola a služby.

• V Recapu se podíváš, jak se ti týden po týdnu měnil průměr a kterých pět předmětů ti šlo nejlíp. Celý Recap si můžeš uložit jako video.

## iOS release candidate

Build 9 includes iPhone, iPad, the iOS widgets, Apple Watch and its complications. Use the Gradely scheme in Release with standard App Store distribution and automatic release after approval. Builds 7 and 8 were internal betas.

- Club is paused on every channel, including accounts with a cached debug entitlement. The app ignores invitation links and reports no Club push support. Membership data and preferences are retained. The public highlights use the regular 2.11 key and the policy prompt uses revision 3.
- The assistant guide has its own rollout flag. The internal build setting `GRADEY_INTERNAL_BETA` enables the guide and signed beta approval on iOS. The public build keeps the existing server rollout for assistants and school passkeys.
- The first signed-in launch after updating shows the 2.11 highlights once per installation. New installs go straight through onboarding.
- Confirm the ElevenLabs Music grant covers the bundled tracks and user video exports before distribution.
- The bundled icon is seasonal. For a build after 24 December, run `python3 Scripts/make-app-icons.py --primary standard` before archiving.

Mac 2.11 (56) is a separate build.

## Passkey rollout history

`0e97ad9` (passkeys), `19fd8f9` (rollout list), `f1889e0` (re-arm when Settings opens), then one passkey for web and app in 2.11 (2): migration `20261210220000`, new function `passkey-sign-in`, silent re-arm push from `send-apns`. security alerts, per-client sign-in limit and 30-day waiting sign-ins in 2.11 (3) (`bb78a13`, migration `20261210233000`, live 11 December). Passkey alerts also go only to the rollout list (`requestPasskeyAlert`): drop that gate together with the rollout gate. Backend and web went live on 10 December: migration `20261210180000`, functions `school-passkeys`, `keep-school-passkeys-alive`, `web-bff-gateway`, the hourly keep-alive cron and the apple-app-site-association file on gradey.openside.tech.
