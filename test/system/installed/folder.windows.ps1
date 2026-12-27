# Chooses the folder in $env:TABCTL_FOLDER in the window that a browser has opened for that, as the person does who pastes
# its path there and clicks "Select Folder".
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public class Chooser {
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumChildWindows(IntPtr parent, Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder name, int size);
  [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr window);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr SendMessage(IntPtr window, uint what, IntPtr a, string b);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, uint what, IntPtr a, IntPtr b);
  static string Class(IntPtr window) { var name = new StringBuilder(99); GetClassName(window, name, 99); return name.ToString(); }
  public static bool Choose(string folder) {
    bool done = false;
    EnumWindows((window, more) => {
      if (!IsWindowVisible(window) || Class(window) != "#32770") return true;
      IntPtr edit = IntPtr.Zero, button = IntPtr.Zero;
      EnumChildWindows(window, (child, m) => {
        if (Class(child) == "Edit" && GetDlgCtrlID(child) == 1152) edit = child;
        if (Class(child) == "Button" && GetDlgCtrlID(child) == 1) button = child;
        return true;
      }, IntPtr.Zero);
      if (edit == IntPtr.Zero || button == IntPtr.Zero) return true;
      SendMessage(edit, 0x000C, IntPtr.Zero, folder);
      PostMessage(button, 0x00F5, IntPtr.Zero, IntPtr.Zero);
      done = true;
      return false;
    }, IntPtr.Zero);
    return done;
  }
}
'@
for ($i = 0; $i -lt 150; $i++) {
  if ([Chooser]::Choose($env:TABCTL_FOLDER)) { 'chosen'; exit }
  Start-Sleep -Milliseconds 200
}
throw 'no window for choosing a folder'
