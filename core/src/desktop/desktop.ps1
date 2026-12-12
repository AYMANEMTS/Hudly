# The assistant's hands on the Windows desktop. One long-running PowerShell process (started by
# desktop.ts) so the helper below compiles once, and so the numbered elements from the last
# read stay valid for the next click or type.
#
# It uses Windows' native UI Automation (the COM API that screen readers and Inspect.exe use).
# The older .NET System.Windows.Automation wrapper misreads classic Win32 controls (Notepad's
# text box shows up as an empty "Pane"), so it is not used.
#
# Protocol: one request per line on stdin: "<id> <base64 UTF-8 PowerShell code>".
# One answer per line on stdout:          "<id> <base64 UTF-8 text output>".

$ErrorActionPreference = 'Stop'
[Console]::InputEncoding = [Text.Encoding]::UTF8

Add-Type -ReferencedAssemblies System.Windows.Forms, System.Drawing -TypeDefinition @"
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

// Only the vtable slots we call are typed; the others are placeholders so the order is right.
[ComImport, Guid("30cbe57d-d9d0-452a-ab13-7ac5ac4825ee"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomation {
  void _CompareElements(); void _CompareRuntimeIds();
  IUIAutomationElement GetRootElement();
  IUIAutomationElement ElementFromHandle(IntPtr hwnd);
  void _ElementFromPoint(); void _GetFocusedElement(); void _GetRootElementBuildCache(); void _ElementFromHandleBuildCache();
  void _ElementFromPointBuildCache(); void _GetFocusedElementBuildCache(); void _CreateTreeWalker(); void _ControlViewWalker();
  void _ContentViewWalker(); void _RawViewWalker(); void _RawViewCondition(); void _ControlViewCondition();
  void _ContentViewCondition(); void _CreateCacheRequest();
  IUIAutomationCondition CreateTrueCondition();
  void _CreateFalseCondition();
  IUIAutomationCondition CreatePropertyCondition(int propertyId, [MarshalAs(UnmanagedType.Struct)] object value);
  void _CreatePropertyConditionEx(); void _CreateAndCondition(); void _CreateAndConditionFromArray(); void _CreateAndConditionFromNativeArray();
  IUIAutomationCondition CreateOrCondition(IUIAutomationCondition a, IUIAutomationCondition b);
}

[ComImport, Guid("d22108aa-8ac5-49a5-837b-37bbb3d7591e"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationElement {
  void SetFocus();
  void _GetRuntimeId(); void _FindFirst();
  IUIAutomationElementArray FindAll(int scope, IUIAutomationCondition condition);
  void _FindFirstBuildCache(); void _FindAllBuildCache(); void _BuildUpdatedCache();
  [return: MarshalAs(UnmanagedType.Struct)] object GetCurrentPropertyValue(int propertyId);
  void _GetCurrentPropertyValueEx(); void _GetCachedPropertyValue(); void _GetCachedPropertyValueEx();
  void _GetCurrentPatternAs(); void _GetCachedPatternAs();
  [return: MarshalAs(UnmanagedType.IUnknown)] object GetCurrentPattern(int patternId);
}

[ComImport, Guid("14314595-b4bc-4055-95f2-58f2e42c9855"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationElementArray {
  int Length { get; }
  IUIAutomationElement GetElement(int index);
}

[ComImport, Guid("352ffba8-0973-437c-a61f-f64cafd81df9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationCondition { }

[ComImport, Guid("fb377fbe-8ea6-46d5-9c73-6499642d3059"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationInvokePattern { void Invoke(); }

[ComImport, Guid("a94cd8b1-0844-4cd6-9d2d-640537ab39e9"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationValuePattern { void SetValue([MarshalAs(UnmanagedType.BStr)] string value); }

[ComImport, Guid("94cf8058-9b8d-4ab9-8bfd-4cd0a33c8c70"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationTogglePattern { void Toggle(); }

[ComImport, Guid("a8efa66a-0fda-421a-9194-38021f3578ea"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationSelectionItemPattern { void Select(); }

[ComImport, Guid("619be086-1f4e-4ee4-bafa-210128738730"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
public interface IUIAutomationExpandCollapsePattern { void Expand(); }

public static class Hudly {
  [DllImport("user32.dll")] static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool BringWindowToTop(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, IntPtr pid);
  [DllImport("user32.dll", EntryPoint = "GetWindowThreadProcessId")] static extern uint GetWindowThreadProcessId2(IntPtr h, out uint pid);
  [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
  [DllImport("user32.dll")] static extern bool AttachThreadInput(uint a, uint b, bool attach);
  [DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] static extern void mouse_event(uint f, uint dx, uint dy, uint d, UIntPtr e);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindow(string cls, string title);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out RECT r);
  [StructLayout(LayoutKind.Sequential)] struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] static extern bool PrintWindow(IntPtr h, IntPtr hdc, uint flags);
  [DllImport("dwmapi.dll")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out RECT r, int size);
  [DllImport("dwmapi.dll", EntryPoint = "DwmGetWindowAttribute")] static extern int DwmGetWindowAttribute(IntPtr h, int attr, out int v, int size);
  [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr h);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] static extern int GetWindowLong(IntPtr h, int index);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int max);
  [DllImport("user32.dll")] static extern uint GetClipboardSequenceNumber();
  [DllImport("user32.dll")] static extern bool OpenClipboard(IntPtr owner);
  [DllImport("user32.dll")] static extern bool CloseClipboard();
  [DllImport("user32.dll")] static extern bool EmptyClipboard();
  [DllImport("user32.dll")] static extern uint EnumClipboardFormats(uint f);
  [DllImport("user32.dll")] static extern IntPtr GetClipboardData(uint f);
  [DllImport("user32.dll")] static extern IntPtr SetClipboardData(uint f, IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalAlloc(uint flags, UIntPtr size);
  [DllImport("kernel32.dll")] static extern IntPtr GlobalLock(IntPtr h);
  [DllImport("kernel32.dll")] static extern bool GlobalUnlock(IntPtr h);
  [DllImport("kernel32.dll")] static extern UIntPtr GlobalSize(IntPtr h);
  [DllImport("user32.dll")] static extern short GetAsyncKeyState(int vk);
  [DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint flags, UIntPtr extra);

  const int Children = 2, Descendants = 4;
  const int P_Rect = 30001, P_Pid = 30002, P_Type = 30003, P_Name = 30005, P_Enabled = 30010, P_Password = 30019,
    P_Hwnd = 30020, P_Offscreen = 30022, P_Value = 30045, P_ReadOnly = 30046, P_Selected = 30079, P_Toggle = 30086;
  const int T_Text = 50020, T_Window = 50032;

  static readonly Dictionary<int, string> Kinds = new Dictionary<int, string> {
    {50000, "button"}, {50031, "splitbutton"}, {50004, "edit"}, {50030, "document"}, {50011, "menuitem"},
    {50007, "listitem"}, {50019, "tab"}, {50002, "checkbox"}, {50013, "radio"}, {50003, "combobox"},
    {50005, "link"}, {50024, "treeitem"}, {50029, "dataitem"}, {50015, "slider"}, {50016, "spinner"}
  };

  static IUIAutomation uia;
  static List<IUIAutomationElement> wins = new List<IUIAutomationElement>();
  static List<IUIAutomationElement> els = new List<IUIAutomationElement>();
  static IntPtr win = IntPtr.Zero;

  public static void Init() {
    // Physical pixels everywhere, so element rectangles and the mouse agree on scaled screens.
    SetProcessDPIAware();
    uia = (IUIAutomation)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("ff48dba4-60ef-4201-aa87-54103eef594e")));
  }

  static object Prop(IUIAutomationElement e, int id) { try { return e.GetCurrentPropertyValue(id); } catch { return null; } }
  static string Str(IUIAutomationElement e, int id) { object o = Prop(e, id); return o == null ? "" : o.ToString(); }
  static bool Bool(IUIAutomationElement e, int id) { object o = Prop(e, id); return o is bool && (bool)o; }
  static int Int(IUIAutomationElement e, int id) { object o = Prop(e, id); return o is int ? (int)o : 0; }

  static string Clean(string s, int max) {
    if (string.IsNullOrEmpty(s)) return "";
    string t = Regex.Replace(s, @"\s+", " ").Trim();
    return t.Length > max ? t.Substring(0, max) + "..." : t;
  }

  static string App(int pid) { try { return Process.GetProcessById(pid).ProcessName; } catch { return "?"; } }

  // ---- windows ----
  public static string ListWindows() {
    wins.Clear();
    var sb = new StringBuilder();
    var arr = uia.GetRootElement().FindAll(Children, uia.CreatePropertyCondition(P_Type, T_Window));
    for (int i = 0; i < arr.Length; i++) {
      var w = arr.GetElement(i);
      string name = Clean(Str(w, P_Name), 100);
      IntPtr h = new IntPtr(Int(w, P_Hwnd));
      if (name == "" || name == "Hudly" || h == IntPtr.Zero || !IsWindowVisible(h)) continue;
      wins.Add(w);
      sb.AppendLine("[" + wins.Count + "] " + App(Int(w, P_Pid)) + " - " + name + (IsIconic(h) ? " (minimized)" : ""));
    }
    return sb.Length == 0 ? "No open windows." : sb.ToString().TrimEnd();
  }

  // A window by number (from the last list), by title or app text, or the current / top one when empty.
  static IntPtr Resolve(string which) {
    which = (which ?? "").Trim();
    if (which == "") {
      if (win != IntPtr.Zero && IsWindow(win)) return win;
      ListWindows();
      foreach (var w in wins) { IntPtr h = new IntPtr(Int(w, P_Hwnd)); if (!IsIconic(h)) return h; }
      throw new Exception("No window to use. Call desktop_windows.");
    }
    int n;
    if (int.TryParse(which, out n)) {
      if (wins.Count == 0) ListWindows();
      if (n < 1 || n > wins.Count) throw new Exception("No window [" + which + "]. Call desktop_windows.");
      return new IntPtr(Int(wins[n - 1], P_Hwnd));
    }
    ListWindows();
    foreach (var w in wins) {
      if (Str(w, P_Name).IndexOf(which, StringComparison.OrdinalIgnoreCase) >= 0 ||
          App(Int(w, P_Pid)).IndexOf(which, StringComparison.OrdinalIgnoreCase) >= 0) return new IntPtr(Int(w, P_Hwnd));
    }
    throw new Exception("No window matches '" + which + "'. Call desktop_windows.");
  }

  // Windows only lets the foreground app hand over the foreground; attaching to its input
  // queue for a moment makes the switch allowed (no fake key presses that could open menus).
  static void Focus(IntPtr h) {
    if (IsIconic(h)) ShowWindow(h, 9);
    IntPtr fg = GetForegroundWindow();
    if (fg == h) return;
    uint me = GetCurrentThreadId(), other = GetWindowThreadProcessId(fg, IntPtr.Zero);
    if (other != me) AttachThreadInput(me, other, true);
    BringWindowToTop(h);
    SetForegroundWindow(h);
    if (other != me) AttachThreadInput(me, other, false);
    Thread.Sleep(250);
  }

  public static string FocusWindow(string which) { win = Resolve(which); Focus(win); return "Focused."; }

  // ---- reading ----
  public static string Read(string which) {
    win = Resolve(which);
    var w = uia.ElementFromHandle(win);
    els.Clear();
    IUIAutomationCondition any = null;
    foreach (int t in Kinds.Keys) {
      var c = uia.CreatePropertyCondition(P_Type, t);
      any = any == null ? c : uia.CreateOrCondition(any, c);
    }
    var lines = new StringBuilder();
    int more = 0;
    var arr = w.FindAll(Descendants, any);
    for (int i = 0; i < arr.Length; i++) {
      var e = arr.GetElement(i);
      if (Bool(e, P_Offscreen)) continue;
      if (els.Count >= 150) { more++; continue; }
      string kind = Kinds[Int(e, P_Type)];
      string name = Clean(Str(e, P_Name), 80);
      string extra = "";
      if (kind == "edit" || kind == "document" || kind == "combobox") {
        if (Bool(e, P_Password)) extra = " = \"(password)\"";
        else { string v = Clean(Str(e, P_Value), 300); if (v != "") extra = " = \"" + v + "\""; }
      }
      if (kind == "checkbox") { object t = Prop(e, P_Toggle); if (t is int) extra = (int)t == 1 ? " [on]" : " [off]"; }
      if ((kind == "radio" || kind == "listitem" || kind == "tab") && Bool(e, P_Selected)) extra += " [selected]";
      if (name == "" && extra == "" && kind != "edit" && kind != "document") continue;
      if (!Bool(e, P_Enabled)) extra += " (disabled)";
      els.Add(e);
      lines.AppendLine("[" + els.Count + "] " + kind + " \"" + name + "\"" + extra);
    }
    // Plain text labels give the context (messages, values, headings).
    var text = new StringBuilder();
    var labels = w.FindAll(Descendants, uia.CreatePropertyCondition(P_Type, T_Text));
    for (int i = 0; i < labels.Length; i++) {
      var t = labels.GetElement(i);
      if (Bool(t, P_Offscreen)) continue;
      string s = Clean(Str(t, P_Name), 300);
      if (s == "") continue;
      if (text.Length + s.Length > 2500) { text.AppendLine("... (text cut)"); break; }
      text.AppendLine(s);
    }
    var o = new StringBuilder();
    o.AppendLine("Window: " + App(Int(w, P_Pid)) + " - " + Clean(Str(w, P_Name), 120));
    o.AppendLine();
    o.AppendLine("Text:");
    o.AppendLine(text.Length > 0 ? text.ToString().TrimEnd() : "(no text labels)");
    o.AppendLine();
    o.AppendLine("Elements (use the number with desktop_click / desktop_type):");
    o.AppendLine(lines.Length > 0 ? lines.ToString().TrimEnd() : "(none found: this app does not expose its controls; use desktop_keys)");
    if (more > 0) o.AppendLine("... " + more + " more elements not listed.");
    return o.ToString().TrimEnd();
  }

  static IUIAutomationElement Get(int n) {
    if (n < 1 || n > els.Count) throw new Exception("No element [" + n + "]. Call desktop_read to get fresh numbers.");
    return els[n - 1];
  }

  public static string Describe(int n) {
    var e = Get(n);
    return Kinds[Int(e, P_Type)] + "|" + Clean(Str(e, P_Name), 80) + "|" + Bool(e, P_Password);
  }

  // ---- acting ----
  // True when (x, y) is under the assistant's own always-on-top window: a real click there would hit it.
  static bool UnderOverlay(int x, int y) {
    IntPtr o = FindWindow(null, "Hudly");
    RECT r;
    return o != IntPtr.Zero && IsWindowVisible(o) && GetWindowRect(o, out r) && x >= r.Left && x < r.Right && y >= r.Top && y < r.Bottom;
  }

  static bool ByPattern(IUIAutomationElement e) {
    try { var p = e.GetCurrentPattern(10000) as IUIAutomationInvokePattern; if (p != null) { p.Invoke(); return true; } } catch { }
    try { var p = e.GetCurrentPattern(10015) as IUIAutomationTogglePattern; if (p != null) { p.Toggle(); return true; } } catch { }
    try { var p = e.GetCurrentPattern(10010) as IUIAutomationSelectionItemPattern; if (p != null) { p.Select(); return true; } } catch { }
    try { var p = e.GetCurrentPattern(10005) as IUIAutomationExpandCollapsePattern; if (p != null) { p.Expand(); return true; } } catch { }
    return false;
  }

  public static string Click(int n, bool right, bool dbl) {
    var e = Get(n);
    Focus(win);
    var r = Prop(e, P_Rect) as double[];
    // A real mouse click behaves exactly like the user's; patterns are the fallback when the
    // element has no position or the assistant's window covers it.
    if (r != null && r.Length == 4 && r[2] > 0 && r[3] > 0) {
      int x = (int)(r[0] + r[2] / 2), y = (int)(r[1] + r[3] / 2);
      if (!UnderOverlay(x, y)) {
        SetCursorPos(x, y);
        uint down = right ? 0x0008u : 0x0002u, up = right ? 0x0010u : 0x0004u;
        for (int i = 0; i < (dbl ? 2 : 1); i++) { mouse_event(down, 0, 0, 0, UIntPtr.Zero); mouse_event(up, 0, 0, 0, UIntPtr.Zero); }
        Thread.Sleep(500);
        return "Clicked [" + n + "].";
      }
    }
    if (right || dbl || !ByPattern(e)) throw new Exception("Could not click [" + n + "]: it is not visible on screen.");
    Thread.Sleep(500);
    return "Clicked [" + n + "].";
  }

  // SendKeys treats + ^ % ~ ( ) { } [ ] as commands; wrap them so they type as text.
  static string Escape(string s) {
    return Regex.Replace(s, @"[+^%~(){}\[\]]", "{$0}").Replace("\r\n", "\n").Replace("\n", "{ENTER}");
  }

  public static string TypeText(int n, string text, bool clear, bool submit) {
    if (n > 0) {
      var e = Get(n);
      if (Bool(e, P_Password)) return "PASSWORD FIELD: not typed. Ask the user to type it.";
      Focus(win);
      bool done = false;
      // Set the value directly when the field allows it: exact, and nothing else is touched.
      // Adding = old text + new text (Windows line breaks, as Win32 edit boxes expect).
      if (!Bool(e, P_ReadOnly)) {
        try {
          var p = e.GetCurrentPattern(10002) as IUIAutomationValuePattern;
          if (p != null) {
            string value = clear ? text : Str(e, P_Value) + text;
            p.SetValue(value.Replace("\r\n", "\n").Replace("\n", "\r\n"));
            done = true;
          }
        } catch { }
      }
      try { e.SetFocus(); } catch { }
      Thread.Sleep(150);
      if (done) SendKeys.SendWait("^{END}");
      else {
        // Replace: select all first. Add: go to the very end, so nothing already there is touched.
        SendKeys.SendWait(clear ? "^a" : "^{END}");
        SendKeys.SendWait(Escape(text));
      }
    } else {
      win = Resolve("");
      Focus(win);
      SendKeys.SendWait(clear ? "^a" : "^{END}");
      SendKeys.SendWait(Escape(text));
    }
    if (submit) SendKeys.SendWait("{ENTER}");
    Thread.Sleep(300);
    return submit ? "Typed and pressed Enter." : "Typed.";
  }

  // ---- seeing ----
  // A picture of one window (default: the top window that is not Hudly) or of the whole screen
  // under the mouse, shrunk to maxSide and saved as JPEG. Answer: "OK <what>" then the base64.
  // Hudly's own window is excluded from captures by the app (SetWindowDisplayAffinity).
  // The window the user sees on top, Hudly aside: walk the real z-order (UI Automation's list is
  // not in that order) and skip hidden, cloaked (other desktops, Store app ghosts), tool and tiny windows.
  static IntPtr TopWindow() {
    for (IntPtr h = GetTopWindow(IntPtr.Zero); h != IntPtr.Zero; h = GetWindow(h, 2)) {
      if (!IsWindowVisible(h) || IsIconic(h)) continue;
      int cloaked;
      if (DwmGetWindowAttribute(h, 14, out cloaked, 4) == 0 && cloaked != 0) continue;
      if ((GetWindowLong(h, -20) & 0x80) != 0) continue; // WS_EX_TOOLWINDOW
      var title = new StringBuilder(300);
      GetWindowText(h, title, 300);
      string t = title.ToString();
      if (t == "" || t == "Hudly" || t == "Program Manager") continue;
      RECT r;
      GetWindowRect(h, out r);
      if (r.Right - r.Left < 120 || r.Bottom - r.Top < 80) continue;
      return h;
    }
    return IntPtr.Zero;
  }

  public static string Capture(string which, int maxSide) {
    Bitmap shot;
    string what;
    if (which == "screen") {
      Rectangle s = Screen.FromPoint(Cursor.Position).Bounds;
      shot = new Bitmap(s.Width, s.Height);
      using (Graphics g = Graphics.FromImage(shot)) g.CopyFromScreen(s.Left, s.Top, 0, 0, s.Size);
      what = "the whole screen";
    } else {
      IntPtr h;
      if ((which ?? "").Trim() == "") {
        h = TopWindow();
        if (h == IntPtr.Zero) throw new Exception("No open window to look at.");
      } else h = Resolve(which);
      if (IsIconic(h)) throw new Exception("That window is minimized.");
      RECT r;
      GetWindowRect(h, out r);
      int width = r.Right - r.Left, height = r.Bottom - r.Top;
      if (width < 2 || height < 2) throw new Exception("That window has no size.");
      Bitmap full = new Bitmap(width, height);
      using (Graphics g = Graphics.FromImage(full)) {
        IntPtr dc = g.GetHdc();
        // PW_RENDERFULLCONTENT: draws the window even when another one covers it (Chrome, WinUI too).
        bool ok = PrintWindow(h, dc, 2);
        g.ReleaseHdc(dc);
        if (!ok) g.CopyFromScreen(r.Left, r.Top, 0, 0, new Size(width, height));
      }
      // Drop the invisible resize border Windows 10 adds around windows.
      RECT vis;
      shot = full;
      if (DwmGetWindowAttribute(h, 9, out vis, Marshal.SizeOf(typeof(RECT))) == 0) {
        var crop = Rectangle.Intersect(new Rectangle(vis.Left - r.Left, vis.Top - r.Top, vis.Right - vis.Left, vis.Bottom - vis.Top),
          new Rectangle(0, 0, width, height));
        if (crop.Width > 1 && crop.Height > 1 && (crop.Width < width || crop.Height < height)) {
          shot = full.Clone(crop, full.PixelFormat);
          full.Dispose();
        }
      }
      var title = new StringBuilder(300);
      GetWindowText(h, title, 300);
      uint pid;
      GetWindowThreadProcessId2(h, out pid);
      what = App((int)pid) + " - " + Clean(title.ToString(), 100);
    }
    try {
      double scale = Math.Min(1.0, (double)maxSide / Math.Max(shot.Width, shot.Height));
      int w2 = Math.Max(1, (int)(shot.Width * scale)), h2 = Math.Max(1, (int)(shot.Height * scale));
      using (var small = new Bitmap(w2, h2))
      using (var ms = new MemoryStream()) {
        using (Graphics g = Graphics.FromImage(small)) {
          g.InterpolationMode = System.Drawing.Drawing2D.InterpolationMode.HighQualityBicubic;
          g.DrawImage(shot, 0, 0, w2, h2);
        }
        var jpeg = ImageCodecInfo.GetImageEncoders().First(c => c.MimeType == "image/jpeg");
        var opts = new EncoderParameters(1);
        opts.Param[0] = new EncoderParameter(System.Drawing.Imaging.Encoder.Quality, 82L);
        small.Save(ms, jpeg, opts);
        return "OK " + what + " (" + w2 + "x" + h2 + ")\n" + Convert.ToBase64String(ms.ToArray());
      }
    } finally { shot.Dispose(); }
  }

  // ---- selected text (the selection hotkey) ----
  // Copy what is selected in the user's app, read it, then put the user's clipboard back.

  // The hotkey's own keys may still be down: Ctrl+Alt held during our Ctrl+C would be another shortcut.
  static void WaitKeysUp() {
    int[] keys = { 0x10, 0x11, 0x12, 0x5B, 0x5C };
    for (int i = 0; i < 80; i++) {
      bool down = false;
      foreach (int k in keys) if ((GetAsyncKeyState(k) & 0x8000) != 0) down = true;
      if (!down) return;
      Thread.Sleep(25);
    }
  }

  static void Chord(byte mod, byte key, bool extended) {
    uint ext = extended ? 1u : 0u;
    keybd_event(mod, 0, 0, UIntPtr.Zero);
    keybd_event(key, 0, ext, UIntPtr.Zero);
    keybd_event(key, 0, ext | 2u, UIntPtr.Zero);
    keybd_event(mod, 0, 2u, UIntPtr.Zero);
  }

  static bool ClipboardChanged(uint before, int ms) {
    for (int i = 0; i < ms / 20; i++) {
      if (GetClipboardSequenceNumber() != before) { Thread.Sleep(40); return true; }
      Thread.Sleep(20);
    }
    return false;
  }

  // The plain Win32 clipboard: .NET's (OLE) one blocks in this helper. Memory formats only; the GDI
  // handle ones (bitmap, metafile, palette) are rebuilt by Windows from the memory ones (e.g. DIB).
  static bool OpenClip() {
    for (int i = 0; i < 20; i++) { if (OpenClipboard(IntPtr.Zero)) return true; Thread.Sleep(25); }
    return false;
  }

  static bool IsHandleFormat(uint f) {
    return f == 2 || f == 3 || f == 9 || f == 14 || f == 0x80 || f == 0x82 || f == 0x83 || f == 0x8E || (f >= 0x300 && f <= 0x3FF);
  }

  // Every format the clipboard holds (text, picture, files...), so it can be put back as it was.
  static List<KeyValuePair<uint, byte[]>> SaveClipboard() {
    var items = new List<KeyValuePair<uint, byte[]>>();
    if (!OpenClip()) return null;
    try {
      uint f = 0;
      while ((f = EnumClipboardFormats(f)) != 0) {
        if (IsHandleFormat(f)) continue;
        IntPtr h = GetClipboardData(f);
        if (h == IntPtr.Zero) continue;
        IntPtr p = GlobalLock(h);
        if (p == IntPtr.Zero) continue;
        try {
          var bytes = new byte[(int)GlobalSize(h).ToUInt64()];
          Marshal.Copy(p, bytes, 0, bytes.Length);
          items.Add(new KeyValuePair<uint, byte[]>(f, bytes));
        } finally { GlobalUnlock(h); }
      }
    } finally { CloseClipboard(); }
    return items;
  }

  static void PutClipboard(List<KeyValuePair<uint, byte[]>> items) {
    if (!OpenClip()) return;
    try {
      EmptyClipboard();
      foreach (var it in items) {
        IntPtr h = GlobalAlloc(2, new UIntPtr((uint)Math.Max(it.Value.Length, 1)));
        IntPtr p = GlobalLock(h);
        Marshal.Copy(it.Value, 0, p, it.Value.Length);
        GlobalUnlock(h);
        SetClipboardData(it.Key, h); // the clipboard owns the memory from here
      }
    } finally { CloseClipboard(); }
  }

  static void RestoreClipboard(List<KeyValuePair<uint, byte[]>> saved) {
    if (saved != null) PutClipboard(saved);
  }

  static string ClipboardText() {
    if (!OpenClip()) return "";
    try {
      IntPtr h = GetClipboardData(13); // CF_UNICODETEXT
      if (h == IntPtr.Zero) return "";
      IntPtr p = GlobalLock(h);
      if (p == IntPtr.Zero) return "";
      try { return Marshal.PtrToStringUni(p); } finally { GlobalUnlock(h); }
    } finally { CloseClipboard(); }
  }

  static void SetClipboardText(string text) {
    var items = new List<KeyValuePair<uint, byte[]>>();
    items.Add(new KeyValuePair<uint, byte[]>(13, Encoding.Unicode.GetBytes(text + "\0")));
    PutClipboard(items);
  }

  // Terminals treat Ctrl+C as "stop the running program", so they only get Ctrl+Insert.
  static bool IsTerminal(IntPtr h) {
    var cls = new StringBuilder(100);
    GetClassName(h, cls, 100);
    string c = cls.ToString();
    return c == "ConsoleWindowClass" || c == "CASCADIA_HOSTING_WINDOW_CLASS" || c == "mintty" || c == "VirtualConsoleClass";
  }

  public static string Selection(long hwnd) {
    IntPtr h = new IntPtr(hwnd);
    if (h == IntPtr.Zero || !IsWindow(h)) return "OK ?";
    uint pid;
    GetWindowThreadProcessId2(h, out pid);
    string app = App((int)pid);
    WaitKeysUp();
    if (GetForegroundWindow() != h) Focus(h);
    var saved = SaveClipboard();
    uint seq = GetClipboardSequenceNumber();
    // Ctrl+Insert first: the classic copy, understood by most apps and harmless in terminals.
    Chord(0x11, 0x2D, true);
    bool copied = ClipboardChanged(seq, 400);
    if (!copied && !IsTerminal(h)) {
      seq = GetClipboardSequenceNumber();
      Chord(0x11, 0x43, false);
      copied = ClipboardChanged(seq, 600);
    }
    string text = "";
    if (copied) {
      text = ClipboardText();
      RestoreClipboard(saved);
    }
    return "OK " + app + "\n" + text;
  }

  // Puts the answer in place of the selection: clipboard, Ctrl+V, then the user's clipboard back.
  public static string Paste(long hwnd, string text) {
    IntPtr h = new IntPtr(hwnd);
    if (h == IntPtr.Zero || !IsWindow(h)) throw new Exception("closed");
    var saved = SaveClipboard();
    SetClipboardText(text);
    WaitKeysUp();
    Focus(h);
    if (IsTerminal(h)) Chord(0x10, 0x2D, true); // Shift+Insert
    else Chord(0x11, 0x56, false);
    // The app reads the clipboard after the key press; give it time before putting the old one back.
    Thread.Sleep(700);
    RestoreClipboard(saved);
    return "OK";
  }

  public static string Keys(string keys) {
    win = Resolve("");
    Focus(win);
    SendKeys.SendWait(keys);
    Thread.Sleep(400);
    return "Pressed " + keys + ".";
  }
}
"@

[Hudly]::Init()

while ($true) {
  $line = [Console]::In.ReadLine()
  if ($null -eq $line) { break }
  $sp = $line.IndexOf(' ')
  $id = $line.Substring(0, $sp)
  try {
    $code = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($line.Substring($sp + 1)))
    $out = (& ([scriptblock]::Create($code)) | Out-String).Trim()
  } catch {
    # Calls into the C# helper wrap its exception; show the helper's own message.
    $ex = $_.Exception
    while ($ex.InnerException) { $ex = $ex.InnerException }
    $out = 'Error: ' + $ex.Message
  }
  [Console]::Out.WriteLine($id + ' ' + [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes($out)))
  [Console]::Out.Flush()
}
