# The person's hands on Windows (hands.ts). One line in, one line out.
$ErrorActionPreference = 'Stop'
Add-Type @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public class Hands {
  [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x, y; public uint data, flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct Key { public ushort key, scan; public uint flags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Explicit)] struct Both { [FieldOffset(0)] public Mouse mouse; [FieldOffset(0)] public Key key; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Both both; }
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll", SetLastError = true)] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern int GetSystemMetrics(int which);
  [DllImport("user32.dll")] static extern short VkKeyScan(char letter);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern uint MapVirtualKey(uint key, uint how);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int how);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr behind, int x, int y, int width, int height, uint how);
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll", SetLastError = true)] static extern bool SystemParametersInfo(uint what, uint more, ref uint value, uint how);
  [DllImport("user32.dll", SetLastError = true)] static extern bool SystemParametersInfo(uint what, uint more, IntPtr value, uint how);
  static Hands() {
    SetProcessDPIAware();
    // A check that was stopped in the middle of a click left the button down. What it was pressed on hears every move
    // until somebody lets go, and no page does.
    if (GetAsyncKeyState(1) < 0) SendMouse(4, 0, 0, 0);
  }

  static void Send(Input input) {
    if (SendInput(1, new[] { input }, Marshal.SizeOf(typeof(Input))) != 1)
      throw new Exception("Windows took no input: " + Marshal.GetLastWin32Error());
  }
  static void SendMouse(uint flags, int x, int y, int data) {
    Input input = new Input();
    input.both.mouse = new Mouse { x = x, y = y, data = unchecked((uint)data), flags = flags };
    Send(input);
  }
  static void SendKey(ushort key, bool down) {
    Input input = new Input { type = 1 };
    input.both.key = new Key { key = key, scan = (ushort)MapVirtualKey(key, 0), flags = down ? 0u : 2u };
    Send(input);
  }

  public static void Move(int x, int y) {
    // in parts of 65536 of the screen, to the middle of the point
    Func<int, int, int> part = (at, size) => (int)((at * 65536L + 32768) / size);
    SendMouse(0x8001, part(x, GetSystemMetrics(0)), part(y, GetSystemMetrics(1)), 0);
  }
  public static void Click(int times) {
    for (int count = 0; count < times; count++) {
      if (count > 0) Thread.Sleep(60);
      SendMouse(2, 0, 0, 0);
      // as long as a person holds it
      Thread.Sleep(80);
      SendMouse(4, 0, 0, 0);
    }
  }
  public static void Button(string way) { SendMouse(way == "down" ? 2u : 4u, 0, 0, 0); }
  public static void Wheel(string way) { SendMouse(0x800, 0, 0, way == "down" ? -120 : 120); }

  static readonly Dictionary<string, ushort> names = new Dictionary<string, ushort> {
    { "Backspace", 8 }, { "Tab", 9 }, { "Escape", 27 }, { "Space", 32 }, { "F9", 120 } };
  public static void Press(string named) {
    int colon = named.IndexOf(':');
    bool shift = named.Substring(0, colon) == "shift";
    string name = named.Substring(colon + 1);
    ushort key;
    if (!names.TryGetValue(name, out key)) key = (ushort)(VkKeyScan(name[0]) & 0xff);
    if (shift) SendKey(0xA0, true);
    SendKey(key, true);
    SendKey(key, false);
    if (shift) SendKey(0xA0, false);
  }

  public static void Switch() {
    SendKey(0x12, true);
    SendKey(9, true);
    SendKey(9, false);
    Thread.Sleep(80);
    SendKey(0x12, false);
  }

  /** What an app opens over its own window, such as a question, is that window. */
  public static string Front() { return GetAncestor(GetForegroundWindow(), 3).ToString(); }
  public static void Cover() {
    IntPtr window = GetForegroundWindow();
    ShowWindow(window, 3);
    // above all others, and neither moved nor made larger by this
    if (!SetWindowPos(window, new IntPtr(-1), 0, 0, 0, 0, 3)) throw new Exception("Windows does not keep it above");
  }
  /**
   * Windows puts each new window of an app somewhere else. Here it leaves the left of the screen free, so that there is
   * always the same place where the person can click on what is behind it.
   */
  public static void Place(int process, int x, int y, int width, int height) {
    IntPtr window = IntPtr.Zero;
    for (int tries = 0; window == IntPtr.Zero; tries++) {
      if (tries == 200) throw new Exception("the app has no window");
      Thread.Sleep(50);
      window = Process.GetProcessById(process).MainWindowHandle;
    }
    // neither to the front nor behind others by this
    if (!SetWindowPos(window, IntPtr.Zero, x, y, width, height, 0x14)) throw new Exception("Windows does not move it");
    // As it does for an app that the person starts. One that another program starts it now and then leaves behind.
    SendMouse(1, 0, 0, 0);
    SetForegroundWindow(window);
  }
  static string App(IntPtr window) {
    uint process;
    GetWindowThreadProcessId(window, out process);
    try { return Process.GetProcessById((int)process).ProcessName; } catch (ArgumentException) { return ""; }
  }
  public static string AppInFront() { return App(GetForegroundWindow()); }
  static readonly List<IntPtr> hidden = new List<IntPtr>();
  /** Windows of anything else, such as what runs the tests. The person would come there with Alt and Tab. */
  public static void Alone(string others) {
    EnumWindows((window, more) => {
      bool isMain = IsWindowVisible(window) && GetWindow(window, 4) == IntPtr.Zero;
      if (isMain && App(window) != "chrome" && App(window) != "explorer" && others.IndexOf(App(window), StringComparison.OrdinalIgnoreCase) < 0)
        hidden.Add(window);
      return true;
    }, IntPtr.Zero);
    foreach (IntPtr window in hidden) ShowWindow(window, 0);
  }
  public static void Back() {
    // as they were, and none of them to the front
    foreach (IntPtr window in hidden) ShowWindow(window, 8);
    hidden.Clear();
  }
  public static string ChromeWindows() {
    var order = new List<string>();
    EnumWindows((window, more) => {
      if (IsWindowVisible(window) && GetWindow(window, 4) == IntPtr.Zero && App(window) == "chrome")
        order.Add(window.ToString());
      return true;
    }, IntPtr.Zero);
    return String.Join(" ", order);
  }
  public static int Windows() {
    int count = 0;
    EnumWindows((window, more) => { if (IsWindowVisible(window)) count++; return true; }, IntPtr.Zero);
    return count;
  }

  /** For so long after the person's last key no program comes to the front by itself. Gives what it was. */
  public static uint Lock(uint ms) {
    // only the program that gave the last input may change it
    SendMouse(1, 0, 0, 0);
    uint before = 0;
    if (!SystemParametersInfo(0x2000, 0, ref before, 0) || !SystemParametersInfo(0x2001, 0, new IntPtr(ms), 0))
      throw new Exception("Windows does not change it: " + Marshal.GetLastWin32Error());
    return before;
  }

  /** Says each time that another window comes to the front, until it is ended. By the clock that Node has too. */
  public static void Follow() {
    string before = null;
    for (;; Thread.Sleep(1)) {
      string now = Front();
      // between two windows there is none for a moment
      if (now == "0" || now == before) continue;
      long at = (DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).Ticks / TimeSpan.TicksPerMillisecond;
      Console.Out.WriteLine("{\"at\":" + at + ",\"window\":\"" + (before = now) + "\"}");
      Console.Out.Flush();
    }
  }

  /** Says each time that another app comes to the front, until it is ended. */
  public static void Watch() {
    Stopwatch clock = Stopwatch.StartNew();
    string before = null;
    for (;; Thread.Sleep(1)) {
      IntPtr window = GetForegroundWindow();
      // between two windows there is none for a moment
      if (window == IntPtr.Zero) continue;
      string now = App(window);
      if (now == before) continue;
      Console.Out.WriteLine("{\"at\":" + clock.ElapsedMilliseconds + ",\"app\":\"" + (before = now) + "\"}");
      Console.Out.Flush();
    }
  }
}
'@

while ($null -ne ($line = [Console]::In.ReadLine())) {
  $what, $rest = $line.Split(' ')
  # one word alone is no list, and its [0] would be its first letter
  $rest = @($rest)
  $answer = 'ok'
  try {
    switch ($what) {
      'move' { [Hands]::Move($rest[0], $rest[1]) }
      'click' { [Hands]::Click($rest[0]) }
      'button' { [Hands]::Button($rest[0]) }
      'wheel' { [Hands]::Wheel($rest[0]) }
      'keys' {
        $ms, $keys = $rest
        foreach ($key in $keys) { [Hands]::Press($key); if ([int]$ms) { [Threading.Thread]::Sleep([int]$ms) } }
      }
      'switches' { [Hands]::Switch() }
      'front' { $answer = [Hands]::Front() }
      'app' { $answer = [Hands]::AppInFront() }
      'chrome' { $answer = [Hands]::ChromeWindows() }
      'cover' { [Hands]::Cover() }
      'alone' { [Hands]::Alone($rest[0]) }
      'back' { [Hands]::Back() }
      'place' { [Hands]::Place($rest[0], $rest[1], $rest[2], $rest[3], $rest[4]) }
      'lock' { $answer = [Hands]::Lock($rest[0]) }
      'windows' { $answer = [Hands]::Windows() }
      'watch' { [Console]::Out.WriteLine('ok'); [Hands]::Watch() }
      'follow' { [Console]::Out.WriteLine('ok'); [Hands]::Follow() }
      default { $answer = "failed: it does not know $what" }
    }
  } catch { $answer = "failed: $($_.Exception.Message -replace '\s+', ' ')" }
  [Console]::Out.WriteLine($answer)
  [Console]::Out.Flush()
}
