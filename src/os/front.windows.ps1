# Gives the previous window the front back when Chrome came by itself. Ends with its input.
# Named, because PowerShell can take long to find it (`load` in windows.ts).
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility"
Add-Type @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class Front {
  delegate bool Each(IntPtr window, IntPtr more);
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr behind, int x, int y, int width, int height, uint how);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point at);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point at);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);

  const string browser = "chrome";
  readonly Stopwatch clock = Stopwatch.StartNew();
  /** The window that the person was in before the browser's, and the one that is in front now. */
  IntPtr had = IntPtr.Zero, now = IntPtr.Zero;
  bool isInFront, held, switching;
  /** The person went to the browser themselves, or was in it from the start. */
  bool wanted;
  long came, unwantedUntil, goes = -SOON;
  /** The browser's window that the person clicked last, and when we gave the front back. */
  IntPtr goal = IntPtr.Zero;
  long gave = -LATE;
  /** So long after a click or a key the window that the person wants can take to come. */
  const long SOON = 1000;
  /** So long after we gave the front back Windows can still do it. */
  const long LATE = 1000;

  Front() {
    Look();
    wanted = isInFront;
    // the first call of it is slow
    SetForegroundWindow(now);
  }

  static string App(IntPtr window) {
    uint process;
    GetWindowThreadProcessId(window, out process);
    try { return Process.GetProcessById((int)process).ProcessName; }
    catch (ArgumentException) { return ""; }
  }

  static bool IsDown(int key) { return GetAsyncKeyState(key) < 0; }

  /**
   * The person is on the way to another window: with the Windows key, with Alt and Tab for as long as they hold Alt, or with a
   * click anywhere but in the one they are in. Alt alone also writes signs such as @ on many keyboards. The window they go
   * to can be the browser's when it is in front by itself. Only where the button goes down counts: whoever holds it to
   * select something stays where they are. People hold it for 60 ms and longer. That it was down between two looks is not to
   * be learned: Windows did not say so.
   */
  bool Goes() {
    bool was = held;
    held = IsDown(1);
    switching = IsDown(0x12) && (switching || IsDown(9) || IsDown(0x1B));
    if (switching || IsDown(0x5B) || IsDown(0x5C)) {
      goal = IntPtr.Zero;
      return true;
    }
    Point at;
    if (!held || was || !GetCursorPos(out at)) return false;
    IntPtr clicked = GetAncestor(WindowFromPoint(at), 2);
    goal = App(clicked) == browser ? clicked : IntPtr.Zero;
    return clicked != had;
  }

  void Look() {
    IntPtr window = GetForegroundWindow();
    // between two windows there is none for a moment
    if (window == IntPtr.Zero) return;
    long time = clock.ElapsedMilliseconds;
    bool was = isInFront;
    if (Goes()) goes = time;
    if (window != now) {
      string app = App(now = window);
      isInFront = app == browser;
      // We gave it back right before they clicked in the browser, and that comes only now.
      bool isLate = window == had && goal != IntPtr.Zero && gave <= goes && time - gave < LATE;
      if (isLate) SetForegroundWindow(goal);
      // There they are. On the way are the taskbar and the list of windows, which are Explorer's.
      if (!isInFront && !isLate && app != "explorer") goes = -SOON;
    }
    if (isInFront && !was) came = time;
    wanted = isInFront && (wanted || time - goes < SOON);
    if (!isInFront) had = window;
    // It can come several times in a row: our extension puts the person's window back over the agents'.
    if (was && !isInFront && time < unwantedUntil) unwantedUntil = Math.Max(unwantedUntil, time + 600);
    if (isInFront && !wanted && had != IntPtr.Zero && time < unwantedUntil) {
      gave = time;
      SetForegroundWindow(had);
    }
  }

  void Unwanted() {
    // the person is in the browser
    if (wanted || isInFront && clock.ElapsedMilliseconds - came > 1000) return;
    unwantedUntil = clock.ElapsedMilliseconds + 3000;
    Look();
  }

  // Chrome can put the new window above the person's without ever taking the keyboard from another app.
  readonly HashSet<IntPtr> before = new HashSet<IntPtr>();
  IntPtr other;
  void Before() {
    other = GetForegroundWindow();
    before.Clear();
    if (other != IntPtr.Zero && App(other) != browser)
      EnumWindows((window, more) => { before.Add(window); return true; }, IntPtr.Zero);
    Console.Error.WriteLine("before");
  }

  void After() {
    if (before.Count == 0 || other != GetForegroundWindow()) return;
    IntPtr made = IntPtr.Zero, behind = IntPtr.Zero;
    uint chrome = 0;
    EnumWindows((window, more) => {
      if (!IsWindowVisible(window) || IsIconic(window) || GetWindow(window, 4) != IntPtr.Zero) return true;
      uint process;
      GetWindowThreadProcessId(window, out process);
      if (before.Contains(window)) {
        if (made != IntPtr.Zero && process == chrome) behind = window;
      } else if (App(window) == browser) {
        // Never move an old window by its title. If two arrived together we don't know which is ours.
        if (made != IntPtr.Zero) { made = IntPtr.Zero; return false; }
        made = window;
        chrome = process;
      }
      return true;
    }, IntPtr.Zero);
    if (made == IntPtr.Zero || behind == IntPtr.Zero) return;
    var title = new StringBuilder(64);
    GetWindowText(made, title, title.Capacity);
    if (title.ToString().StartsWith("Agents' window - ", StringComparison.Ordinal) && other == GetForegroundWindow())
      // No move, resize, activation or change of owner order.
      SetWindowPos(made, behind, 0, 0, 0, 0, 0x213);
  }

  public static void Watch() {
    Front front = new Front();
    Thread input = new Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) lock (front) {
        if (line == "before") front.Before();
        else if (line == "after") front.After();
        else front.Unwanted();
      }
      Environment.Exit(0);
    });
    input.Start();
    Console.Error.WriteLine("ready");
    // It has next to nothing to do, but must not be late.
    Thread.CurrentThread.Priority = ThreadPriority.Highest;
    for (;; Thread.Sleep(15)) lock (front) front.Look();
  }
}
'@
[Front]::Watch()
