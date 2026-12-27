# front.windows.ps1 <name of the browser's process>. Sees which window is in front, and gives the front back to it when the
# browser came by itself (FrontWatch in system.ts). It ends when its input does.
param([string]$Browser)
# Named, because PowerShell can take long to find it (`load` in windows.ts).
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility"
Add-Type @'
using System;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Threading;

public class Front {
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point at);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point at);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);

  readonly string browser;
  readonly Stopwatch clock = Stopwatch.StartNew();
  /** The window that the person was in before the browser's, and the one that is in front now. */
  IntPtr had = IntPtr.Zero, now = IntPtr.Zero;
  bool isInFront, said, held, switching;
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

  static System.IO.StreamWriter trace;
  static void T(string what) {
    if (trace == null) {
      System.IO.Directory.CreateDirectory("D:\\a\\_temp\\film");
      trace = new System.IO.StreamWriter("D:\\a\\_temp\\film\\front-" + Process.GetCurrentProcess().Id + ".txt");
      trace.AutoFlush = true;
    }
    trace.WriteLine((DateTime.UtcNow - new DateTime(1970, 1, 1)).TotalMilliseconds.ToString("F0") + " " + what);
  }
  long last;

  Front(string browser) {
    this.browser = browser;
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
    if (held != was) { Point p; GetCursorPos(out p); T((held ? "down" : "up") + " over " + GetAncestor(WindowFromPoint(p), 2) + " had " + had); }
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

  /**
   * About every 15 ms. The system also tells of each change, but not of all: Vivaldi can take the front back while it is
   * still coming, and then nothing is said and SetForegroundWindow had reported that all went well.
   */
  void Look() {
    IntPtr window = GetForegroundWindow();
    // between two windows there is none for a moment
    if (window == IntPtr.Zero) return;
    long time = clock.ElapsedMilliseconds;
    if (time - last > 40) T("slept " + (time - last));
    last = time;
    bool was = isInFront;
    if (Goes()) goes = time;
    if (window != now) {
      string app = App(now = window);
      T("front " + window + " " + app);
      isInFront = app == browser;
      // We gave it back right before they clicked in the browser, and that comes only now.
      bool isLate = window == had && goal != IntPtr.Zero && gave <= goes && time - gave < LATE;
      if (isLate) T("returns to " + goal + " " + SetForegroundWindow(goal));
      // There they are. On the way are the taskbar and the list of windows, which are Explorer's.
      if (!isInFront && !isLate && app != "explorer") goes = -SOON;
    }
    if (isInFront && !was) came = time;
    wanted = isInFront && (wanted || time - goes < SOON);
    if (isInFront != was || !said) Console.Error.WriteLine(isInFront ? "here" : "away");
    said = true;
    if (!isInFront) had = window;
    // It can come several times in a row: our extension puts the person's window back over the agents'.
    if (was && !isInFront && time < unwantedUntil) unwantedUntil = Math.Max(unwantedUntil, time + 600);
    if (isInFront && !wanted && had != IntPtr.Zero && time < unwantedUntil) {
      gave = time;
      T("gives back to " + had + " " + SetForegroundWindow(had));
    }
  }

  void Unwanted() {
    T("unwanted, wanted " + wanted + " in front " + isInFront);
    // the person is in the browser
    if (wanted || isInFront && clock.ElapsedMilliseconds - came > 1000) return;
    unwantedUntil = clock.ElapsedMilliseconds + 3000;
    Look();
  }

  public static void Watch(string browser) {
    Front front = new Front(browser);
    Thread input = new Thread(() => {
      while (Console.In.ReadLine() != null) lock (front) front.Unwanted();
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
[Front]::Watch($Browser)
