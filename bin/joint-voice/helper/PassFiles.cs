// When Pass runs. With joint voice: always. After it, for whatever reason it ended: nobody is muted any more, and the real microphone is only open while a program still records from the virtual one.
// "follow": programs that take the microphone Windows gives them at once. They get the virtual one with joint voice and their own back after it. "keep": programs that take it only when a call starts. If the user lets this start with Windows (file "microphone-stays"), they keep the virtual one, because joint voice is mostly turned on during a call, and this goes on waiting. Otherwise they get their own back after joint voice, and this ends once that is done.
// Which microphone each program had is written to "microphone-before" before it is changed, so a program gets back what the user chose for it, even if that was the virtual one. When Windows shuts down or the user signs out, all of them get it back, because nothing would pass the sound on after that.
using System; using System.Collections.Generic; using System.IO; using System.Diagnostics; using System.Runtime.InteropServices; using System.Threading;
public static class PassFiles {
  [DllImport("kernel32.dll")] static extern bool SetProcessShutdownParameters(int level, int flags);
  static volatile bool wanted, quit; static Process owner; static string ownerId = "";
  static bool Joint(string file) { string now; try { now = File.ReadAllText(file).Trim(); } catch (FileNotFoundException) { ownerId = ""; owner = null; return false; } catch (IOException) { return owner != null && !owner.HasExited; } // being written
    if (now != ownerId) { ownerId = now; owner = null; try { owner = Process.GetProcessById(int.Parse(now.Split(' ')[0])); var h = owner.Handle; } catch { owner = null; } } // the handle keeps the process id from being given to another program
    return owner != null && !owner.HasExited; }
  static string NameOf(int pid) { try { using (var p = Process.GetProcessById(pid)) return p.ProcessName; } catch { return ""; } }
  static string One(string[] list, string name) { foreach (var a in list) if (string.Equals(a, name, StringComparison.OrdinalIgnoreCase)) return a; return null; }
  public static int Go(string from, string to, string folder, string[] apps, string[] follow, string[] keep) {
    string mute = Path.Combine(folder, "microphone-muted"), state = Path.Combine(folder, "microphone-state"), who = Path.Combine(folder, "microphone-for"), stays = Path.Combine(folder, "microphone-stays"); Before.Load(Path.Combine(folder, "microphone-before")); string not = ""; int me = Process.GetCurrentProcess().Id;
    Action<string> tell = delegate(string t) { try { File.WriteAllText(state + ".new", t + " " + me + " " + DateTimeOffset.UtcNow.ToUnixTimeMilliseconds() + " " + not); File.Delete(state); File.Move(state + ".new", state); } catch (IOException) {} catch (UnauthorizedAccessException) {} };
    bool sound = false; Pass.Muted = delegate { return owner != null && File.Exists(mute); }; Pass.Told = delegate(bool off) { sound = true; tell(off ? "muted" : "on"); };
    Action back = delegate { try { string cable = Mics.Of(to); foreach (var l in new[] { follow, keep }) foreach (var a in l) Before.Back(a, cable); } catch (Exception x) { Console.WriteLine("back: " + x.Message); } };
    SetProcessShutdownParameters(0x3FF, 0); // asked before the programs themselves are ended
    var ask = new Thread(delegate() { Microsoft.Win32.SystemEvents.SessionEnding += delegate { quit = true; Pass.End = true; back(); }; }); ask.SetApartmentState(ApartmentState.MTA); ask.Start(); ask.Join(); // from such a thread it gets a message loop of its own; PowerShell's main thread has none
    wanted = Joint(who); var there = new ManualResetEvent(false);
    var watch = new Thread(delegate() {
      var on = new HashSet<string>(StringComparer.OrdinalIgnoreCase); var given = new HashSet<int>(); bool before = false, first = true, had = false; int quiet = 0, n = 0; string cable = null;
      while (!quit) { try {
        bool joint = Joint(who), stay = File.Exists(stays), all = n++ % 8 == 0 || joint != before || sound != had; had = sound; /* everything only now and then: that costs much more than one look at the virtual one */ if (all) cable = Mics.Of(to); var uses = Mics.Uses(all ? null : cable); bool listened = false;
        if (joint && !before) { given.Clear(); quiet = 0; } if (!joint && (before || first)) { File.Delete(mute); foreach (var a in follow) on.Add(a); foreach (var a in keep) on.Add(a); } /* set back below, also if an earlier run couldn't */ before = joint; first = false;
        if (all && (joint ? sound : stay)) foreach (var a in keep) { on.Add(a); foreach (var p in Process.GetProcessesByName(a)) using (p) if (!given.Contains(p.Id) && Before.Lend(a, p.Id, cable)) given.Add(p.Id); } string others = "";
        foreach (var u in uses) { if (!u.Active || u.Pid == me) continue; var a = One(apps, NameOf(u.Pid)); if (u.Device == cable) { listened = true; if (a != null) on.Add(a); } else if (a != null) { if (joint && u.Device != cable && others.IndexOf(a) < 0) others += (others == "" ? "" : ",") + a; if (!(joint && One(follow, a) != null) && One(keep, a) == null && !Before.Has(a)) on.Remove(a); }
          if (joint && sound && a != null && One(follow, a) != null && u.Device != cable && !given.Contains(u.Pid) && Before.Lend(a, u.Pid, cable)) given.Add(u.Pid); }
        if (all) not = others; if (all && !joint) foreach (var l in stay ? new[] { follow } : new[] { follow, keep }) foreach (var a in l) if (Before.Back(a, cable)) { if (l == keep) given.Clear(); if (!Listens(uses, cable, a)) on.Remove(a); }
        wanted = joint || listened; if (!wanted) { sound = false; Pass.End = true; }
        quiet = joint || on.Count > 0 || listened ? 0 : quiet + 1; if (quiet >= 10) { quit = true; Pass.End = true; } } catch (Exception x) { Console.WriteLine("watch: " + x.Message); } there.Set(); Thread.Sleep(400); } });
    watch.IsBackground = true; watch.Start(); there.WaitOne(5000); long said = 0;
    while (!quit) {
      if (!wanted) { if (Environment.TickCount - said > 2000 || said == 0) { tell("waiting"); said = Environment.TickCount; } Thread.Sleep(100); continue; } said = 0;
      Pass.End = false; if (!wanted || quit) continue; try { Pass.Run(from, to, null); } catch (Exception x) { sound = false; tell("failed"); Console.WriteLine(x.Message); for (int i = 0; i < 20 && !quit; i++) Thread.Sleep(100); } }
    File.Delete(state); return 0; }
  static bool Listens(List<MicUse> uses, string cable, string app) { foreach (var u in uses) if (u.Active && u.Device == cable && string.Equals(NameOf(u.Pid), app, StringComparison.OrdinalIgnoreCase)) return true; return false; }
}
// The microphone each program had before it got the virtual one, one line for each: name, then one for each of Windows' three uses (console, multimedia, communications); empty means Windows' own default.
public static class Before {
  static string file; static readonly Dictionary<string, string[]> had = new Dictionary<string, string[]>(StringComparer.OrdinalIgnoreCase);
  public static void Load(string path) { lock (had) { file = path; had.Clear(); if (File.Exists(path)) foreach (var l in File.ReadAllLines(path)) { var t = l.Split('\t'); if (t.Length == 4) had[t[0]] = new[] { t[1], t[2], t[3] }; } } }
  static void Save() { var l = new List<string>(); foreach (var h in had) l.Add(h.Key + "\t" + string.Join("\t", h.Value)); File.WriteAllLines(file + ".new", l.ToArray()); if (File.Exists(file)) File.Replace(file + ".new", file, null); else File.Move(file + ".new", file); }
  // What Windows is asked, so that the tests can answer instead.
  public static Func<int, string[]> Read = Mics.Roles; public static Action<int, int, string> Write = Mics.Set; public static Func<string, bool> There = Mics.There; public static Func<string, int[]> Running = Pids;
  static int[] Pids(string app) { var l = new List<int>(); foreach (var p in Process.GetProcessesByName(app)) using (p) l.Add(p.Id); return l.ToArray(); }
  public static bool Has(string app) { lock (had) return had.ContainsKey(app); }
  /** False: not done, and nothing was changed that isn't written down. Most programs have one process for sound and many without; those without are not touched. */
  public static bool Lend(string app, int pid, string cable) { lock (had) { try {
    var now = Read(pid); if (now == null) return false;
    if (!had.ContainsKey(app)) { had[app] = now; try { Save(); } catch { had.Remove(app); throw; } }
    for (int r = 0; r < 3; r++) Write(pid, r, Mics.Full(cable)); return true; } catch (Exception x) { Console.WriteLine("lend: " + x.Message); return false; } } }
  /** True when nothing is left to give back. The choice outlives the program, and it can only be read and changed while its process for sound runs. What the user has changed in the meantime stays. The note goes only when Windows has confirmed each of the three. */
  public static bool Back(string app, string cable) { lock (had) {
    string[] own; if (!had.TryGetValue(app, out own)) return true; string lent = Mics.Full(cable); int seen = 0; bool done = true;
    foreach (var pid in Running(app)) try { var now = Read(pid); if (now == null) continue; seen++;
      for (int r = 0; r < 3; r++) if (Same(now[r], lent) && !Same(own[r], lent) && !One(pid, r, own[r]) && !(own[r] != "" && !There(own[r]) && One(pid, r, ""))) done = false; } catch (Exception x) { done = false; Console.WriteLine("back: " + x.Message); }
    if (!done || seen == 0) return false; had.Remove(app); try { Save(); } catch { had[app] = own; return false; } return true; } }
  static bool One(int pid, int role, string full) { try { Write(pid, role, full); } catch (Exception x) { Console.WriteLine("back: " + x.Message); return false; } var now = Read(pid); return now != null && Same(now[role], full); }
  static bool Same(string a, string b) { return string.Equals(a, b, StringComparison.OrdinalIgnoreCase); }
}
public class MicUse { public string Device; public int Pid; public bool Active; }
// Which program records from which microphone, and the one Windows gives to a program. That is the "volume mixer" page of the Windows settings; programs reach it as EarTrumpet does, because Windows documents no way.
public static class Mics {
  
  [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IE { [PreserveSig] int Enum(int f, int m, out IC c); }
  [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IC { [PreserveSig] int GetCount(out int n); [PreserveSig] int Item(int i, out ID d); }
  [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ID { [PreserveSig] int Activate(ref Guid id, int ctx, IntPtr p, [MarshalAs(UnmanagedType.IUnknown)] out object o); [PreserveSig] int OpenPropertyStore(int a, out IP p); [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); }
  [StructLayout(LayoutKind.Sequential)] struct PK { public Guid f; public int p; } [StructLayout(LayoutKind.Sequential)] struct PV { public short t; short a, b, c; public IntPtr p; IntPtr q; }
  [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IP { [PreserveSig] int a(out int n); [PreserveSig] int b(int i, out PK k); [PreserveSig] int GetValue(ref PK k, out PV v); }
  [ComImport, Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IMan { [PreserveSig] int a(); [PreserveSig] int b(); [PreserveSig] int GetSessionEnumerator(out ISess s); }
  [ComImport, Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ISess { [PreserveSig] int GetCount(out int n); [PreserveSig] int GetSession(int i, [MarshalAs(UnmanagedType.IUnknown)] out object s); }
  [ComImport, Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ICtl { [PreserveSig] int GetState(out int s); [PreserveSig] int a1(); [PreserveSig] int a2(); [PreserveSig] int a3(); [PreserveSig] int a4(); [PreserveSig] int a5(); [PreserveSig] int a6(); [PreserveSig] int a7(); [PreserveSig] int a8(); [PreserveSig] int b1(); [PreserveSig] int b2(); [PreserveSig] int GetProcessId(out uint p); }
  [Guid("ab3d4648-e242-459f-b02f-541c70306324"), InterfaceType(ComInterfaceType.InterfaceIsIInspectable)] interface IPolicy { int m1(); int m2(); int m3(); int m4(); int m5(); int m6(); int m7(); int m8(); int m9(); int m10(); int m11(); int m12(); int m13(); int m14(); int m15(); int m16(); int m17(); int m18(); int m19();
    [PreserveSig] int Set(uint pid, int flow, int role, IntPtr id); [PreserveSig] int Get(uint pid, int flow, int role, [Out, MarshalAs(UnmanagedType.HString)] out string id); }
  [DllImport("combase.dll", PreserveSig = false)] static extern void RoGetActivationFactory([MarshalAs(UnmanagedType.HString)] string c, [In] ref Guid iid, [Out, MarshalAs(UnmanagedType.IInspectable)] out object f);
  [DllImport("combase.dll", PreserveSig = false)] static extern void WindowsCreateString([MarshalAs(UnmanagedType.LPWStr)] string s, uint n, out IntPtr h); [DllImport("combase.dll")] static extern int WindowsDeleteString(IntPtr h);
  static IPolicy P() { var g = typeof(IPolicy).GUID; object o; RoGetActivationFactory("Windows.Media.Internal.AudioPolicyConfig", ref g, out o); return (IPolicy)o; }
  static List<ID> All(int flow, int states = 1) { IC c; int n; ((IE)(object)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")))).Enum(flow, states, out c); c.GetCount(out n); var l = new List<ID>(); for (int i = 0; i < n; i++) { ID d; c.Item(i, out d); l.Add(d); } return l; }
  static string Name(ID d) { IP p; PV v; d.OpenPropertyStore(0, out p); var k = new PK { f = new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"), p = 14 }; p.GetValue(ref k, out v); return Marshal.PtrToStringUni(v.p) ?? ""; }
  static string Device(string name) { int i = name.IndexOf('('); return i < 0 ? name : name.Substring(i); }
  public static string Full(string id) { return @"\\?\SWD#MMDEVAPI#" + id + "#{2eef81be-33fa-4800-9670-1cd474972c3f}"; }
  /** The microphone side that belongs to this speaker side: "CABLE Input (VB-Audio Virtual Cable)" and "CABLE Output (VB-Audio Virtual Cable)". */
  public static string Of(string speaker) { foreach (var s in All(0)) { var name = Name(s); if (!name.StartsWith(speaker, StringComparison.OrdinalIgnoreCase)) continue; foreach (var m in All(1)) if (Device(Name(m)) == Device(name)) { string id; m.GetId(out id); return id; } } throw new Exception("no microphone side found for " + speaker); }
  /** of one microphone, or null: of all */
  public static List<MicUse> Uses(string only = null) { var l = new List<MicUse>(); foreach (var d in All(1)) { string s; d.GetId(out s); if (only != null && s != only) continue; var g = typeof(IMan).GUID; object o; ISess e; int n; if (d.Activate(ref g, 23, IntPtr.Zero, out o) != 0 || ((IMan)o).GetSessionEnumerator(out e) != 0) continue; e.GetCount(out n); for (int i = 0; i < n; i++) { object x; int st; uint p; e.GetSession(i, out x); ((ICtl)x).GetState(out st); ((ICtl)x).GetProcessId(out p); l.Add(new MicUse { Device = s, Pid = (int)p, Active = st == 1 }); } } return l; }
  /** For Windows' three uses; "": its own default. Null: Windows knows no sound of this process. Any other answer is an error, never "none". */
  public static string[] Roles(int pid) { var l = new string[3]; for (int r = 0; r < 3; r++) { string s; int hr = P().Get((uint)pid, 1, r, out s); if (hr == unchecked((int)0x80070057)) return null; Marshal.ThrowExceptionForHR(hr); l[r] = s ?? ""; } return l; }
  public static string Given(int pid) { var l = Roles(pid); return l == null ? "" : l[0]; }
  /** full: as Roles gives it. Empty: Windows' own default again. */
  public static void Set(int pid, int role, string full) { IntPtr h = IntPtr.Zero; if (full != "") WindowsCreateString(full, (uint)full.Length, out h); try { Marshal.ThrowExceptionForHR(P().Set((uint)pid, 1, role, h)); } finally { if (h != IntPtr.Zero) WindowsDeleteString(h); } }
  /** Also when it is unplugged or switched off. */
  public static bool There(string full) { foreach (var d in All(1, 15)) { string id; Marshal.ThrowExceptionForHR(d.GetId(out id)); if (string.Equals(Full(id), full, StringComparison.OrdinalIgnoreCase)) return true; } return false; }
  public static void Give(int pid, string id) { for (int role = 0; role < 3; role++) Set(pid, role, id == null ? "" : Full(id)); }
}
