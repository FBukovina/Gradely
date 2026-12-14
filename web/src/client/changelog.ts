// Every Gradey update, newest first, shown at /changelog.
//
// App releases use the date the version went live on the App Store (Prague
// time; the earliest of iPhone and Mac). Text follows AppStore/<version>/
// release-notes.md where the version has one, shortened to what a student
// notices. Web-only updates have `kind: "web"` and no version.
//
// To add an update, put a new entry at the top of RELEASES.

export type ChangelogPlatform = "iphone" | "ipad" | "watch" | "mac" | "web";

export interface Localized {
  cs: string;
  en: string;
}

export interface ChangelogItem {
  title?: Localized;
  body: Localized;
  /** Set when the change only reached some platforms. */
  only?: ChangelogPlatform[];
}

export interface ChangelogRelease {
  kind: "app" | "web";
  /** App version, e.g. "2.10.1". Web updates have none. */
  version?: string;
  /** YYYY-MM-DD, Europe/Prague. */
  date: string;
  platforms: ChangelogPlatform[];
  summary: Localized;
  note?: Localized;
  assistantGuide?: boolean;
  items: ChangelogItem[];
}

const ALL: ChangelogPlatform[] = ["iphone", "ipad", "watch", "mac"];
const IOS: ChangelogPlatform[] = ["iphone", "ipad", "watch"];
const MAC_ONLY: ChangelogPlatform[] = ["mac"];

export const RELEASES: ChangelogRelease[] = [
  {
    kind: "web",
    date: "2026-12-14",
    platforms: ["web"],
    assistantGuide: true,
    summary: {
      cs: "Nový web Gradey a průvodce pro ChatGPT a Claude.",
      en: "A new home for Gradey and setup for ChatGPT and Claude.",
    },
    note: {
      cs: "Propojení asistenta vyžaduje interní betu 2.11 na iPhonu nebo účet s povoleným přístupem. Běžné přihlášení do webu se nemění.",
      en: "Connecting an assistant requires the internal 2.11 iPhone beta or an account with access. Regular web sign-in is unchanged.",
    },
    items: [
      {
        title: { cs: "Gradey na mobilu", en: "Gradey on mobile" },
        body: {
          cs: "Na úvodní stránce si můžeš prohlédnout aplikaci a stáhnout ji do telefonu. Na iPhonu můžeš při přihlášení otevřít Gradey přímo z webu.",
          en: "Preview the app and get it on your phone from the homepage. On iPhone, sign in by opening Gradey directly from the web.",
        },
      },
      {
        title: { cs: "Průvodce pro každého asistenta", en: "Setup for each assistant" },
        body: {
          cs: "V Nastavení → Web a aplikace zkopíruješ adresu MCP a otevřeš správné nastavení asistenta. Přístup potvrdíš v Gradey na iPhonu.",
          en: "In Settings → Web & Apps, copy the MCP address and open your assistant’s settings. Approve access in Gradey on iPhone.",
        },
      },
      {
        title: { cs: "Přehled přístupů", en: "Manage access" },
        body: {
          cs: "Při párování zkontroluj doménu asistenta. Přístup ke známkám, rozvrhu, absenci a úkolům můžeš ve Webu a aplikacích kdykoli zrušit.",
          en: "Check the assistant’s domain while pairing. Revoke access to marks, timetable, attendance and homework at any time under Web & Apps.",
        },
      },
    ],
  },
  {
    kind: "web",
    date: "2026-12-10",
    platforms: ["web"],
    summary: {
      cs: "Do Gradey pro web se přihlásíš i bez telefonu.",
      en: "Sign in to Gradey for Web without your phone.",
    },
    items: [
      {
        title: { cs: "Přihlášení přístupovým klíčem", en: "Sign in with a passkey" },
        body: {
          cs: "Po přihlášení QR kódem si v prohlížeči ulož přístupový klíč a příště se přihlas přes Touch ID, Face ID nebo Windows Hello. Klíč vytvoříš i v Nastavení → Web a aplikace.",
          en: "After signing in with the QR code, save a passkey in your browser and next time sign in with Touch ID, Face ID or Windows Hello. You can also create one in Settings → Web & Apps.",
        },
      },
      {
        title: { cs: "Odhlášení klíč nesmaže", en: "Signing out keeps your passkey" },
        body: {
          cs: "Když se odhlásíš, klíč v prohlížeči zůstane a příště se jím zase přihlásíš. Nový prohlížeč dál propojíš telefonem.",
          en: "When you sign out, the passkey stays in the browser for next time. You still link a new browser with your phone.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.10.1",
    date: "2026-12-10",
    platforms: ["mac", "iphone", "ipad", "watch"],
    summary: {
      cs: "Známky podle data a absence, která se sčítá správně.",
      en: "Marks by date, and absence that adds up correctly.",
    },
    note: {
      cs: "Na Macu je venku od 10. prosince. Na iPhonu, iPadu a Apple Watch vyjde, jakmile ji schválí App Store.",
      en: "Out on Mac since 10 December. On iPhone, iPad and Apple Watch it arrives as soon as the App Store approves it.",
    },
    items: [
      {
        title: { cs: "Známky podle data", en: "Marks by date" },
        body: {
          cs: "Nová volba Datum vedle Priority a Průměru ukáže všechny známky ze všech předmětů na jedné časové ose, po dnech od nejnovějších. Ze známky se dostaneš rovnou do jejího předmětu.",
          en: "A new Date option next to Priority and Average shows every mark from all your subjects on one timeline, grouped by day with the newest first. Each mark takes you straight to its subject.",
        },
      },
      {
        title: { cs: "Absence se sčítá správně", en: "Absence adds up correctly" },
        body: {
          cs: "Celková absence počítá jen nevyřešené, omluvené a neomluvené hodiny, stejně jako Bakaláři. Školní akce, pozdní příchody a dřívější odchody dál uvidíš, ale nepřičítají se. Na školách, které skrývají absenci po předmětech, Gradey započítá i opravy, které škola zapíše do rozvrhu dodatečně.",
          en: "Total absence counts only unresolved, excused and unexcused hours, like Bakaláři. School events, late arrivals and early departures are still listed but no longer added. At schools that hide absence by subject, Gradey now picks up corrections the school enters into the timetable later.",
        },
      },
      {
        title: { cs: "Recap ve vlastním okně", en: "Recap in its own window" },
        body: {
          cs: "Gradey Recap se otevírá ve vlastním okně ve tvaru příběhu z telefonu, místo listu, který zakryl celý Gradey.",
          en: "Gradey Recap opens in a window of its own, shaped like the story on a phone, instead of a sheet that covered all of Gradey.",
        },
        only: MAC_ONLY,
      },
      {
        title: { cs: "Vánoce celé v červené", en: "Christmas red all over" },
        body: {
          cs: "Ve vánočním období zčervená i výběr v bočním panelu a ovládací prvky Macu. Sníh na Dnes už Gradey nezpomaluje.",
          en: "In the Christmas season the sidebar selection and the Mac's own controls turn red too, and the snow on Today no longer slows Gradey down.",
        },
        only: MAC_ONLY,
      },
      {
        title: { cs: "Gradey v Santově čepici", en: "Gradey in a Santa hat" },
        body: {
          cs: "Do Vánoc nosí ikona Gradey Santovu čepici.",
          en: "Until Christmas, the Gradey icon wears a Santa hat.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.10",
    date: "2026-12-08",
    platforms: ALL,
    summary: {
      cs: "Gradey pro web: známky, rozvrh a absence v prohlížeči na počítači.",
      en: "Gradey for Web: marks, timetable and absence in your computer's browser.",
    },
    note: {
      cs: "Na Macu přináší 2.10 i všechno z verzí 2.8.1, 2.8.2 a 2.8.3.",
      en: "On Mac, 2.10 also brings everything from 2.8.1, 2.8.2 and 2.8.3.",
    },
    items: [
      {
        title: { cs: "Gradey pro web", en: "Gradey for Web" },
        body: {
          cs: "Otevři gradey.openside.tech v prohlížeči na počítači a přihlas se naskenováním QR kódu iPhonem. Uvidíš tam Dnes, známky, rozvrh, absenci i domácí úkoly. Heslo do školy z telefonu nikam neodchází.",
          en: "Open gradey.openside.tech in your computer's browser and sign in by scanning a QR code with your iPhone. You'll find Today, marks, timetable, absence and homework there. Your school password never leaves your phone.",
        },
      },
      {
        title: { cs: "Propojená zařízení", en: "Linked devices" },
        body: {
          cs: "Nová stránka v Nastavení ukazuje všechny prohlížeče s přihlášeným Gradey i to, kdy byly poprvé a naposledy použité. Odhlásit můžeš jeden prohlížeč nebo všechny najednou.",
          en: "A new page in Settings lists every browser you've signed in to, with when it was first and last used. Sign out one browser or all of them at once.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.8.3",
    date: "2026-11-27",
    platforms: IOS,
    summary: { cs: "Gradey se chystá na Vánoce.", en: "Gradey gets ready for Christmas." },
    items: [
      {
        title: { cs: "Vánoce v Gradey", en: "Christmas in Gradey" },
        body: {
          cs: "Od 29. listopadu do Štědrého dne se Gradey zbarví do červena, na Dnes padá sníh a odpočet ukazuje, kolik dní zbývá do Štědrého dne. Červená je i ikona, po Vánocích se vrátí zelená.",
          en: "From 29 November to Christmas Eve, Gradey turns red, snow falls on Today, and a countdown shows how many days are left until Christmas Eve. The icon turns red too and goes back to green after Christmas.",
        },
      },
      {
        title: { cs: "Gradey AI má pauzu", en: "Gradey AI is taking a break" },
        body: {
          cs: "Přesouvá se k novému poskytovateli a vrátí se v některé z dalších aktualizací.",
          en: "It's moving to a new provider and will be back in a later update.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.8.2",
    date: "2026-11-25",
    platforms: IOS,
    summary: {
      cs: "Kolik ještě můžeš zameškat do konce pololetí.",
      en: "How much more you can miss before the semester ends.",
    },
    items: [
      {
        title: { cs: "Absence do pololetí", en: "Absence until the end of the semester" },
        body: {
          cs: "V Nastavení → Jazyk a předvolby zapni „Zobrazit, kolik můžeš zameškat do pololetí“. U každého předmětu v Absenci pak uvidíš, kolik hodin můžeš ještě vynechat a zůstat pod limitem školy. Gradey počítá hodiny, které ti v rozvrhu zbývají do konce ledna nebo června, bez prázdnin a zrušených hodin.",
          en: "Turn on “Show how much you can miss this semester” in Settings → Language and preferences. Each subject under Absence then shows how many more lessons you can miss and still stay under your school's limit. Gradey counts the lessons left in your timetable until the end of January or June, without holidays and cancelled lessons.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.8.1",
    date: "2026-11-20",
    platforms: IOS,
    summary: {
      cs: "Recap má vlastní vzhled, Nastavení je přehlednější a velké písmo se vejde.",
      en: "Recap gets its own look, Settings get tidier and large text fits better.",
    },
    items: [
      {
        title: { cs: "Recap má vlastní vzhled", en: "Recap has its own look" },
        body: {
          cs: "Nové logo Recapu a nejnovější Recap jako barevná dlaždice na Dnes a ve Známkách. Na stránce Recapu je nejnovější nahoře a ostatní v mřížce podle školních let, každý ve své barvě.",
          en: "A new Recap logo, and the newest Recap shows as a colour tile on Today and Marks. The Recap page puts the newest one up top and the rest in a grid by school year, each in its own colour.",
        },
      },
      {
        title: { cs: "Přehlednější Nastavení", en: "Tidier Settings" },
        body: {
          cs: "Nižší řádky a méně vysvětlování. Účty školy, jídelny a tanečních jsou kompaktní řádky s akcemi v menu „…“ a problém s účtem uvidíš přímo u něj.",
          en: "Shorter rows and fewer explanations. School, canteen and dance accounts are compact rows with their actions in a “…” menu, and a problem with an account shows right where the account is.",
        },
      },
      {
        title: { cs: "Skryté absence", en: "Hidden absences" },
        body: {
          cs: "Seznam skrytých hodin je přehlednější, s krátkými daty a s Upravit a Obnovit u každého dne.",
          en: "The list of hidden lessons is easier to read, with short dates and Edit and Restore next to each day.",
        },
      },
      {
        title: { cs: "Velké písmo", en: "Large text" },
        body: {
          cs: "Ikony už nejsou oříznuté a stránka Recapu, úprava absence i Nastavení se vejdou i při největším písmu.",
          en: "Icons are no longer cut off, and the Recap page, the absence editor and Settings fit at the largest text sizes.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.8",
    date: "2026-11-16",
    platforms: ALL,
    summary: {
      cs: "Gradey Recap: tvoje školní měsíce, čtvrtletí, pololetí a rok jako stories.",
      en: "Gradey Recap: your school months, quarters, semesters and year as stories.",
    },
    items: [
      {
        title: { cs: "Gradey Recap", en: "Gradey Recap" },
        body: {
          cs: "Stories na celou obrazovku o tvých známkách, průměru, absenci a odpadlých hodinách, s top předmětem, tím nejtěžším, nejlepšími momenty a tvou školní osobností. Nový Recap vyjde po každém měsíci, na konci čtvrtletí a pololetí a za celý rok.",
          en: "Full-screen stories about your marks, average, absence and cancelled lessons, plus your top subject, your toughest one, your best moments and your school personality. A new Recap comes out after every month, at the end of each quarter and semester, and for the whole year.",
        },
      },
      {
        title: { cs: "Sdílej ho", en: "Share it" },
        body: {
          cs: "Z každé stránky je obrázek pro Instagram stories nebo kamkoli jinam. Nikdy na něm není tvoje jméno ani škola.",
          en: "Every slide turns into a picture for Instagram stories or wherever you like. It never shows your name or school.",
        },
      },
      {
        title: { cs: "Všechno zůstává v zařízení", en: "Everything stays on your device" },
        body: {
          cs: "Recap se počítá přímo v zařízení. Gradey si teď nechává známky z každého pololetí, takže další Recapy uvidí dál do minulosti.",
          en: "Recap is worked out on the device. Gradey now keeps each semester's marks there, so later Recaps can look back further.",
        },
      },
      {
        title: { cs: "Recap na Macu", en: "Recap on Mac" },
        body: {
          cs: "Otevřeš ho ze Známek nebo z menu Gradey Recap a mezi stránkami se posouváš šipkami.",
          en: "Open it from Marks or from the Gradey Recap menu, and use the arrow keys to move between slides.",
        },
        only: MAC_ONLY,
      },
      {
        title: { cs: "Oprava", en: "Fix" },
        body: {
          cs: "Odhad vysvědčení zase ukazuje, jak blízko je předmět na hraně.",
          en: "The report card estimate shows how close a borderline subject is again.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.7",
    date: "2026-11-06",
    platforms: ALL,
    summary: {
      cs: "Zprávy ze školy, domácí úkoly a odhad vysvědčení.",
      en: "School messages, homework and a report card estimate.",
    },
    note: {
      cs: "Na Macu je 2.7 první aktualizace od verze 2.1, takže přináší i novinky z verzí 2.2 až 2.6.",
      en: "On Mac, 2.7 is the first update since 2.1, so it also brings everything from 2.2 to 2.6.",
    },
    items: [
      {
        title: { cs: "Zprávy ze školy", en: "Messages from school" },
        body: {
          cs: "Obálka na Dnes otevře tvoje zprávy z Komens a školní nástěnku, i s přílohami. Ukáže, kolik jich je nepřečtených, a otevřená zpráva se označí jako přečtená i v Bakalářích.",
          en: "The envelope on Today opens your Komens messages and the school noticeboard, with attachments. It shows how many are unread, and opening a message marks it read in Bakaláři too.",
        },
      },
      {
        title: { cs: "Odhad vysvědčení", en: "Report card estimate" },
        body: {
          cs: "Nový řádek pod průměrem na Známkách ukáže, jakou známku máš z každého předmětu na vysvědčení na dosah a které předměty jsou na hraně. Najdeš tam i předchozí vysvědčení.",
          en: "A new row under your average on Marks shows the report card mark each subject is heading for and which subjects are borderline. Your earlier report cards are there too.",
        },
      },
      {
        title: { cs: "Domácí úkoly", en: "Homework" },
        body: {
          cs: "Úkoly z Bakalářů uvidíš v Plánovači pod dnem odevzdání, na Dnes i u hodiny, kde je učitel zadal. Když úkol odškrtneš, označí se jako hotový i v Bakalářích.",
          en: "Homework from Bakaláři shows in the Planner under its due date, on Today and in the lesson it was given in. Tick it off and it's marked done in Bakaláři as well.",
        },
      },
      {
        title: { cs: "Zameškané hodiny po dnech", en: "Missed lessons by day" },
        body: {
          cs: "Absence → Po dnech ukáže, které předměty jsi který den zameškal. Hodinu, na které jsi ve skutečnosti byl, můžeš odebrat.",
          en: "Absence → By day shows which subjects you missed each day, and you can remove a lesson you didn't actually miss.",
        },
      },
      {
        title: { cs: "Zásady ochrany soukromí", en: "Privacy policy" },
        body: {
          cs: "Aktualizované kvůli zprávám, vysvědčení, úkolům, rozvrhům kamarádů a tanečním.",
          en: "Updated for messages, report cards, homework, friends' timetables and dance classes.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.6.1",
    date: "2026-11-04",
    platforms: IOS,
    summary: {
      cs: "Gradey využije větší displej rozloženého iPhonu Duo a iPadu.",
      en: "Gradey makes use of bigger screens: the unfolded iPhone Duo and iPad.",
    },
    items: [
      {
        title: { cs: "iPhone Duo a iPad", en: "iPhone Duo and iPad" },
        body: {
          cs: "Na širokém displeji ukáže Rozvrh celý týden najednou a Známky drží seznam předmětů vedle předmětu, který čteš.",
          en: "On a wide screen, Timetable shows your whole week at once, and Marks keeps the subject list next to the subject you're reading.",
        },
      },
      {
        title: { cs: "Nastavení zůstane otevřené", en: "Settings stay open" },
        body: {
          cs: "Na stejné stránce, i když telefon složíš, rozložíš nebo otočíš.",
          en: "On the same page when you fold, unfold or rotate.",
        },
      },
      {
        title: { cs: "Opravy", en: "Fixes" },
        body: {
          cs: "iOS už nenabízí uložit heslo kamaráda do Hesel.",
          en: "iOS no longer offers to save a friend's Bakaláři password to Passwords.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.6",
    date: "2026-10-25",
    platforms: IOS,
    summary: {
      cs: "Rozvrhy kamarádů: týden kamaráda nebo partnera hned vedle tvého.",
      en: "Friend timetables: a friend's or partner's week next to yours.",
    },
    items: [
      {
        title: { cs: "Kamarádi v Rozvrhu", en: "Friends in Timetable" },
        body: {
          cs: "Klepni na nadpis Rozvrhu a přepni mezi svým rozvrhem a rozvrhem kamaráda. Jeho týden vypadá stejně jako tvůj, včetně suplování a změn učeben.",
          en: "Tap the Timetable title to switch between your timetable and a friend's. Their week looks just like yours, including substitutions and room changes.",
        },
      },
      {
        title: { cs: "Tři způsoby, jak kamaráda přidat", en: "Three ways to add a friend" },
        body: {
          cs: "Jeho přihlášení do Bakalářů (Gradey načte jen rozvrh, nikdy známky ani absenci), veřejný rozvrh jeho školy bez hesla, nebo PDF či fotka rozvrhu, kterou Gradey přečte přímo v zařízení. Rozvrh můžeš zadat i ručně.",
          en: "Their Bakaláři login (Gradey only loads the timetable, never marks or absence), their school's public timetable with no password, or a PDF or photo of a timetable that Gradey reads on the device. You can also type one in by hand.",
        },
      },
      {
        title: { cs: "Propojené služby", en: "Connected services" },
        body: {
          cs: "V Nastavení vidíš kamarády a odkud je který rozvrh, a můžeš je přejmenovat nebo odebrat.",
          en: "Settings list your friends and where each timetable comes from, and let you rename or remove them.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.5",
    date: "2026-10-21",
    platforms: IOS,
    summary: {
      cs: "Taneční kurzy TŠ Vavruška přímo v Gradey.",
      en: "TŠ Vavruška dance classes, right in Gradey.",
    },
    note: {
      cs: "Novinky pro Mac vyšly s verzí 2.7.",
      en: "The Mac improvements shipped with 2.7.",
    },
    items: [
      {
        title: { cs: "Taneční TŠ Vavruška", en: "TŠ Vavruška dance classes" },
        body: {
          cs: "Připoj svůj kurz v Nastavení a uvidíš nadcházející i minulé lekce, začátek prodeje vstupenek a nástěnku.",
          en: "Connect your youth course in Settings to see upcoming and past lessons, ticket sale times and notice board updates.",
        },
      },
      {
        title: { cs: "Taneční ve tvém dni", en: "Dance classes in your day" },
        body: {
          cs: "Dnes ukáže další lekci a lekce ve všední dny se objeví po škole v Rozvrhu.",
          en: "Today shows your next lesson, and weekday lessons appear after school in the Timetable.",
        },
      },
      {
        title: { cs: "Připomínka vstupenek", en: "Ticket reminders" },
        body: {
          cs: "Zapni si upozornění, až se otevře prodej vstupenek.",
          en: "Turn on a notification for when ticket sales open.",
        },
      },
      {
        title: { cs: "Gradey jako opravdová Mac aplikace", en: "A proper Mac app" },
        body: {
          cs: "Vlastní okno Nastavení (⌘,), příkazy v menu a klávesové zkratky, celý týden v Rozvrhu a předměty vedle známek.",
          en: "A dedicated Settings window (⌘,), menu commands and keyboard shortcuts, a full-week Timetable grid, and subjects side by side with their marks.",
        },
        only: MAC_ONLY,
      },
    ],
  },
  {
    kind: "app",
    version: "2.4",
    date: "2026-10-20",
    platforms: IOS,
    summary: {
      cs: "Klidnější design celé aplikace, nové písmo a nové Apple Watch.",
      en: "A calmer design across the app, a new typeface and a redesigned Apple Watch app.",
    },
    items: [
      {
        title: { cs: "Nový vzhled všude", en: "New look everywhere" },
        body: {
          cs: "Žádné karty ani zelené pruhy. Dnes, Známky, Absence, Rozvrh, Jídelna, Plánovač i Nastavení ukazují obsah rovnou na pozadí, s jednoduchými nadpisy a tenkými oddělovači.",
          en: "The boxed cards and bright green header slabs are gone. Today, Marks, Absence, Timetable, Meals, Planner and Settings show their content straight on the background, with simple section titles and thin dividers.",
        },
      },
      {
        title: { cs: "Space Grotesk všude", en: "Space Grotesk everywhere" },
        body: {
          cs: "Aplikace, widgety, Mac i Apple Watch píšou všechno písmem Space Grotesk.",
          en: "The app, widgets, Mac app and Apple Watch use Space Grotesk for all text and numbers.",
        },
      },
      {
        title: { cs: "Známky a Rozvrh", en: "Marks and Timetable" },
        body: {
          cs: "Celkový průměr nahoře v barvě známky, graf průměru, ve kterém si přečteš průměr k libovolnému dni, a přehlednější týden v Rozvrhu se zrušenými hodinami i poznámkou školy.",
          en: "Your overall average up top, coloured by grade, an average chart you can scrub to any date, and a cleaner Timetable week with cancelled lessons showing the school's note.",
        },
      },
      {
        title: { cs: "Apple Watch", en: "Apple Watch" },
        body: {
          cs: "Dvě stránky: aktuální hodina s celým názvem, učebnou, učitelem a průběhem, a zbytek dne jako seznam s odpočtem do další hodiny.",
          en: "Two pages: the current lesson with its full name, room, teacher and a progress bar, and the rest of today as a list with a countdown to the next lesson.",
        },
      },
      {
        title: { cs: "Chronically online", en: "Chronically online mode" },
        body: {
          cs: "Přepsaný do skutečného slangu, v angličtině i v mluvené češtině s anglicismy, které lidi fakt používají.",
          en: "Rewritten in real Gen Z slang, in English and in spoken Czech with the anglicisms people actually use.",
        },
      },
      {
        title: { cs: "Opravy", en: "Fixes" },
        body: {
          cs: "Dny v Absenci se řídí jazykem aplikace a na Apple Watch už tlačítko obnovení nezakrývá název hodiny.",
          en: "Absence day names follow the app language, and on Apple Watch the refresh button no longer covers the lesson name.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.3",
    date: "2026-10-07",
    platforms: IOS,
    summary: {
      cs: "Nová Gradey AI, skrývání absencí a upozornění na známky, která fakt chodí.",
      en: "A redesigned Gradey AI, hidden absences, and new-mark notifications that actually arrive.",
    },
    items: [
      {
        title: { cs: "Nová Gradey AI", en: "Redesigned Gradey AI" },
        body: {
          cs: "Gradey AI otevře rovnou nový chat s pozdravem a rychlými návrhy. Starší chaty a nastavení dat najdeš v Historii.",
          en: "Gradey AI opens straight to a new chat with a greeting and quick prompts. Past chats and data controls live in History.",
        },
      },
      {
        title: { cs: "Skrytí absencí", en: "Hide absences" },
        body: {
          cs: "Skryj jednotlivé hodiny nebo celé dny absence a statistiky se přepočítají. Změny zůstávají v zařízení, záznam školy se nikdy nemění.",
          en: "Hide individual absence lessons or whole days, and the statistics update to match. Changes stay on the device; the school's record is never edited.",
        },
      },
      {
        title: { cs: "Upozornění na nové známky", en: "New-mark notifications" },
        body: {
          cs: "Kontrola nových známek na serveru pokaždé selhala, takže upozornění nechodila. Teď chodí, a to i když máš Gradey otevřený.",
          en: "The server check for new marks was failing every time, so no notifications were sent. Now they arrive, even while Gradey is open.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.2",
    date: "2026-09-23",
    platforms: IOS,
    summary: {
      cs: "Přehlednější Dnes, chytřejší simulátor známek a Siri.",
      en: "A clearer Today, a smarter grade simulator, and Siri.",
    },
    items: [
      {
        title: { cs: "Vylepšené Dnes", en: "Improved Today" },
        body: {
          cs: "Aktuální a další hodiny, změny v rozvrhu, poslední známky a věci z Plánovače pohromadě.",
          en: "Current and upcoming lessons, timetable changes, recent marks and Planner items together.",
        },
      },
      {
        title: { cs: "Simulátor známek", en: "Grade simulator" },
        body: {
          cs: "Zkus si víc známek najednou nebo zjisti, co potřebuješ na cílový průměr.",
          en: "Try several hypothetical marks at once, or find out what you need to reach a target average.",
        },
      },
      {
        title: { cs: "Siri a Zkratky", en: "Siri and Shortcuts" },
        body: {
          cs: "Zeptej se na hodiny, známky a Plánovač nebo přidej položku do Plánovače. Jestli se má školní obsah ukazovat ve Spotlightu, si vybereš v Nastavení.",
          en: "Ask about lessons, marks and the Planner, or add a Planner item. You choose in Settings whether school content appears in Spotlight.",
        },
      },
      {
        title: { cs: "Večerní připomínka", en: "Evening reminder" },
        body: {
          cs: "Večer ti Gradey shrne, co máš na zítřek v Plánovači.",
          en: "An evening summary of tomorrow's Planner items.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.1",
    date: "2026-09-10",
    platforms: ALL,
    summary: {
      cs: "Osobní Plánovač a víc kontroly nad školním týdnem.",
      en: "A personal Planner and more control over your school week.",
    },
    items: [
      {
        title: { cs: "Plánovač", en: "Planner" },
        body: {
          cs: "Úkoly, testy, prezentace, poznámky a další věci na jednom místě. Plán vytvoříš ze dne nebo hodiny v rozvrhu a termín může být „do příští hodiny“, i se zrušenými hodinami a prázdninami.",
          en: "Homework, tests, presentations, notes and tasks in one place. Create a plan from a day or lesson in the timetable, with deadlines like “by the next lesson” that account for cancelled lessons and holidays.",
        },
      },
      {
        title: { cs: "Export do Kalendáře", en: "Apple Calendar export" },
        body: {
          cs: "Položky s datem přidáš do kalendáře Gradey a úpravy se do něj propíšou.",
          en: "Add dated Planner items to a Gradey calendar, and your edits carry over.",
        },
      },
      {
        title: { cs: "Stálý rozvrh", en: "Permanent timetable" },
        body: {
          cs: "Přepínej mezi týdenním a stálým rozvrhem z Bakalářů.",
          en: "Switch between the weekly and the permanent Bakaláři timetable.",
        },
      },
      {
        title: { cs: "Heslo do školy zůstává u tebe", en: "Your school password stays with you" },
        body: {
          cs: "Gradey propojuje účet Bakalářů bez nahrávání hesla na server.",
          en: "Gradey links your Bakaláři account without uploading your password to the server.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "2.0",
    date: "2026-08-28",
    platforms: ["iphone", "watch", "mac"],
    summary: {
      cs: "Nová generace Gradey na iPhonu, Apple Watch a Macu.",
      en: "A new generation of Gradey on iPhone, Apple Watch and Mac.",
    },
    note: {
      cs: "Na iPhonu vyšla 1. září jako 2.0.1.",
      en: "On iPhone it came out on 1 September as 2.0.1.",
    },
    items: [
      {
        title: { cs: "Dnes", en: "Meet Today" },
        body: {
          cs: "Nový domov Gradey: aktuální a další hodina, nové známky, absence a oběd na jednom místě.",
          en: "The new home of Gradey: current and next lesson, new marks, absence and lunch in one place.",
        },
      },
      {
        title: { cs: "Gradey ID", en: "Gradey ID" },
        body: {
          cs: "Jeden účet přes Přihlášení s Apple, se kterým se přihlásíš do Gradey i na dalších zařízeních.",
          en: "One account, with Sign in with Apple, that signs you in to Gradey on your other devices.",
        },
      },
      {
        title: { cs: "Gradey AI", en: "Gradey AI" },
        body: {
          cs: "Pomocník, který zná tvoje známky a rozvrh. Na iPhonu, Macu i Apple Watch.",
          en: "A helper that knows your marks and timetable. On iPhone, Mac and Apple Watch.",
        },
      },
      {
        body: {
          cs: "K tomu nové ikony, upozornění na nové známky, víc školních účtů, jídelna Strava.cz, přepracované Nastavení a čeština nebo angličtina nezávisle na jazyku telefonu.",
          en: "Plus new icons, new-mark notifications, more than one school account, Strava.cz meals, redesigned Settings, and Czech or English regardless of your phone's language.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.8",
    date: "2026-06-16",
    platforms: ["iphone", "watch", "mac"],
    summary: { cs: "Gradey na Macu a plánovač absence.", en: "Gradey on Mac, and an absence planner." },
    items: [
      {
        title: { cs: "Aplikace pro Mac", en: "Mac app" },
        body: {
          cs: "Známky, rozvrh a absence přímo na Macu.",
          en: "Your marks, timetable and absence right on your Mac.",
        },
      },
      {
        title: { cs: "Plánovač absence", en: "Absence planner" },
        body: {
          cs: "Vyber budoucí dny a hodiny, které vynecháš, a uvidíš, jak se změní celková absence i procenta u předmětů, včetně varování před limitem.",
          en: "Pick future days and lessons you expect to miss and see your projected total absence and subject percentages, including limit warnings.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.7",
    date: "2026-06-12",
    platforms: ["iphone", "watch"],
    summary: { cs: "Gradey na Apple Watch.", en: "Gradey on Apple Watch." },
    items: [
      {
        title: { cs: "Apple Watch", en: "Apple Watch" },
        body: { cs: "Rozvrh teď uvidíš i na hodinkách.", en: "See your timetable on your watch too." },
      },
      {
        title: { cs: "Tvůrci", en: "Credits" },
        body: { cs: "Nová sekce s lidmi, kteří stojí za Gradey.", en: "A new section with the people behind Gradey." },
      },
    ],
  },
  {
    kind: "app",
    version: "1.6",
    date: "2026-06-12",
    platforms: ["iphone"],
    summary: { cs: "Gradely je teď Gradey.", en: "Gradely is now Gradey." },
    items: [
      {
        title: { cs: "Jídelníček Strava.cz", en: "Strava.cz menu" },
        body: {
          cs: "Každý den má vlastní sekci s výrazným datem a hlavní jídla si objednáš nebo zrušíš zaškrtnutím.",
          en: "Each day gets its own section with a clear date, and you order or cancel main meals with a checkbox.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.5.1",
    date: "2026-06-08",
    platforms: ["iphone"],
    summary: { cs: "Opravy chyb.", en: "Bug fixes." },
    items: [
      {
        body: {
          cs: "U přihlášeného účtu se místo zástupného „název školy“ zase ukazuje skutečný název školy.",
          en: "Signed-in accounts show the real school name again instead of the placeholder “název školy”.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.5",
    date: "2026-06-08",
    platforms: ["iphone"],
    summary: { cs: "Widget na zamčenou obrazovku.", en: "A Lock Screen widget." },
    items: [
      {
        title: { cs: "Další hodina na zamčené obrazovce", en: "Next lesson on the Lock Screen" },
        body: {
          cs: "Čas, předmět a učebna aktuální nebo další hodiny. Klepnutím otevřeš rovnou rozvrh. Změněné a zrušené hodiny mají krátký štítek.",
          en: "The time, subject and room of your current or next lesson. Tap it to open the timetable. Changed and cancelled lessons get a short label.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.4",
    date: "2026-06-08",
    platforms: ["iphone"],
    summary: { cs: "Absence.", en: "Absence." },
    items: [
      {
        title: { cs: "Nová záložka Absence", en: "New Absence tab" },
        body: {
          cs: "Součty po dnech, měsících a předmětech.",
          en: "Totals by day, month and subject.",
        },
      },
      {
        title: { cs: "Absence po předmětech", en: "Absence by subject" },
        body: {
          cs: "Když ji Bakaláři neposílají, Gradey ji dopočítá z rozvrhu. U absence na část dne si vybereš, které hodiny jsi vynechal.",
          en: "When Bakaláři doesn't provide it, Gradey works it out from the timetable. For part-day absences, you pick the lessons you missed.",
        },
      },
      {
        title: { cs: "Podpora vývoje", en: "Support tips" },
        body: {
          cs: "Gradey můžeš nově podpořit dobrovolným příspěvkem.",
          en: "You can now support Gradey with an optional tip.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.3",
    date: "2026-06-06",
    platforms: ["iphone"],
    summary: { cs: "Školy se skrytými vahami známek.", en: "Schools that hide mark weights." },
    items: [
      {
        body: {
          cs: "Kalkulačka použije přesnou předpověď z Bakalářů, a když není k dispozici, pečlivý odhad. Odhadnuté váhy jsou označené, takže víš, kdy Gradey hádá.",
          en: "The calculator uses Bakaláři's exact prediction, and a careful estimate when that isn't available. Estimated weights are marked, so you know when Gradey is guessing.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.2",
    date: "2026-06-06",
    platforms: ["iphone"],
    summary: { cs: "Snazší přihlášení.", en: "Easier sign-in." },
    items: [
      {
        title: { cs: "Hledání školy", en: "School search" },
        body: {
          cs: "Při přihlášení si školu najdeš podle názvu. Adresu můžeš dál zadat ručně.",
          en: "Find your school by name when signing in. You can still enter its address by hand.",
        },
      },
      {
        body: {
          cs: "Nadpisy Známek a Rozvrhu jsou výš, aby zbylo víc místa, a přidané hodiny v rozvrhu jsou fialové.",
          en: "Marks and Timetable titles moved up for more room, and added lessons in the timetable are purple.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.1",
    date: "2026-06-05",
    platforms: ["iphone"],
    summary: { cs: "Rozvrh.", en: "Timetable." },
    items: [
      {
        body: {
          cs: "Nová obrazovka Rozvrhu s přepínáním dnů a detailem hodiny.",
          en: "A new Timetable screen with day navigation and lesson details.",
        },
      },
    ],
  },
  {
    kind: "app",
    version: "1.0",
    date: "2026-06-04",
    platforms: ["iphone"],
    summary: { cs: "První verze v App Storu.", en: "The first App Store release." },
    items: [
      {
        body: {
          cs: "Známky a průměry z Bakalářů na iPhonu, v češtině i angličtině, s návodem, jak při přihlášení najít adresu školy.",
          en: "Your Bakaláři marks and averages on iPhone, in Czech and English, with a guide to finding your school's address when you sign in.",
        },
      },
    ],
  },
];

/** Anchor id for a release, e.g. "2.10.1" or "web-2026-12-10". */
export function releaseAnchor(release: ChangelogRelease): string {
  return release.version ?? `web-${release.date}`;
}
