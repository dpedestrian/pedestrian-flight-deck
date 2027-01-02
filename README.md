# Pedestrian Flight Deck

A free, second-screen flight and status deck for Star Citizen, built on the game's own telemetry.

This project is unofficial and independent. It is neither endorsed nor supported by Roberts Space Industries or Cloud Imperium Games.

Pedestrian Flight Deck is a Windows app for Star Citizen. It uses the Star Citizen SDK, unmodified, to read the telemetry your game client provides.

## What it does

Pedestrian Flight Deck is a free companion app for Star Citizen that shows your flight and ship information in a window of its own, on a second screen, a tablet-sized display or a spare monitor. It reads the telemetry the game itself provides and lays it out as an easy-to-read deck. You get your speed, altitude and vertical speed, shield faces and hull health, ship systems, fuel and boost, quantum travel progress, and weapons. On foot and in EVA, the same window shows your health, blood oxygen, hunger and thirst, along with whether the air around you is breathable and how much radiation there is.

The deck warns you when it matters. Low fuel, low health and other critical readings blink and are named at the top of the window. Optional tones or spoken call-outs count down the height above ground as you land and warn you when the gear is still up or you are coming down too fast. A red alert, with an optional klaxon, warns of incoming missiles and hits, and can say which shield faces took damage.

It also keeps track of your contracts and plans their cargo, shows hangar and refinery notices, and keeps an incident log of crimes against you and of ships lost and deaths, to help with bug reports. Buttons for common actions such as doors, lights, ATC and flight ready sit within reach, and each one acts only when you click it. You can record a session and look back over a summary afterwards, pick from colour themes (with alert colours for colour-blind players), or add your own ship and background art.

Everything stays on your own PC. The deck connects only to the game running on the same machine. The exceptions are optional lookups of ship cargo grids on FleetYards.net and of contracts and stations on the Star Citizen Wiki, and a check for a new version, which run only if you turn them on or ask (see [Privacy and data](#privacy-and-data)).

### Limitations

- The deck can only show what the game's telemetry sends. For example, the game sends no missile count or lock, no scan results (the deck can read one number of them off the screen, if you turn that on), and no mining or salvage laser readings, and the deck says so where those would be.
- Contracts, hangar and refinery notices and the incident log come from the game's log file, `Game.log`. That is not a documented feed: a game patch can change it, and those notices may then stop until the deck is updated.
- Each release is built for one game version. A later game patch can change the telemetry.
- The call-outs, cargo plan and FleetYards grids are aids, not the game's own figures. The cargo plan is an estimate.

## Features

**Flight and ship**
- Speed (m/s or km/h), heading, altitude, height above ground, vertical speed and peak G-force. Within 1 km of the ground, the height is shown in larger type beside a height scale and a vertical speed indicator, with the time to the ground at the present rate.
- Hull health, each shield face on a picture of your ship, landing gear, doors, locks and lights.
- Ship systems and their faults, hydrogen and quantum fuel, and boost.
- Quantum travel: destination, arrival time, distance left, spool and calibration.
- Weapons (shown by size and kind, such as "S3 Laser Repeater"), weapon groups, aiming, decoys and noise, and the flight assists as on/off lights, in every ship mode.
- Views for flight, mining, salvage and gunner seats. The game mode buttons (QT, GUN, FLT, SCAN and others) switch the mode in the game.

**Jump and scan** (a panel for mining and salvage)
- No screen has it at first: open Arrange and press "+ Jump and scan", or choose "Mining and salvage" under Ready-made.
- Counts down to the moment to leave quantum for an asteroid band that has no marker of its own, with ticks at 3, 2 and 1 and a sound at zero. You start the jump and leave quantum yourself, with the game's keys or the panel's buttons: the deck never presses anything on its own. Shows a number or a picture of the way, as you like.
- Says after the stop whether you are in the band, or how far off. The first jump with a ship teaches the deck its drive, and your stops teach it how long the game takes to let you out.
- Says what a radar signature can be, and whether that is on your list. Type the number, or let the deck read it off the screen. Then it can also say a target from your list aloud, so you can keep your eyes on the game.
- It plans with the markers from the Star Citizen Wiki lookup. Without them it still counts down, once it has read two positions in the jump. The bands are all in Stanton, from a player's survey of game 3.16.1, and may have moved since. In Pyro and Nyx there is no stop to time: there the panel shows when you arrive, and what a signature can be.

**Places**
- Save where you are under a name, and see later how far away it is. The Places button appears once you turn on "Get my location from /showlocation" or "Read my position off the screen" in Settings > General. Both are off at first.
- Press Track beside a place to see its distance change while you travel. This reads the screen every 5 seconds, until you turn it off or close Places. Otherwise opening Places reads your position once.

**On foot and in EVA**
- Health, blood oxygen, hunger, thirst, heart rate, body temperature and intoxication.
- Surroundings: location, whether the air is breathable, temperature, radiation, pressure and gravity.
- An armistice zone tag, and your CrimeStat on the badge at the top: green at 0, amber, then red from 3.

**Alerts and sound**
- Critical readings blink and are named at the top of the window.
- Ground call-outs at 100, 50, 40, 30, 20 and 10 m, then "Contact"; gear-up and sink-rate warnings.
- Red alert from the first hit or missile, with an optional klaxon, missile warning and spoken shield damage.
- Sound off, tones only, or spoken call-outs, with a volume control. Speech uses a voice installed in Windows.

**Notices and records** (from the game's log)
- Contracts with their pickup and drop-off places, cargo and progress, and a cargo plan for hauling contracts. With the optional Star Citizen Wiki lookup, also the company, reputation and station facilities, and the shortest route for the hauling contracts you tick. With the FleetYards.net lookup too, the Load master view plans where each contract's boxes go in the ship, so that what leaves first is not behind the rest, seen from above or in 3D, box by box: a plan, as the deck cannot see your hold. When you order cargo at a freight elevator, the deck shows which contract it is for, if the game's log names one.
- Hangar queue and hangar ready notices; finished refinery jobs.
- Incident log: crimes against you, your ships destroyed or disabled, deaths, missile warnings and restricted areas. Copy or save an incident to attach to a bug report.
- Session recording (the red dot on the Actions bar), with a summary of where you went and what happened (the film strip).

**Actions**
- Buttons for actions the game offers, such as doors, lights, ATC and flight ready. Choose which buttons appear and in what order.
- Put actions you use less often, such as emotes, into groups. A group is one button on the bar that opens its buttons above the bar; press it again, or click anywhere else, to close it.
- A button acts only when you click it. Nothing on the deck triggers a game action by itself.
- Actions that are hard to undo (eject, self destruct, jettison, and the power buttons) need a 1.5-second hold, or two clicks within 3 seconds, so a stray tap does nothing.

**Look**
- Arrange the deck: choose which panels each screen shows, where and how large, as tabs or beside each other. Every screen of the game has a layout of its own, and you can copy, share or reset them. In a red alert the deck can change to a fight screen.
- Colour themes: Blue, Yellow, Green, Amber, Teal, High contrast, Dark and Colourful.
- Optional colours that follow your ship's maker, and alert colours for red-green and blue-yellow colour blindness.
- Your own pictures, 3D models and backgrounds (see [Your own art](#your-own-art)).

## Requirements

- Windows 10 or 11, with Microsoft Edge WebView2 (part of current Windows).
- Star Citizen, with Game Telemetry turned on in the game's options.

## Install

**Official downloads:** download Pedestrian Flight Deck only from the [Releases page](https://github.com/dpedestrian/pedestrian-flight-deck/releases) of this repository. Copies from anywhere else are not from the author.

1. On the Releases page, download either the installer (the `setup.exe`) or the portable zip.
2. Check the file's SHA-256, listed in the release notes. In PowerShell: `Get-FileHash <file> -Algorithm SHA256`.
3. Run the installer, or unzip the portable version and run the app from there.

The app is not code-signed yet. Windows SmartScreen may warn you that it is from an unknown publisher: click "More info", then "Run anyway". Browsers and antivirus programs may also flag new, unsigned apps. If the SHA-256 matches the release, the file is the one that was published.

### Upgrading from SC MFD Deck

Pedestrian Flight Deck was called SC MFD Deck before version 0.2.0.

1. Install Pedestrian Flight Deck and start it once. On its first start it brings your settings, chosen actions, contracts, incidents, art and recordings across from SC MFD Deck.
2. Then uninstall SC MFD Deck in Windows Settings > Apps.

Incident reports you saved with SC MFD Deck stay in `Documents\SC MFD Deck`.

## Connect to the game

1. Start Star Citizen.
2. In the game, open **Options > Comms, FOIP, VR & Head Tracking**.
3. Turn on **Game Telemetry**, then copy the telemetry passphrase.
4. In Pedestrian Flight Deck, paste the passphrase and click **Connect**.

If the game has saved a passphrase on your PC, you can tick **Use the passphrase saved by the game** instead of pasting it. With **Connect when the deck starts** (Settings > General), the deck connects by itself using that saved passphrase.

## Your own art

You can replace the deck's pictures of you and your ship, give each ship a picture of its own, and use your own window backgrounds. Pictures can be SVG drawings, PNG, JPG or WebP images, or 3D models (GLB, glTF, OBJ or STL). Open Settings > Art and click "Open art folder" to start. [CUSTOM-ART.md](CUSTOM-ART.md) explains the file names, sizes and rules. Use only art you made or have the right to use, not art taken from the game.

## Privacy and data

**What the deck reads**
- The game's telemetry, from the game on the same PC only (`127.0.0.1:2942`). The deck connects to no other telemetry address.
- The game's log file, `Game.log`, while connected. The deck only reads it, never writes to it. It picks out contract, freight elevator, hangar, refinery and incident notices, and the game version. Nothing else in the log, such as your handle, account id or server addresses, is kept or shown.
- If you tick "Use the passphrase saved by the game", the passphrase the game saved on your PC. A passphrase you paste or one read from the game is kept only in the app's memory while it runs. It is never saved by the deck or written to recordings.
- Your own art files, when you add them.
- Only if you turn on "Get my location from /showlocation": the coordinates that the game copies to the clipboard when you type that command in its chat. Windows tells the deck when the clipboard changes; the deck opens it only while the game's window is in front, and never what another program's window put there or what a password manager marked as private. Any other text you copy in the game is dropped at once, without being kept, shown or logged. The deck never changes the clipboard here.
- Only if you turn on "Read my position off the screen": the upper right corner of the game's window, and only while the game or the deck is the window in front. Mostly the deck reads it once and stops: when you open Places, and when the Jump and scan panel needs your start for a plan, again after a jump, in another ship, at another place, or once you have flown about 1,000 km. Once means two readings a second apart that agree; until it has them, it tries about once a second, and after ten seconds only every 5 seconds. It goes on reading only while you track a place with Places open (every 5 seconds), and for the first positions of a quantum jump that the panel didn't plan (about once a second). The deck finds the two position lines of the game's `r_DisplayInfo 1` there by their shape, and Windows' own text recognition reads, on your PC, only the lines that look like them and the one where your star system is expected. The first line, where the game shows your name, is skipped. No picture or text is saved.
- Only if you turn on "Read signatures off the screen": a small part in the middle of the game's window, where the radar signature tag stands, two to four times a second. Only in scan mode, only while the Jump and scan panel is on the screen of the deck, and only while the game or the deck is the window in front. The deck's own number reader, which knows nothing but digits, reads the number there on your PC. No picture is saved.

The deck does not read the game's memory or network traffic, does not change any game files, and does not extract anything from the game files.

**What the deck stores, and where**
- `%LOCALAPPDATA%\io.github.dpedestrian.pedestrian-flight-deck`: your settings, chosen actions, contracts, refinery notices, incidents, the ships you have boarded (for the cargo plan), the places you save (coordinates, time, star system, place, ship and the game's build), names the deck learned for cargo places, your layouts, what the Jump and scan panel learned (your ships' quantum drives, your last 15 stops, your band and list), finished pictures of your 3D models, FleetYards grids and Star Citizen Wiki answers if you use those lookups, your art (`art`), your recordings (`recordings`) and the crash log (`logs`).
- `Documents\Pedestrian Flight Deck`: incident reports, only when you save one.

Incidents are kept for 30 days, and you can delete any of them sooner in the Incidents window. A finished contract stays listed for an hour, and one with no news for three days is dropped. FleetYards grids are looked up again after a week, and Star Citizen Wiki answers when the wiki has a new game version. Recordings are kept until you delete them in the Recordings window. Your settings, chosen actions, saved places, the ships you have boarded, the lookups' answers and how your pictures are turned are kept until you change them or remove the app. "Reset settings" in Settings puts the settings back to their defaults.

If the deck crashes, has an error or does not close normally, it writes a short entry in `logs\crash-log.txt`: the time, the versions of the deck and Windows, how long the deck ran, whether it was connected, the error and where in the program it happened. It leaves out your passphrase, names and what the game sent. At about 100 KB the log becomes `crash-log.old.txt` and a new one starts, so at most two are kept. The deck never sends it: you can open the folder from Settings > About, read the log, and attach it to a bug report. While the deck runs, a small `running-….txt` file is there too.

A recording holds what the game's telemetry sent during the session: your ship, location and server shard, your aUEC balance, CrimeStat, contracts (including who gave them) and readings, plus the notices and the buttons you pressed. Your name and other players' names are left out. Check a recording before you share it.

**To remove everything**, uninstall the app, then delete:
- `%LOCALAPPDATA%\io.github.dpedestrian.pedestrian-flight-deck`
- `Documents\Pedestrian Flight Deck`
- If you used SC MFD Deck before: `%LOCALAPPDATA%\local.sc-mfd-deck` and `Documents\SC MFD Deck`. Pedestrian Flight Deck copies your settings from the old folder rather than moving them, so a copy stays there until you delete it.

**Other players' names.** The incident log shows other players' names as the game wrote them in its log, because its purpose is to say who did what to you. Those names stay on your PC. Recordings and their summaries leave out other players' names and your own name.

**What leaves your PC**
- Nothing, unless you use one of the three lookups below. All are off by default.
- **New version check:** when you click "Check for a new version" in Settings > About, or once a day if you turn on "Check once a day" there, the deck asks GitHub (`api.github.com`) for this project's version numbers. This shows GitHub your IP address and the app's name, and nothing else. The deck only tells you about a newer version: it never downloads or installs one, and shows no text or link from the answer.
- **FleetYards.net:** with "Look up ship cargo grids on FleetYards.net" on in Settings > General, when you have ticked hauling contracts or open the Route or Load master view in the Contracts window, the deck asks FleetYards.net (`api.fleetyards.net`), a community site, for the cargo grids of the ship you are in or chose there. It sends the ship's class name (such as `DRAK_Cutlass_Black`) and, if that is not enough to find the ship, up to three words from the ship's name as a search. Like any web request, this also shows FleetYards your IP address and the app's name and version. Nothing about you, your game or your session is sent. FleetYards.net is run independently and has its own privacy terms.
- **Star Citizen Wiki:** with "Look up contracts and stations on the Star Citizen Wiki" on in Settings > General, the deck asks the Star Citizen Wiki (`api.star-citizen.wiki`), a community site, about the contracts in the list, finished ones too. Opening Places or the Jump and scan panel asks it too, even without a contract, but only for the lists below. It sends the id of each kind of contract, which is the same for every player who takes it, or the contract's title if the wiki does not have that id, and downloads the wiki's whole lists of stations, quantum markers, stars, planets and moons with their positions. Routes are worked out on your PC: your location and your route are never sent. It keeps the answers and asks for a new game version at most once a day, or again after an hour if the wiki could not be reached. Like any web request, this also shows the wiki your IP address and the app's name and version, so the wiki could tell which kinds of contract someone at that address takes. Nothing else about you, your game or your session is sent. The wiki is run independently, and its data comes from the game files.

Nothing is uploaded anywhere else. There are no analytics, no tracking, no advertising and no accounts. Incident reports and recordings stay on your PC unless you choose to share them yourself.

## Free

Pedestrian Flight Deck is free and will stay free. There are no paid features, no advertising and no sponsorship. The Star Citizen SDK terms require tools built on it to be free.

## Support

For bugs and questions, open an issue on [GitHub Issues](https://github.com/dpedestrian/pedestrian-flight-deck/issues) in this repository, and give the deck's version from Settings > About.

For a privacy question or request that you don't want to make in public, use the private form: open the repository's **Security** tab and click **Report a vulnerability**. Only the author can see what you send there, so it works for privacy questions as well as security problems. An incident report saved from the Incidents window can help with a bug report; check it first, because it can contain other players' names.

To report a security problem, see [SECURITY.md](SECURITY.md). Please don't open a public issue for it.

This is a personal project. Support is given on a best-effort basis.

## Building from source

You need:
- Rust 1.92 or newer.
- Tauri CLI 2 (`cargo install tauri-cli --version "^2"`).

Then, in the `src-tauri` folder:

```
cargo tauri build
```

The Star Citizen SDK comes from <https://github.com/cig-oss/starcitizen-sdk> at tag `sc-5.0.4`. Cargo fetches it during the build. The deck uses the SDK unmodified.

## Development

In `src-tauri`:
- `cargo tauri dev` runs a debug build.
- `cargo test` runs the tests. They use the SDK's mock game, so Star Citizen is not needed.

Debug builds add two things to the connect form: "Use mock data", a fake game on a loopback port that plays scenes one after another (`src-tauri/src/mock.rs`), and "Replay" of a recorded session. Release builds have neither. Recording (the red dot) is in every build.

The interface is plain HTML, CSS and JavaScript in `ui/`, with no build step: Tauri embeds it when the app is built, so rebuild after changing it. After changing colours in `ui/style.css`, run `node tools/check-themes.js ui/style.css` from the project folder; it checks contrast and colour-blind separation for every theme. `tools/third-party-licenses.js` regenerates `licenses/THIRD-PARTY.txt` after dependencies change (see the comment at its top).

Note that a debug build uses the same data folder as the installed app, and on its first start it brings data across from an old SC MFD Deck folder, as described under "Upgrading from SC MFD Deck".

## Forks

Forks are welcome under the licence. If you publish a modified version, please give it a different name and branding, mark it as unofficial, and don't present it as the official Pedestrian Flight Deck. The BSD 3-Clause licence does not allow the author's name to be used to endorse or promote your version. The Star Citizen SDK terms also apply to your fork, including its naming and notice rules.

## Credits

The optional lookups use data from two community sites:

- [Star Citizen Wiki API](https://api.star-citizen.wiki): contracts, reputation, stations and their facilities, positions of markers, planets and moons.
- [FleetYards.net](https://fleetyards.net): ship cargo grids and docking sizes.

With thanks to the people who run them. Both are independent: they don't run or endorse this project.

The Jump and scan panel uses figures that players worked out:

- Asteroid bands: the survey by CaptSheppard for [Cornerstone](https://cstone.space), game 3.16.1. Three of its bands are in the deck.
- Radar signatures: [SC_Signature_Scanner](https://github.com/Diftic/SC_Signature_Scanner) by Mallachi, game 4.7, compared with other lists.

## Licence

- Pedestrian Flight Deck: BSD 3-Clause. See [LICENSE](LICENSE).
- Star Citizen SDK: the Star Citizen Developer Terms and Licence, with its notices, in [licenses/starcitizen-sdk](licenses/starcitizen-sdk). Those terms cover the SDK, not this app's own code.
- Third-party Rust crates, and the two decoders in `ui/vendor` that unpack 3D models (Google's Draco and meshoptimizer): their licences are listed in [licenses/THIRD-PARTY.txt](licenses/THIRD-PARTY.txt).
- Radar signature values, from SC_Signature_Scanner: MIT, in [licenses/signature-values.txt](licenses/signature-values.txt).

## Trademarks

Star Citizen, Squadron 42, Roberts Space Industries, Cloud Imperium, Star Citizen SDK and related names and logos are trademarks of Cloud Imperium Games. Pedestrian Flight Deck is compatible with the Star Citizen SDK. It uses no game artwork or logos. Ship makers' names appear in plain text only, to describe which ships a colour theme follows. Your use of the game is governed by the Star Citizen Terms of Service.
