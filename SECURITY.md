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
- FleetYards.net.
- Copies of the app downloaded from anywhere other than this repository's Releases page.

## Security design

The deck connects only to the game's telemetry service on the same PC, at `127.0.0.1:2942`; the backend refuses any other telemetry address. The window talks to the Rust backend only through Tauri's IPC, and its permissions allow only listening for the backend's events: no other Tauri APIs and no plugins, and the app runs no local web server. A Content Security Policy allows scripts only from the app itself and blocks remote content, plugins and form posts. The telemetry passphrase stays in the backend's memory: the window clears a pasted passphrase as soon as it hands it over, only the name of the game's channel is sent to the window when the saved passphrase is used, and the passphrase is never saved or recorded. The game's log is opened read-only. Art files are read only from the app's own art folder, by plain names the deck knows, without following links, with limits on file size and on the number of files. Saved incident reports have a size limit, cleaned file names and never overwrite an older file. The only connection beyond the PC is the optional FleetYards.net lookup (off by default), which goes to one fixed HTTPS address, over HTTPS only, with no redirects and no proxy, with a timeout and a limit on the answer's size.
