# Sasayaki Pet - global left mouse click watcher (Windows).
# Polls GetAsyncKeyState(VK_LBUTTON); on every press prints one line "x y" (physical screen pixels) to stdout.
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class SasayakiMouse {
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vKey);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out POINT p);
  [StructLayout(LayoutKind.Sequential)] struct POINT { public int X; public int Y; }
  public static bool Down() { return (GetAsyncKeyState(0x01) & 0x8000) != 0; }
  public static string Pos() { POINT p; GetCursorPos(out p); return p.X + " " + p.Y; }
}
"@
$was = $false
while ($true) {
  $down = [SasayakiMouse]::Down()
  if ($down -and -not $was) {
    [Console]::Out.WriteLine([SasayakiMouse]::Pos())
    [Console]::Out.Flush()
  }
  $was = $down
  Start-Sleep -Milliseconds 20
}
