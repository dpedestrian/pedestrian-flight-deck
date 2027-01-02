# Security

## Supported versions

Only the latest release of Pedestrian Flight Deck gets security fixes. Please check that a problem still happens in the latest release before you report it.

## Report a vulnerability

Report vulnerabilities privately, through GitHub:

1. Open the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe the problem: the release you used, the steps to reproduce it, and what an attacker could do with it.

Please don't open a public issue or pull request for a vulnerability. Reports are handled on a best-effort basis. You will get an answer in the report, and a fix will be released as soon as practical. If a problem puts Star Citizen players or the game at risk, it will also be reported to RSI Support, as the Star Citizen SDK terms require.

## Scope

In scope: the code in this repository and the releases published on its Releases page.

Not in scope:
- Star Citizen itself and its telemetry service.
- The Star Citizen SDK. Report SDK problems to its project as its [SECURITY.md](https://github.com/cig-oss/starcitizen-sdk/blob/main/SECURITY.md) explains.
- FleetYards.net and the Star Citizen Wiki.
- Copies of the app downloaded from anywhere other than this repository's Releases page.

## Security design

The deck connects only to the game's telemetry service on the same PC, at `127.0.0.1:2942`; the backend refuses any other telemetry address. The window talks to the Rust backend only through Tauri's IPC, and its permissions allow only listening for the backend's events: no other Tauri APIs and no plugins, and the app runs no local web server. A Content Security Policy allows scripts only from the app itself and blocks remote content, plugins and form posts. The telemetry passphrase stays in the backend's memory: the window clears a pasted passphrase as soon as it hands it over, only the name of the game's channel is sent to the window when the saved passphrase is used, and the passphrase is never saved or recorded. The game's log is opened read-only. Art files are read only from the app's own art folder, by plain names the deck knows, without following links, with limits on file size and on the number of files. Two readers for the player's coordinates are off until the player turns them on. The clipboard is opened only when it changes while the game's window is in front, not when another program's window or a private mark is behind the change, and only a line of exactly the game's form is passed on, as three numbers. The screen reader takes pictures of the game's window alone through Windows.Graphics.Capture and copies only its upper right corner, or the smaller part where the lines were before. It works only while the game or the deck is the window in front, and mostly ends after one sure position, with the capture closed. Only the lines that look like the position lines, and the one where the star system is expected, go to the text recognition. The window's first line, where the game shows the player's name, is skipped. The picture and the text stay in the backend's memory for one reading, and only numbers and one of three star system names come out. A third reader, for the number on the radar signature tag, is off by default too. It runs only in scan mode, copies only a small part in the middle of the game's window, and reads it with small networks built into the deck that know nothing but digits, so only a number comes out. None of the three opens the game's process or writes anything to the game or the clipboard. The crash log holds error codes and places in the program, not memory contents, leaves quoted text out of error messages, and is never sent. Saved incident reports have a size limit, cleaned file names and never overwrite an older file.

There are three connections beyond the PC, and all run only when the player turns them on or asks: the FleetYards.net lookup, the Star Citizen Wiki lookup, and the check for a new version at GitHub. Each goes to one fixed host over HTTPS, with no redirects and no proxy, a timeout and a limit on the answer's size. They use TLS 1.3 only, and accept only certificates that lead to one of eight root certificates built into the deck, each with an RSA 4096 or P-384 key. One of the eight is trusted for the wiki alone, and the wiki's certificate may lead only to that one. The roots installed in Windows are not used. If a site moves to another authority, its connection fails until the deck is updated. Revoked certificates are not checked for.

Names from the wiki are used only if they are short and hold no markup, and the window shows every answer as plain text. The player's location and route are never sent.

The check for a new version takes only a version number from GitHub's answer, and ignores anything that is not three plain numbers. The deck never downloads or installs an update, and the address it shows is built in.
