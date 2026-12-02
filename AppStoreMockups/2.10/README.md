# App Store screenshots for 2.10

Straight device, big headline in Space Grotesk (never a serif), standard green.
English and Czech for every device.

| Folder | Size | Screens |
| --- | --- | --- |
| `iPhone-6.9/{en,cs}` | 1320 × 2868 | today, marks, timetable, absence, recap, homework, messages, web |
| `iPad-13/{en,cs}` | 2064 × 2752 | the same eight |
| `Mac/{en,cs}` | 2880 × 1800 | the same without web (the Mac listing is English only today) |

## Regenerating

1. **Demo data.** Launch the app with
   `-uiTestingMockAPI -uiTestingLoggedIn -uiTestingRecapData -uiTestingRecapNow 2026-11-12 -uiTestingSeasonNow 2026-11-12 -uiTestingShowcase`
   plus `-settings.appLanguage english|czech -AppleLanguages (en|cs) -AppleLocale en_GB|cs_CZ`.
   `-uiTestingShowcase` (`Gradely/Support/PreviewData+Showcase.swift`) adds a full week of lessons,
   absence for all seven subjects and more homework. `-uiTestingSeasonNow` outside 29 Nov – 24 Dec keeps the
   standard green. Add `-uiTestingClubInvites 0` so the demo user isn't a Club member (Recap then says
   "Gradey Recap", not "Gradey Club Recap"), and `-uiTestingHideRecapEntry` for Today and Marks so the
   Recap tiles stay off the main screens. The Recap shot is the story's last page (logo + summary).
2. **iPhone / iPad.** iPhone 18 Pro Max and iPad Pro 13" simulators in dark mode with
   `xcrun simctl status_bar <udid> override --time 9:41 …`; capture with `xcrun simctl io <udid> screenshot`.
   For Czech iPad shots set the simulator's own language to Czech too (`defaults write -g AppleLanguages`),
   or the status bar date stays English. Shut the simulator down afterwards.
3. **Mac.** Build `GradelyMac` (Debug), then `tools/mac-launch.sh english|czech` starts a copy with its
   own bundle id so the App Store Gradey is untouched (`MOCKUP_WORK` = a scratch folder holding the build
   at `dd-mac/` and the compiled `macshots/windows` helper). `tools/mac-cap.sh <name>` captures the front
   window with `screencapture -l` (sheets come with their parent). Bring the app to the front first so the
   window looks active.
4. **Compose.** Put captures in `screens/` (named `<device>-<screen>-<lang>.png`), the Space Grotesk
   fonts in `fonts/`, then `python3 tools/make_pages.py tools/iphone.json` (or `ipad.json`, `mac.json`)
   writes HTML pages and `swift tools/render.swift pages/<page>.html out.png W H` renders each with WebKit.
   Convert to RGB before uploading; App Store Connect rejects alpha.

The headline copy lives in the three JSON specs.
