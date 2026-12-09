Gradey 2.10.1 adds a Date sort to Marks, ported from Gradey for Android (Gradey-android #13 by jakub-petrovic, with the follow-up in #14), and fixes how absence adds up.

## What's new

- **Marks by date:** a new Date option next to Priority and Average shows every mark from all your subjects on one timeline, grouped by day with the newest first. Tap a mark to open its subject.
- **Absence adds up correctly:** Total absence counts only unresolved, excused and unexcused hours, like Bakaláři. School events, late arrivals and early departures are still listed but no longer added. At schools that hide absence by subject, Gradey now picks up school events and corrections the school enters into the timetable later, and a day whose absence a teacher deleted disappears from the list.
- **Gradey in a Santa hat:** until Christmas the app icon wears a Santa hat on iPhone, iPad and Apple Watch. After 24 December it turns green again.

## Co je nového (App Store, česky)

- **Známky podle data:** nová volba Datum vedle Priority a Průměru ukáže všechny známky ze všech předmětů na jedné časové ose, seskupené po dnech od nejnovějších. Klepnutím na známku otevřeš její předmět.
- **Absence se sčítá správně:** Celková absence teď počítá jen nevyřešené, omluvené a neomluvené hodiny, stejně jako Bakaláři. Školní akce, pozdní příchody a dřívější odchody dál uvidíš, ale nepřičítají se. Na školách, které skrývají absenci po předmětech, Gradey nově započítá i školní akce a opravy, které škola zapíše do rozvrhu dodatečně, a den, ze kterého učitel absenci smazal, ze seznamu zmizí.
- **Gradey v Santově čepici:** do Vánoc má ikona Santovu čepici na iPhonu, iPadu i Apple Watch. Po 24. prosinci zase zezelená.

## What's new on Mac (App Store)

- **Marks by date:** a new Date option next to Priority and Average shows every mark from all your subjects on one timeline, grouped by day with the newest first. Click a mark to see its subject next to the list.
- **Absence adds up correctly:** Total absence counts only unresolved, excused and unexcused hours, like Bakaláři. School events, late arrivals and early departures are still listed but no longer added. At schools that hide absence by subject, Gradey now picks up school events and corrections the school enters into the timetable later, and a day whose absence a teacher deleted disappears from the list.
- **Recap in its own window:** Gradey Recap opens in a window of its own, shaped like the story on a phone, instead of a sheet that covered all of Gradey.
- **Christmas red all over:** in the Christmas season the sidebar selection and the Mac's own controls turn red too, and the snow on Today no longer slows Gradey down.
- **Gradey in a Santa hat:** until Christmas the app icon wears a Santa hat.

## Co je nového na Macu (App Store, česky)

- **Známky podle data:** nová volba Datum vedle Priority a Průměru ukáže všechny známky ze všech předmětů na jedné časové ose, seskupené po dnech od nejnovějších. Kliknutím na známku se vedle seznamu zobrazí její předmět.
- **Absence se sčítá správně:** Celková absence teď počítá jen nevyřešené, omluvené a neomluvené hodiny, stejně jako Bakaláři. Školní akce, pozdní příchody a dřívější odchody dál uvidíš, ale nepřičítají se. Na školách, které skrývají absenci po předmětech, Gradey nově započítá i školní akce a opravy, které škola zapíše do rozvrhu dodatečně, a den, ze kterého učitel absenci smazal, ze seznamu zmizí.
- **Recap ve vlastním okně:** Gradey Recap se otevírá ve vlastním okně ve tvaru příběhu z telefonu, místo listu, který zakryl celý Gradey.
- **Vánoce celé v červené:** ve vánočním období zčervená i výběr v bočním panelu a ovládací prvky Macu a sníh na Dnes už Gradey nezpomaluje.
- **Gradey v Santově čepici:** do Vánoc má ikona Santovu čepici.

## Before release

- 2.10 (iOS 3, Mac 50) went into review on 8 December. 2.10.1 is uploaded alongside it and gets its own App Store versions once 2.10 is out.
- Build 1 / 51 (8 December, `ac2df70`) had the Date sort only. Build 2 / 52 adds the absence fix (`be24a1f`).
- Mac build 53 (9 December) adds the Recap window, the red Christmas accent and the lighter snow (`47a76c0`, `184e015`), all Mac only. It also carries the app side of the QR confirmation code for Gradey for Web (`11f1979`). iOS stays at build 2.
- Since 9 December the bundled app icon is the Christmas drawing (the paper in a Santa hat) on iPhone, iPad, Apple Watch and Mac, so the App Store shows it too. Builds 3 / 54 (9 December, `57b99e3`) are the first with it; 2 / 53 still have the red gradient without the hat. The app moves installed iPhones to the green alternate icon by itself after 24 December, but the App Store, Finder and the watch keep the bundled one: any build that goes out after Christmas needs `python3 Scripts/make-app-icons.py --primary standard` first.

## Builds

- iPhone, iPad, and Apple Watch: **2.10.1 (3)**, with the Santa-hat icon. Build 2 (absence fix) was uploaded on 9 December in the morning, build 1 on 8 December with the Date sort only.
- Mac and Mac widgets: **2.10.1 (54)**, with the Santa-hat icon. Build 53 (Recap window, red accent, lighter snow) and build 52 (absence fix) were uploaded on 9 December, build 51 on 8 December with the Date sort only.
