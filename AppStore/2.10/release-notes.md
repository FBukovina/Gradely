Gradey 2.10 brings Gradey for Web. Gradey Club is in the build but hidden until after New Year (`GradeyClub.isLaunched`).

## What's new

- **Gradey for Web:** open gradey.openside.tech in your computer's browser and sign in by scanning a QR code with your iPhone. Your school password never leaves your phone.
- **Linked devices:** a new page in Settings lists every browser you've signed in to, with when it was first and last used. Sign out one browser or all of them at once.
## Co je nového (App Store, česky)

- **Gradey pro web:** otevři gradey.openside.tech v prohlížeči na počítači a přihlas se naskenováním QR kódu iPhonem. Heslo do školy z telefonu nikam neodchází.
- **Propojená zařízení:** nová stránka v Nastavení ukazuje všechny prohlížeče s přihlášeným Gradey i to, kdy byly poprvé a naposledy použité. Můžeš odhlásit jeden prohlížeč nebo všechny najednou.
## What's new on Mac (App Store)

- **Linked devices:** a new page in Settings lists the browsers signed in to Gradey for Web at gradey.openside.tech and lets you sign them out. You link a new browser from Gradey on iPhone.
- **Christmas in Gradey:** from 29 November to Christmas Eve, Gradey turns red, snow falls on Today, and a countdown shows how many days are left until Christmas Eve.
- **Absence until the end of the semester:** turn on "Show how much you can miss this semester" in Settings → Language and preferences. Each subject under Absence then shows how many more lessons you can miss and still end the semester under your school's limit, counted from the lessons left in your timetable.
- **Recap has its own look:** a new Recap logo, the newest Recap as a colour tile on Marks, and a Recap page with the newest one up top and the rest in a grid by school year, each in its own colour.
- **Tidier Settings:** shorter rows and fewer explanations. School, canteen and dance accounts are compact rows with their actions in a "…" menu, and a problem with an account shows right where the account is.
- **Hidden absences:** the list of hidden lessons is easier to read, with short dates and Edit and Restore next to each day.
- **Gradey AI is taking a break:** it's moving to a new provider and will be back in a later update.

## Co je nového na Macu (App Store, česky)

- **Propojená zařízení:** nová stránka v Nastavení ukazuje prohlížeče přihlášené do Gradey pro web na gradey.openside.tech a umožňuje je odhlásit. Nový prohlížeč propojíš z Gradey na iPhonu.
- **Vánoce v Gradey:** od 29. listopadu do Štědrého dne se Gradey zbarví do červena, na obrazovce Dnes padá sníh a odpočet ukazuje, kolik dní zbývá do Štědrého dne.
- **Absence do pololetí:** v Nastavení → Jazyk a předvolby zapni „Zobrazit, kolik můžeš zameškat do pololetí“. U každého předmětu v Absenci pak uvidíš, kolik hodin můžeš ještě zameškat, abys na konci pololetí zůstal pod limitem školy, podle hodin, které ti zbývají v rozvrhu.
- **Recap má vlastní vzhled:** nové logo Recapu, nejnovější Recap jako barevná dlaždice ve Známkách a stránka Recapu s nejnovějším nahoře a ostatními v mřížce podle školních let, každý ve své barvě.
- **Přehlednější Nastavení:** nižší řádky a méně vysvětlování. Účty školy, jídelny a tanečních jsou kompaktní řádky s akcemi v menu „…“ a problém s účtem uvidíš přímo u něj.
- **Skryté absence:** seznam skrytých hodin je přehlednější, s krátkými daty a s Upravit a Obnovit u každého dne.
- **Gradey AI má pauzu:** přesouvá se k novému poskytovateli a vrátí se v některé z dalších aktualizací.

## Before release

- The Club backend went live on 1 December: migration `20261201090000_gradey_club_referrals`, the `club-referrals` Edge Function, the data export with Club data (schema version 3) and the invite page at gradey-9628e.web.app.
- Privacy policy revision 4 (Gradey Club, effective 2 December 2026) is live on help.bukovinafilip.com. While Club is hidden the app still asks only for revision 3, so nobody is prompted about Club; launching Club brings the revision 4 prompt back.
- Gradey Club is hidden for everyone (no Settings row, setup step, invite links, perks or Club requests) except with debug mode on for the Gradey IDs in `CLUB_DEBUG_ACCOUNT_IDS`. The backend and the invite page at gradey-9628e.web.app stay up.
- Gradey for Web went live at gradey.openside.tech on 2 December (Vercel project `gradey-for-web`, replacing the Gradey 2.0 landing page). The Linked devices screen names that address.
- iOS 2.9 (1) was uploaded on 25 November but never released, so the iPhone notes include Gradey for Web and Linked devices. Christmas shipped in iOS 2.8.3 (live since its release, with a teaser instead of notes), so it isn't repeated.
- The live Mac version is 2.8: Mac 2.8.1 (44) and 2.8.2 (45) were uploaded but never released and 2.9 (47) never uploaded, so the Mac notes carry everything since 2.8. The Mac App Store listing is English only (no Czech localization).
- App Store Connect, 2 December: iOS and macOS versions 2.10 created, What's New entered (iOS in English and Czech, macOS in English) and builds 2.10 (1) / 2.10 (48) attached. Both builds still show "Missing Compliance" (export compliance question), and review submission is still to do.

## Builds

- iPhone, iPad, and Apple Watch: **2.10 (3)**. Build 1 was uploaded on 2 December, build 2 (Club debug) on 3 December; build 3 hides Club until it launches.
- Mac and Mac widgets: **2.10 (50)**. Build 48 was uploaded on 2 December, 49 (Club debug) on 3 December; 50 hides Club until it launches.
