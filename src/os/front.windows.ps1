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
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect at);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr how);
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
  /** What Windows calls these. */
  const uint NEXT = 2, OWNER = 4;
  static readonly IntPtr BOTTOM = new IntPtr(1);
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
    EachOfBrowser((window) => known.Add(window));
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

  /**
   * Windows of agents. Each lies under all others, unless it is in front: then the person went there, or the front is on its
   * way back to them.
   */
  readonly HashSet<IntPtr> agents = new HashSet<IntPtr>();
  /** Those of the browser that were there when agents got their last one. */
  readonly HashSet<IntPtr> known = new HashSet<IntPtr>();

  static bool IsMain(IntPtr window) {
    return IsWindowVisible(window) && !IsIconic(window) && GetWindow(window, OWNER) == IntPtr.Zero;
  }
  static string Title(IntPtr window) {
    var title = new StringBuilder(64);
    GetWindowText(window, title, title.Capacity);
    return title.ToString();
  }
  /** As the browser counts: in points, which are larger on a screen with more of them. */
  static bool Fits(IntPtr window, int width, int height) {
    Rect at;
    if (!GetWindowRect(window, out at)) return false;
    double scale = GetDpiForWindow(window) / 96.0;
    return Math.Abs((at.right - at.left) / scale - width) <= 2 && Math.Abs((at.bottom - at.top) / scale - height) <= 2;
  }

  /** The window of the agents' tabs is known by its title. Another one that a page opened is new, and has this size. */
  void Under(int width, int height) {
    // Else Windows gives sizes in points to some programs and not to others.
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    var fresh = new List<IntPtr>();
    EachOfBrowser((window) => {
      if (Title(window).StartsWith("Agents' window - ", StringComparison.Ordinal)) agents.Add(window);
      else if (width > 0 && known.Add(window) && Fits(window, width, height)) fresh.Add(window);
    });
    // If there are two, one can be the person's.
    if (fresh.Count == 1) agents.Add(fresh[0]);
    Sink();
  }
  static void EachOfBrowser(Action<IntPtr> does) {
    EnumWindows((window, more) => {
      if (IsMain(window) && App(window) == browser) does(window);
      return true;
    }, IntPtr.Zero);
  }
  long sank = -AGAIN;
  /** Another program can want to be the lowest too. */
  const long AGAIN = 100;
  void Sink() {
    if (agents.Count == 0 || clock.ElapsedMilliseconds - sank < AGAIN) return;
    agents.RemoveWhere((window) => !IsWindow(window));
    foreach (IntPtr window in agents) {
      if (window == GetForegroundWindow() || IsIconic(window)) continue;
      for (IntPtr under = GetWindow(window, NEXT); under != IntPtr.Zero; under = GetWindow(under, NEXT)) {
        if (!IsMain(under) || agents.Contains(under) || Title(under) == "" || Title(under) == "Program Manager") continue;
        // No move, resize, activation or change of owner order.
        SetWindowPos(window, BOTTOM, 0, 0, 0, 0, 0x213);
        sank = clock.ElapsedMilliseconds;
        break;
      }
    }
  }

  public static void Watch() {
    Front front = new Front();
    Thread input = new Thread(() => {
      string line;
      while ((line = Console.In.ReadLine()) != null) lock (front) {
        string[] words = line.Split(' ');
        if (words[0] == "under") front.Under(Int32.Parse(words[1]), Int32.Parse(words[2]));
        else front.Unwanted();
      }
      Environment.Exit(0);
    });
    input.Start();
    Console.Error.WriteLine("ready");
    // It has next to nothing to do, but must not be late.
    Thread.CurrentThread.Priority = ThreadPriority.Highest;
    for (;; Thread.Sleep(15)) lock (front) { front.Look(); front.Sink(); }
  }
}
'@
[Front]::Watch()
