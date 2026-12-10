Gradey 2.11 lets you sign in to your school on a new iPhone, iPad or Mac with a passkey instead of your school password. The password itself never leaves the device you typed it on.

## What's new

- **Sign in on a new device with a passkey:** in Settings → Linked devices, create a passkey for your school with Face ID or Touch ID. On a new iPhone, iPad or Mac signed in to the same Gradey ID, choose Use Passkey at the School step and you're in without typing your school password. Your password stays only on the device where you entered it; Gradey keeps nothing but a separate school sign-in for the new device and deletes it as soon as the new device takes it over.

## Co je nového (App Store, česky)

- **Přihlášení na novém zařízení přístupovým klíčem:** v Nastavení → Propojená zařízení si přes Face ID nebo Touch ID vytvoříš přístupový klíč ke škole. Na novém iPhonu, iPadu nebo Macu se stejným Gradey ID pak v kroku Škola zvolíš Použít přístupový klíč a heslo do školy psát nemusíš. Heslo zůstává jen v zařízení, do kterého ho zadáš. Gradey si uloží jen samostatné přihlášení do školy pro nové zařízení a smaže ho, jakmile si ho nové zařízení převezme.

## What's new on Mac (App Store)

Same as iOS, with Touch ID.

## Before release

- 2.11 (1) / Mac (55) (10 December) are TestFlight builds for the user only. The server keeps school passkeys to the Gradey IDs in `SCHOOL_PASSKEY_USER_IDS` (only the user's), so everyone else sees no passkey section and no passkey button; widen it (or set `*`) before 2.11 goes to the App Store.
- 2.10.1 (3) / (54) is in review. If 2.10.1 isn't released before 2.11 ships, copy its What's new lines here.
- Code: `0e97ad9` (passkeys), `19fd8f9` (rollout list), `f1889e0` (re-arm when Settings opens). Backend and web went live on 10 December: migration `20261210180000`, functions `school-passkeys`, `keep-school-passkeys-alive`, `web-bff-gateway`, the hourly keep-alive cron and the apple-app-site-association file on gradey.openside.tech.
- The bundled icon is still the Santa hat. Any build that goes out after 24 December needs `python3 Scripts/make-app-icons.py --primary standard` first.

## Builds

- iPhone, iPad, and Apple Watch: **2.11 (1)**
- Mac and Mac widgets: **2.11 (55)**
