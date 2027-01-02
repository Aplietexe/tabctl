# Knows where the person is, and gives them the front back when Chrome came by itself. Ends with its input.
# Named, because PowerShell can take long to find it (`load` in windows.ts).
Import-Module "$PSHOME\Modules\Microsoft.PowerShell.Utility"
Add-Type @'
using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public class Front {
  delegate bool Each(IntPtr window, IntPtr more);
  [StructLayout(LayoutKind.Sequential)] struct Point { public int x, y; }
  [StructLayout(LayoutKind.Sequential)] struct Rect { public int left, top, right, bottom; }
  [StructLayout(LayoutKind.Sequential)] struct Message { public IntPtr window; public uint what; public IntPtr one, two; public uint time; public Point at; }
  [StructLayout(LayoutKind.Sequential)] struct Device { public ushort page, usage; public uint how; public IntPtr to; }
  [DllImport("user32.dll")] static extern bool EnumWindows(Each each, IntPtr more);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr window, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr window, StringBuilder text, int size);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr window, out Rect at);
  [DllImport("user32.dll")] static extern uint GetDpiForWindow(IntPtr window);
  [DllImport("user32.dll")] static extern IntPtr SetThreadDpiAwarenessContext(IntPtr how);
  [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr behind, int x, int y, int width, int height, uint how);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr window);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint process);
  [StructLayout(LayoutKind.Sequential)] struct Mouse { public int x, y; public uint data, how, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] struct Input { public uint type; public Mouse mouse; }
  [DllImport("user32.dll")] static extern uint SendInput(uint count, Input[] inputs, int size);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int key);
  [DllImport("user32.dll")] static extern bool GetCursorPos(out Point at);
  [DllImport("user32.dll")] static extern IntPtr WindowFromPoint(Point at);
  [DllImport("user32.dll")] static extern IntPtr GetAncestor(IntPtr window, uint which);
  [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)] static extern IntPtr CreateWindowEx(uint extra, string kind, string name, uint style, int x, int y, int width, int height, IntPtr parent, IntPtr menu, IntPtr app, IntPtr more);
  [DllImport("user32.dll", SetLastError = true)] static extern bool RegisterRawInputDevices(Device[] devices, uint count, uint size);
  [DllImport("user32.dll")] static extern uint GetRawInputData(IntPtr input, uint what, byte[] data, ref uint size, uint header);
  [DllImport("user32.dll")] static extern bool PeekMessage(out Message message, IntPtr window, uint from, uint to, uint how);
  [DllImport("user32.dll")] static extern IntPtr DispatchMessage(ref Message message);
  [DllImport("user32.dll")] static extern uint MsgWaitForMultipleObjectsEx(uint count, IntPtr[] handles, uint ms, uint wake, uint how);

  const string browser = "chrome";
  /** What Windows calls these. */
  const uint NEXT = 2, OWNER = 4, ROOT_OWNER = 3, INPUT = 0xFF;
  const int MENU = 0x12, TAB = 9, ESCAPE = 0x1B, LEFT_WIN = 0x5B, RIGHT_WIN = 0x5C;
  static readonly IntPtr NONE = IntPtr.Zero, BOTTOM = new IntPtr(1);
  /** The taskbar, the list of windows, the start menu, messages. What is picked there comes to the front after that. */
  static readonly HashSet<string> SHELL = new HashSet<string> {
    "Shell_TrayWnd", "Shell_SecondaryTrayWnd", "NotifyIconOverflowWindow", "TaskListThumbnailWnd", "MultitaskingViewFrame",
    "XamlExplorerHostIslandWindow", "TopLevelWindowForOverflowXamlIsland", "Windows.UI.Core.CoreWindow", "ForegroundStaging" };

  readonly Stopwatch clock = Stopwatch.StartNew();
  long Time { get { return clock.ElapsedMilliseconds; } }

  /** The window in front, and the one where the person is: they clicked there, or picked it, or nobody else brought it. */
  IntPtr now, home;
  /** Where they were, as long as only the extension has said that they are in `home`. It can find out that an agent was it. */
  IntPtr before;
  /** When they clicked in a window. */
  long clicked = -SOON;
  /** When they picked something in the shell, or let go of the keys for that. The next window that comes is the one. */
  long picked = -SOON;
  /** They hold the keys for that, and since when. */
  bool switching;
  long switchedAt;
  /** What a click leads to can take so long to come. */
  const long SOON = 1000;
  /** A page of an agent is about to open something. Until then whatever comes from the browser by itself goes back at once. */
  long unwantedUntil;
  /** This one came to the front because of an agent. Since when, and when we last gave the front back. */
  IntPtr claimed;
  long claimedAt, gave = -AGAIN;
  /**
   * When the one in front came, and when the person last showed where they are. What is newer counts. One that comes because
   * we gave it the front says nothing of them, so it counts from when we did.
   */
  long cameAt, sureAt;
  IntPtr given;
  /** Windows can refuse, or be at something else. */
  const long AGAIN = 50, TRIES = 3000;

  /** Of each process that had a window. It takes Windows some ms to find out. */
  static readonly Dictionary<uint, bool> browsers = new Dictionary<uint, bool>();
  static bool IsBrowser(IntPtr window) {
    uint process;
    if (window == NONE || GetWindowThreadProcessId(window, out process) == 0) return false;
    bool its;
    if (browsers.TryGetValue(process, out its)) return its;
    try { its = Process.GetProcessById((int)process).ProcessName == browser; }
    catch (ArgumentException) { return false; }
    catch (InvalidOperationException) { return false; }
    return browsers[process] = its;
  }
  static bool IsShell(IntPtr window) {
    var kind = new StringBuilder(64);
    GetClassName(window, kind, kind.Capacity);
    return SHELL.Contains(kind.ToString());
  }
  static bool IsOpen(IntPtr window) { return IsWindow(window) && IsWindowVisible(window) && !IsIconic(window); }
  static bool IsDown(int key) { return GetAsyncKeyState(key) < 0; }

  void IsIn(IntPtr window, bool isSure) {
    if (window == home && !isSure) return;
    before = isSure ? NONE : home;
    home = window;
    picked = -SOON;
    if (isSure) sureAt = Time;
  }

  /** Where the button goes down counts: whoever holds it to select something stays where they are. */
  void Clicked() {
    Point at;
    if (!GetCursorPos(out at)) return;
    IntPtr window = GetAncestor(WindowFromPoint(at), ROOT_OWNER);
    if (window == NONE) return;
    if (IsShell(window)) { picked = Time; return; }
    clicked = Time;
    IntPtr meant = window != home && IsNew(window) ? Meant(window, at) : window;
    IsIn(meant, true);
    // The click went to the other one, and that comes to the front now.
    if (meant == window) return;
    claimed = window;
    claimedAt = Time;
  }
  /**
   * Nobody aims at what has been there for less. So a click on a window of the browser that has just come up was for what it
   * came over. Without that, it was for the part of it that shows.
   */
  const long AIM = 300;
  /** When each window of agents was last seen under all others, and when each other one of the browser was seen first. */
  readonly Dictionary<IntPtr, long> lowAt = new Dictionary<IntPtr, long>(), seenAt = new Dictionary<IntPtr, long>();
  bool IsNew(IntPtr window) {
    long at;
    if (!IsBrowser(window)) return false;
    return !(agents.Contains(window) ? lowAt : seenAt).TryGetValue(window, out at) || Time - at < AIM;
  }
  /** When each window of agents came up last without the person. */
  readonly Dictionary<IntPtr, long> roseAt = new Dictionary<IntPtr, long>();
  /** It had come up so shortly before they began to switch, or even after that, that they cannot have meant it. */
  bool IsSurprise(IntPtr window) {
    long at;
    return agents.Contains(window) && roseAt.TryGetValue(window, out at) && at > switchedAt - AIM;
  }
  long listed;
  void List() {
    if (Time - listed < AIM / 3) return;
    listed = Time;
    EachOfBrowser((window) => { if (!seenAt.ContainsKey(window)) seenAt[window] = Time; });
  }
  IntPtr Meant(IntPtr window, Point at) {
    for (IntPtr under = GetWindow(window, NEXT); under != NONE; under = GetWindow(under, NEXT)) {
      Rect its;
      if (!IsOther(under) || IsNew(under) || !GetWindowRect(under, out its)) continue;
      if (at.x >= its.left && at.x < its.right && at.y >= its.top && at.y < its.bottom) return under;
    }
    return window;
  }
  /** Alt with Tab, or the Windows key. Alt alone also writes signs such as @ on many keyboards. */
  void Keys() {
    bool was = switching;
    bool isAlt = IsDown(MENU);
    switching = isAlt && (switching || IsDown(TAB) || IsDown(ESCAPE));
    if (switching && !was) switchedAt = Time;
    if (was && !switching || IsDown(LEFT_WIN) || IsDown(RIGHT_WIN)) picked = Time;
  }

  void Look() {
    Keys();
    IntPtr window = GetForegroundWindow();
    // between two windows there is none for a moment
    if (window != NONE && window != now) {
      // When one of agents goes, Windows picks the next one. That says nothing of the person.
      bool isNext = now != home && (now == claimed || agents.Contains(now));
      now = window;
      // If that one comes again, it is asked anew whose doing that was.
      if (now != claimed) claimed = NONE;
      cameAt = window == given && Time - gave < SOON ? gave : Time;
      bool isPicked = !switching && Time - picked < SOON && !IsSurprise(window);
      if (window != home && !IsShell(window)) {
        // Of a window of another app it is not for us to say who brought it. And when theirs goes, Windows picks the next one.
        if (isPicked || !IsOpen(home) || !IsBrowser(window) && !isNext) IsIn(window, true);
        else if (!IsBrowser(window) || IsSurprise(window) && Time - picked < SOON) Claim();
        // They went somewhere just now, and a window of agents is there instead. The browser does not always tell of that.
        else if (agents.Contains(window) && Time - sureAt < SOON) Claim();
        // A link that they clicked in another app comes to the browser too. The extension knows which it is. And a page can ask
        // something in its new window, which the browser takes back if that loses the front too soon.
        else if (Time < unwantedUntil && !IsBrowser(home) && Time - clicked > SOON) Claim();
      }
    }
    if (claimed != NONE && now == claimed && now != home && Time - claimedAt < TRIES && Time - gave > AGAIN) GiveBack();
  }
  bool Claim() {
    roseAt[now] = Time;
    claimed = now;
    claimedAt = Time;
    return GiveBack();
  }
  /** If Windows lets us not, the browser can still do it with its own. */
  bool GiveBack() {
    gave = Time;
    given = home;
    // It lets only the program that gave the last input put another one in front. This moves the mouse by nothing.
    if (!IsBrowser(home)) SendInput(1, new[] { new Input { mouse = new Mouse { how = 1 } } }, Marshal.SizeOf(typeof(Input)));
    bool isDone = SetForegroundWindow(home);
    if (!isDone && IsBrowser(home)) Console.Error.WriteLine("bring" + PlaceOf(home));
    return isDone;
  }

  /** Those of the browser that the extension told of as the person's. */
  readonly HashSet<IntPtr> theirs = new HashSet<IntPtr>();
  /** The browser can tell of a window when another one is in front already. That one has another size, or is known. */
  bool IsMeant(string kind, int width, int height) {
    if (!Fits(now, width, height)) return false;
    return kind == "agents" ? !theirs.Contains(now) : !agents.Contains(now);
  }
  string Whose(string kind, int width, int height) {
    Look();
    if (!IsBrowser(now) || !IsMeant(kind, width, height)) return "away";
    if (kind == "persons") theirs.Add(now);
    // It came by itself after all.
    if (kind != "persons" && now == home && before != NONE && IsOpen(before)) {
      home = before;
      before = NONE;
    }
    if (kind == "persons" && now != home && cameAt > sureAt) IsIn(now, false);
    if (now == home) return "person";
    Claim();
    return "away";
  }

  /**
   * Windows of agents. Each lies under all others, unless it is in front: then the person went there, or the front is on its
   * way back to them.
   */
  readonly HashSet<IntPtr> agents = new HashSet<IntPtr>();
  /** Those of the browser that were there when a page of an agent opened its last one. */
  readonly HashSet<IntPtr> known = new HashSet<IntPtr>();

  static bool IsMain(IntPtr window) { return IsOpen(window) && GetWindow(window, OWNER) == NONE; }
  static void EachOfBrowser(Action<IntPtr> does) {
    EnumWindows((window, more) => {
      if (IsMain(window) && IsBrowser(window)) does(window);
      return true;
    }, NONE);
  }
  static string Title(IntPtr window) {
    var title = new StringBuilder(64);
    GetWindowText(window, title, title.Capacity);
    return title.ToString();
  }
  /** In points. Nothing if it is gone. */
  static string PlaceOf(IntPtr window) {
    Rect at;
    if (!GetWindowRect(window, out at)) return "";
    double scale = GetDpiForWindow(window) / 96.0;
    string place = "";
    foreach (int side in new[] { at.left, at.top, at.right - at.left, at.bottom - at.top }) place += " " + Math.Round(side / scale);
    return place;
  }
  /** As the browser counts: in points, which are larger on a screen with more of them. */
  static bool Fits(IntPtr window, int width, int height) {
    Rect at;
    if (!GetWindowRect(window, out at)) return false;
    double scale = GetDpiForWindow(window) / 96.0;
    return Math.Abs((at.right - at.left) / scale - width) <= 2 && Math.Abs((at.bottom - at.top) / scale - height) <= 2;
  }

  /** The window for the tabs of agents is known by its title. Another one that a page opened is new, and has this size. */
  void Under(int width, int height) {
    var fresh = new List<IntPtr>();
    EachOfBrowser((window) => {
      if (Title(window).StartsWith("Agents' window - ", StringComparison.Ordinal)) agents.Add(window);
      else if (width > 0 && known.Add(window) && Fits(window, width, height)) fresh.Add(window);
    });
    // If there are two, one can be the person's.
    if (fresh.Count == 1) agents.Add(fresh[0]);
    Sink();
  }
  /** One that the person could mean, and not the desktop. */
  bool IsOther(IntPtr window) {
    return IsMain(window) && !agents.Contains(window) && Title(window) != "" && Title(window) != "Program Manager";
  }
  bool IsLowest(IntPtr window) {
    for (IntPtr under = GetWindow(window, NEXT); under != NONE; under = GetWindow(under, NEXT))
      if (IsOther(under)) return false;
    return true;
  }
  /**
   * Another program can want to be the lowest too. Then we let it be for a while. But once is nothing: a browser that is busy
   * does it a moment later.
   */
  int refusals;
  long refused = -PAUSE;
  const long PAUSE = 1000;
  const int MANY = 20;
  void Sink() {
    if (agents.Count == 0 || Time - refused < PAUSE) return;
    agents.RemoveWhere((window) => !IsWindow(window));
    theirs.RemoveWhere((window) => !IsWindow(window));
    foreach (IntPtr window in agents) {
      if (window == GetForegroundWindow() || IsIconic(window)) continue;
      // No move, resize, activation or change of owner order.
      if (!IsLowest(window)) {
        if (window != home) roseAt[window] = Time;
        SetWindowPos(window, BOTTOM, 0, 0, 0, 0, 0x213);
      }
      if (IsLowest(window)) {
        lowAt[window] = Time;
        refusals = 0;
      } else if (++refusals == MANY) {
        refused = Time;
        refusals = 0;
      }
    }
  }

  void Hear(string line) {
    string[] words = line.Split(' ');
    if (words[0] == "whose") Console.Error.WriteLine(Whose(words[1], Int32.Parse(words[4]), Int32.Parse(words[5])));
    else if (words[0] == "under") Under(Int32.Parse(words[1]), Int32.Parse(words[2]));
    else unwantedUntil = Time + 3000;
  }

  /** Windows tells us of each time that a button of the mouse goes down. It says nothing of keys. */
  static void HearMouse() {
    IntPtr to = CreateWindowEx(0, "Static", "", 0, 0, 0, 0, 0, new IntPtr(-3), NONE, NONE, NONE);
    var mouse = new[] { new Device { page = 1, usage = 2, how = 0x100, to = to } };
    RegisterRawInputDevices(mouse, 1, (uint)Marshal.SizeOf(typeof(Device)));
  }
  static readonly uint HEADER = (uint)(8 + 2 * IntPtr.Size);
  static readonly byte[] data = new byte[256];
  /** Any button. A click that only moves the pointer is none. */
  static bool IsPress(IntPtr input) {
    uint size = (uint)data.Length;
    if (GetRawInputData(input, 0x10000003, data, ref size, HEADER) == UInt32.MaxValue) return false;
    return (BitConverter.ToUInt16(data, (int)HEADER + 4) & 0x15) != 0;
  }

  public static void Watch() {
    // Else Windows gives places and sizes in points to some programs and not to others.
    SetThreadDpiAwarenessContext(new IntPtr(-4));
    HearMouse();
    var front = new Front();
    front.now = front.home = GetForegroundWindow();
    EachOfBrowser((window) => { front.known.Add(window); front.seenAt[window] = -AIM; });
    // the first call of it is slow
    SetForegroundWindow(front.now);
    var lines = new ConcurrentQueue<string>();
    var came = new AutoResetEvent(false);
    new Thread(() => {
      string line;
      for (; (line = Console.In.ReadLine()) != null; came.Set()) lines.Enqueue(line);
      Environment.Exit(0);
    }).Start();
    var any = new[] { came.SafeWaitHandle.DangerousGetHandle() };
    Console.Error.WriteLine("ready");
    // It has next to nothing to do, but must not be late.
    Thread.CurrentThread.Priority = ThreadPriority.Highest;
    for (;; MsgWaitForMultipleObjectsEx(1, any, 15, 0x4FF, 4)) {
      Message message;
      string line;
      // A click comes before what it leads to, and before what somebody asks about that.
      while (PeekMessage(out message, NONE, 0, 0, 1)) {
        if (message.what == INPUT && IsPress(message.two)) front.Clicked();
        DispatchMessage(ref message);
      }
      front.Look();
      while (lines.TryDequeue(out line)) front.Hear(line);
      front.Sink();
      front.List();
    }
  }
}
'@
[Front]::Watch()
