#!/bin/zsh
# Launches a scratch copy of the Debug Mac app (own bundle id, so the user's
# App Store Gradey is untouched) with showcase demo data in the given language.
# Usage: launch.sh english|czech
S=${MOCKUP_WORK:?set MOCKUP_WORK to a scratch folder}
APP="$S/macshots/Gradey.app"
BID=com.bukovinafilip.BakalariMarks.uidev
lang=${1:-english}; shift
if [ "$lang" = czech ]; then langs="(cs)"; locale=cs_CZ; else langs="(en)"; locale=en_GB; fi

pkill -f "$APP/Contents/MacOS" 2>/dev/null; sleep 1
if [ ! -d "$APP" ] || [ "$S/dd-mac/Build/Products/Debug/Gradey.app/Contents/MacOS/Gradey" -nt "$APP/Contents/Info.plist" ]; then
  rm -rf "$APP"; cp -R "$S/dd-mac/Build/Products/Debug/Gradey.app" "$APP"
  /usr/libexec/PlistBuddy -c "Set :CFBundleIdentifier $BID" "$APP/Contents/Info.plist"
  codesign --force --deep -s - "$APP" >/dev/null 2>&1
fi
# Dark appearance and a fixed 1280x760 pt main window for every capture.
defaults write $BID AppleInterfaceStyle Dark
# Clear Club test state so the app shows the standard green.
for k in club.accent club.appIcon club.level club.pendingCode gradey.recap.hidden.v1; do defaults delete $BID "$k" 2>/dev/null; done
defaults write $BID AppleLanguages -array "${langs//[()]/}"
defaults write $BID AppleLocale "$locale"
open -g -n "$APP" --args -uiTestingMockAPI -uiTestingLoggedIn -uiTestingRecapData \
  -uiTestingRecapNow 2026-11-12 -uiTestingSeasonNow 2026-11-12 -uiTestingShowcase \
  -settings.appLanguage "$lang" -AppleLanguages "$langs" -AppleLocale "$locale" -uiTestingClubInvites 0 "$@"
sleep 8
pgrep -f "$APP/Contents/MacOS" | head -1
