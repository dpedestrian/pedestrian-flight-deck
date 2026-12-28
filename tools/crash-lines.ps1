# Turns the places in a crash log ("+0x1234") into functions and lines of code. A dev tool; not part of the app.
# It needs the program and its symbol file (.pdb) of the very build that crashed, side by side in one folder.
# powershell -File tools/crash-lines.ps1 -Exe <folder>\pedestrian-flight-deck.exe -Log <folder>\crash-log.txt
param([Parameter(Mandatory)][string]$Exe, [Parameter(Mandatory)][string]$Log)
$ErrorActionPreference = 'Stop'
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class Symbols {
  [StructLayout(LayoutKind.Sequential)] struct Line { public uint Size; public IntPtr Key; public uint Number; public IntPtr File; public ulong Address; }
  [DllImport("dbghelp.dll", SetLastError = true)] static extern uint SymSetOptions(uint options);
  [DllImport("dbghelp.dll", SetLastError = true, CharSet = CharSet.Ansi)] static extern bool SymInitialize(IntPtr process, string path, bool invade);
  [DllImport("dbghelp.dll", SetLastError = true, CharSet = CharSet.Ansi)] static extern ulong SymLoadModuleEx(IntPtr process, IntPtr file, string image, string module, ulong start, uint size, IntPtr data, uint flags);
  [DllImport("dbghelp.dll", SetLastError = true)] static extern bool SymFromAddr(IntPtr process, ulong address, out ulong offset, IntPtr symbol);
  [DllImport("dbghelp.dll", SetLastError = true)] static extern bool SymGetLineFromAddr64(IntPtr process, ulong address, out uint offset, ref Line line);
  static readonly IntPtr Process = new IntPtr(0x5043);
  const ulong Start = 0x140000000;
  public static void Load(string exe) {
    SymSetOptions(0x2 | 0x10); // Readable names, and lines.
    if (!SymInitialize(Process, System.IO.Path.GetDirectoryName(exe), false)) throw new Exception("SymInitialize " + Marshal.GetLastWin32Error());
    if (SymLoadModuleEx(Process, IntPtr.Zero, exe, null, Start, 0, IntPtr.Zero, 0) == 0) throw new Exception("SymLoadModuleEx " + Marshal.GetLastWin32Error());
  }
  public static string Find(ulong place) {
    IntPtr symbol = Marshal.AllocHGlobal(88 + 1024);
    try {
      for (int i = 0; i < 88 + 1024; i++) Marshal.WriteByte(symbol, i, 0);
      Marshal.WriteInt32(symbol, 0, 88);
      Marshal.WriteInt32(symbol, 80, 1000);
      ulong past; uint column;
      string name = SymFromAddr(Process, Start + place, out past, symbol) ? Marshal.PtrToStringAnsi(new IntPtr(symbol.ToInt64() + 84)) : "?";
      Line line = new Line(); line.Size = (uint)Marshal.SizeOf(typeof(Line));
      return name + (SymGetLineFromAddr64(Process, Start + place, out column, ref line) ? "  " + Marshal.PtrToStringAnsi(line.File) + ":" + line.Number : "");
    } finally { Marshal.FreeHGlobal(symbol); }
  }
}
'@
[Symbols]::Load((Resolve-Path $Exe).ProviderPath)
foreach ($line in Get-Content $Log) {
  $line
  if ($line -notmatch '^(At|Called from): ') { continue }
  foreach ($place in [regex]::Matches($line, '(?<=[ ,])\+0x([0-9a-f]+)')) {
    "    $($place.Value)  $([Symbols]::Find([Convert]::ToUInt64($place.Groups[1].Value, 16)))"
  }
}
