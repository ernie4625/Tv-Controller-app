# CouchPilot: iPhone remote for Fire TV

**Project brief, Rev 8.** Status: IN DEVELOPMENT. ED ran Rev 2 of the Mac file at home on 24 Dec 2026: it installs, opens on his iPhone and connects to the Cube. He has since installed Rev 3 and Rev 5. On 28 Dec 2026, on Rev 6, he said everything works, but that presses feel slow; Rev 7 is meant to fix that (untested on the Cube). The Power button did nothing in Rev 2; it now checks whether the TV is awake and sends Sleep or Wake (untested).
Rev 8: runs from ED's Mac mini as a home-screen web page, so no Apple membership is needed for now. Rev 7: design A chosen, screens built, app buttons recorded from the TV. Rev 6: fresh start (ED's call). Fire TV only, new name, new design, old Roku code and brand logos removed. Earlier revisions are in `docs/spec/`; bump the Rev here, never edit those.

## Goal

ED and his wife control the Fire TV Cube at home from their iPhones: move around, open Netflix or any other app in one tap, volume, power, typing. Selling it is decided only after they have used it at home and like it.

Not now: Roku and other TVs, Android, payments, App Store listing.

## Decisions

| Topic         | Decision                                                                                                                                                                                                                       |
| ------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| Name          | CouchPilot for now. Final name and bundle ID are chosen before the first store release                                                                                                                                         |
| TV            | Fire TV Cube. Developer options already unlocked by ED. Last known address 192.168.1.3                                                                                                                                         |
| TV set        | Samsung UN65KS800D (2016) with a One Connect box. Neither the Fire TV remote nor the app could change its volume through the Cube. ED also wants its settings on our remote, because the wheel on its own remote is failing    |
| Connection    | ADB over Wi-Fi, port 5555. Public protocol, needs the user's approval on the TV                                                                                                                                                |
| Known limit   | Newer Fire TV Sticks reportedly run Vega OS, which has no ADB. Matters only if we sell                                                                                                                                         |
| App framework | Expo SDK 57, React Native, TypeScript strict, Expo Router. Needs a real build, not Expo Go                                                                                                                                     |
| How it runs   | For now: a helper on ED's always-on Mac mini talks to the TV, and both iPhones open its page from the home screen. ED doesn't want the Apple Developer Program until selling is decided. The native iPhone app stays buildable |
| Look          | Design A, "In Hand": a 3D metal remote, everything on one screen, panels open from the top. ED chose it                                                                                                                        |
| App buttons   | Start with Netflix, Prime Video, YouTube, HBO Max, Paramount+. "Add app": open an app on the TV, tap Save app                                                                                                                  |
| Logos         | No other company's logo or name in the app name, icon or artwork. Plain app names on launch buttons, in each app's usual color, are fine                                                                                       |
| Privacy       | Talks only to the TV on the home network. No accounts, analytics or tracking                                                                                                                                                   |

## Code map

- `src/firetv/`: everything that talks to the TV. No React in here. `socket.ts` is the seam between the real iPhone socket and tests
- `cube/`: `Keys.java`, a tiny program the app runs on the Fire TV while connected, because Android's own `input` command starts from scratch for every press. After changing it, run `cube/build.sh`. `src/firetv/fast-keys.ts` starts it; without it, presses go the old, slow way
- `src/store/`: the saved TV, connection state, reconnecting. `phone.ts` is the only file that touches iPhone storage
- `src/ui/`: the remote and its panels. `theme.ts` holds colors and sizes. `src/app/` only connects them to the app's lifecycle
- `mac/`: the helper: `server.ts` (page, secret, requests), `disk.ts` (what the iPhone keeps in its keychain), `samsung.ts` (volume and menu buttons straight to a Samsung TV), `install.sh`. It runs the same store as the app; `src/store/web.ts` mirrors that store in the page
- `demo/`: the practice remote: the real screens with a pretend TV. `npm run build:demo` makes `dist/demo`, published as a private artifact for ED to try changes on his phone
- `__tests__/fake-tv.ts`: a pretend Fire TV over real TCP. It checks our key and signature with Node's own crypto, independently of our code

## Rules

1. Use the product team (`.claude/skills/team/SKILL.md`), sized to the job. Outputs are the working app and a few lines of status. No report files.
2. ED approves requirements, how a new design looks, and releases or spending. The team decides the rest.
3. Say implemented, untested or tested on hardware. Only ED's own test earns the last one: this environment cannot reach the TV or the iPhones.
4. No critical or high security finding that ships in the app goes out without being fixed or replaced. Build-tool findings are fixed when a compatible update exists.
5. Anything sent to the TV's shell is validated or quoted. Never log typed text or keys.
6. Keep dependencies few. Add Expo packages with `npx expo install`. Never create or edit `ios/` or `android/`; configure in `app.json`.
7. Expo changes every SDK: check the installed version's docs or `.d.ts` files, not memory.
8. Before every commit: `npm run check`. Never force-push. Pull requests only when ED asks.
9. This is ED's personal project: no employer branding or footer.

## Getting it onto the iPhones

Now: `npm run build:mac` makes `dist/CouchPilot-Mac.zip`. ED unzips it on the Mac mini and runs `bash install.sh` in Terminal. Anyone holding the link's secret can control the TV; it is shown only on the Mac at `http://localhost:8055/setup`. Never print or commit it.

Later, native app: Needs the Apple Developer Program ($99/yr, not enrolled as far as we know), an `EXPO_TOKEN` in the environment settings (never in chat) and `api.expo.dev` allowed by the network settings. Then `npx eas-cli@latest device:create` once per iPhone and `npx eas-cli@latest build --profile preview --platform ios`.

## Home test checklist (ED, on the Cube)

- [ ] The Mac installer finishes and shows the code; the icon on each iPhone opens the remote full screen
- [ ] The remote still works after the Mac restarts, before anyone logs in (with FileVault on: after unlocking the Mac once)
- [ ] Search finds the Cube, or the typed address connects
- [ ] The TV asks for approval once; "Always allow" still holds after restarting the app and the Cube
- [ ] TV's name › Connection details says "Fast buttons: on" and, after ten presses, how long each takes
- [ ] Arrows and OK feel immediate; Back, Home and Menu behave like the real remote
- [ ] Play/Pause, Rewind and Fast-forward work in Netflix and Prime Video
- [ ] Volume and Mute work, through the Cube or after tapping the TV's name › Set up my Samsung TV (Samsung's own network remote; which port this TV wants is a guess)
- [ ] The first press on the TV side works right after opening the app and after a break. On 30 Dec 2026 it said "Can't reach your Samsung TV" for a few seconds, then worked; Rev 8 of the Mac file keeps trying, connects early and holds the link longer
- [ ] FIRE and TV beside the ring switch which one the arrows control; TV opens the setup when the Samsung isn't set up. On 27 Dec 2026 the search found no Samsung TV, probably because the TV itself isn't on the home network
- [ ] Gear › Samsung TV settings: the arrows, OK, Back, Home and Menu steer the Samsung's own menus, Settings and Source open them, and Done gives the buttons back to the Fire TV (which screen each key opens on this TV is a guess)
- [ ] Power switches the TV off and on
- [ ] Sleep now and Wake up work; the sleep timer puts the TV to sleep with the phone locked
- [ ] Talk: tap the microphone button, then the one on the iPhone's keyboard, and say "open Netflix"; it happens after a short pause
- [ ] Settings opens on the TV, and so do the direct pages (which ones the Cube has is a guess; a missing one opens the main page)
- [ ] Netflix opens in one tap from inside another app. So do Prime Video, YouTube, HBO Max and Paramount+ (their IDs are best guesses)
- [ ] Add app: open an app on the TV, tap Save app, and its new button opens it. Hold a button to rename, move or remove it
- [ ] A show: share a show from its iPhone app, Copy Link, paste it under Add app › A show; the button opens that show. Try Netflix, YouTube and Prime Video first (how each app takes links is a best guess)
- [ ] Holding an arrow scrolls and stops when you let go
- [ ] The first press wakes a sleeping Cube
- [ ] Connecting works while the iPhone is plugged into a computer
- [ ] Typing lands in the Fire TV search box
- [ ] Leaving the app and coming back reconnects by itself
- [ ] The arrow ring and volume bar tilt under the thumb without any part disappearing
- [ ] App buttons sit three to a row, and swiping between app pages opens nothing
- [ ] First connection: Cancel works, and leaving the app during the TV's approval prompt and coming back still shows what to do
- [ ] Both iPhones work
