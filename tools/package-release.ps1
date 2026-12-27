# Packs a release after `cargo tauri build` (run in src-tauri): the portable zip, with the same
# licence files and README the installer carries, and SHA256SUMS.txt for the installer and the zip.
# The compiler writes the source paths of the crates into the program, and those hold the Windows user
# name when Cargo keeps them in the user folder. So build with CARGO_HOME set to a folder outside it
# (for example $env:CARGO_HOME = 'D:\cargo-release'); this script stops if the name is in the program.
# Run from the project folder: powershell -File tools/package-release.ps1
# Output goes to dist/ (not committed). Download names use dots, not spaces, because GitHub turns
# spaces in release file names into dots and SHA256SUMS.txt must match the names people download.
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$cargo = Get-Content "$root\src-tauri\Cargo.toml" -Raw
$version = [regex]::Match($cargo, '(?m)^version\s*=\s*"([^"]+)"').Groups[1].Value
# Ask Cargo where the build output is: a .cargo/config.toml can move it.
Push-Location "$root\src-tauri"
$release = "$((cargo metadata --format-version 1 --no-deps | ConvertFrom-Json).target_directory)\release"
Pop-Location
$setup = Get-Item "$release\bundle\nsis\Pedestrian Flight Deck_${version}_x64-setup.exe"
$dist = "$root\dist"

$text = [Text.Encoding]::GetEncoding(28591).GetString([IO.File]::ReadAllBytes("$release\pedestrian-flight-deck.exe"))
if ($text -match ('(?i)Users[\\/]+' + [regex]::Escape((Split-Path -Leaf $env:USERPROFILE)))) {
  throw 'The program contains the path of your user folder. Build it again with CARGO_HOME outside that folder.'
}
$stage = "$dist\Pedestrian Flight Deck $version"

if (Test-Path $stage) { Remove-Item -Recurse -Force $stage }
New-Item -ItemType Directory -Force $stage | Out-Null
Copy-Item "$release\pedestrian-flight-deck.exe" "$stage\Pedestrian Flight Deck.exe"
Copy-Item "$root\LICENSE" "$stage\LICENSE.txt"
Copy-Item "$root\README.md" "$stage\README.md"
Copy-Item -Recurse "$root\licenses" "$stage\licenses"

$zip = "$dist\Pedestrian.Flight.Deck_${version}_x64-portable.zip"
if (Test-Path $zip) { Remove-Item -Force $zip }
Compress-Archive -Path $stage -DestinationPath $zip
$setupOut = "$dist\Pedestrian.Flight.Deck_${version}_x64-setup.exe"
Copy-Item $setup.FullName $setupOut

$sums = foreach ($file in @($setupOut, $zip)) {
  $hash = (Get-FileHash $file -Algorithm SHA256).Hash.ToLower()
  "$hash  $(Split-Path -Leaf $file)"
}
# Unix line endings: `sha256sum -c` reads a Windows line ending as part of the file name.
[IO.File]::WriteAllText("$dist\SHA256SUMS.txt", (($sums -join "`n") + "`n"), [Text.Encoding]::ASCII)
Remove-Item -Recurse -Force $stage
Get-ChildItem $dist | Select-Object Name, Length
$sums
