// Windows' own per-app mute switch, for chosen programs only. Never reads sound, never moves a volume slider.
// Every sound entry ("session") the helper silences is written down first and crossed out only once it is seen unmuted again.
using System;using System.Collections.Generic;using System.Diagnostics;using System.IO;using System.Linq;using System.Runtime.InteropServices;using System.Threading;
[ComImport,Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")] class MM{}
[Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"),InterfaceType(1)] interface IEn{ int EnumAudioEndpoints(int f,int m,out ICo c);}
[Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"),InterfaceType(1)] interface ICo{ int GetCount(out int n); int Item(int i,out IDv d);}
[Guid("D666063F-1587-4E43-81F1-B948E807363F"),InterfaceType(1)] interface IDv{ int Activate(ref Guid id,int c,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)]out object o); int b();int c(); int GetState(out int s);}
[Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"),InterfaceType(1)] interface IMg{ int a();int b(); int GetSessionEnumerator(out ISn e);}
[Guid("E2F5BB11-0570-40CA-ACDD-3AA01277DEE8"),InterfaceType(1)] interface ISn{ int GetCount(out int n); int GetSession(int i,[MarshalAs(UnmanagedType.IUnknown)]out object s);}
[Guid("bfb7ff88-7239-4fc9-8fa2-07c950be9c6d"),InterfaceType(1)] interface ICt{ int GetState(out int s);int a();int b();int c();int d();int e();int f();int g();int h(); int GetSessionIdentifier([MarshalAs(UnmanagedType.LPWStr)]out string s); int GetSessionInstanceIdentifier([MarshalAs(UnmanagedType.LPWStr)]out string s); [PreserveSig]int GetProcessId(out int p);}
[Guid("87CE5498-68D6-44E5-9215-6DA47EF883D8"),InterfaceType(1)] interface IVo{ int SetMasterVolume(float f,ref Guid c); int GetMasterVolume(out float f); int SetMute(bool m,ref Guid c); int GetMute(out bool m);}
[Guid("C02216F6-8C67-4B5B-9D00-D008E73E0064"),InterfaceType(1)] interface IMt{ int GetPeakValue(out float p);}
class Ses { public object S; public int Pid; public string Id, Sid; // Id: this one entry. Sid: the program on that speaker; Windows remembers its mute under this for the next time it starts.
  public bool Muted { get { bool m; ((IVo)S).GetMute(out m); return m; } }
  public bool Put(bool m){ var z=Guid.Empty; ((IVo)S).SetMute(m,ref z); return Muted==m; } }
class Ent { public string Key, Id, Sid; public bool Mine, HandsOff, Tried, Want, Unsure; } // Mine: silenced by this helper, or about to be, and not yet seen open again. Tried: the last change was not confirmed, so what is seen now says nothing about the user. Want: what that change was to be. Unsure: from an earlier run's note, where a mute was about to be made and never confirmed, so one that is there now may be the user's
class App { public bool Silent; public HashSet<string> LetGo=new HashSet<string>(), Did=new HashSet<string>(); public Dictionary<string,Ent> E=new Dictionary<string,Ent>(); }
public static class Gate {
  static readonly object L=new object(); static Dictionary<string,App> apps=new Dictionary<string,App>(); static List<Ent> pending=new List<Ent>(); static HashSet<string> seen=new HashSet<string>(), told=new HashSet<string>(); static string state; static bool over; public static readonly List<string> Opened=new List<string>() /* programs that were still silenced by an earlier run and have been opened */; public static EventWaitHandle Beat; // set whenever the sound entries could be read: shows the guard that this isn't stuck
  // The program's name without .exe, or "" when it has ended. Windows is asked about this one process only: .NET's own way lists every process each time, and on a busy PC that took most of a look.
  [DllImport("kernel32.dll",SetLastError=true)] static extern IntPtr OpenProcess(int access,bool inherit,int pid); [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h); [DllImport("kernel32.dll")] static extern bool GetExitCodeProcess(IntPtr h,out int code);
  [DllImport("kernel32.dll",CharSet=CharSet.Unicode)] static extern bool QueryFullProcessImageName(IntPtr h,int flags,System.Text.StringBuilder name,ref int size);
  static string Exe(int pid){ var h=OpenProcess(0x1000,false,pid); if(h==IntPtr.Zero){ if(Marshal.GetLastWin32Error()==87) return ""; return Slow(pid); }
    try{ int code; if(GetExitCodeProcess(h,out code)&&code!=259) return ""; var b=new System.Text.StringBuilder(1024); int n=b.Capacity; return QueryFullProcessImageName(h,0,b,ref n)?Path.GetFileNameWithoutExtension(b.ToString()).ToLowerInvariant():Slow(pid); }finally{ CloseHandle(h); } }
  static string Slow(int pid){ try{ using(var p=Process.GetProcessById(pid)) return p.ProcessName.ToLowerInvariant(); }catch(ArgumentException){ return ""; }catch(InvalidOperationException){ return ""; } } // "": it has ended
  // Every sound entry there is now. If that can't be told for sure, this throws: "could not look" must never pass for "nothing there".
  static List<Ses> All(){ for(int k=0;;k++) try{ var r=Look(); if(Beat!=null) Beat.Set(); return r; }catch{ if(k==2) throw; Thread.Sleep(15); } } // something may have closed while we looked
  static List<Ses> Look(){ var r=new List<Ses>(); ICo c; ((IEn)new MM()).EnumAudioEndpoints(0,1,out c); int n; c.GetCount(out n);
    for(int k=0;k<n;k++){ IDv d; c.Item(k,out d); ISn e; int m; try{ var g=new Guid("77AA99A0-1BD6-484F-8BC7-2C654C9A9B6F"); object o; d.Activate(ref g,23,IntPtr.Zero,out o); ((IMg)o).GetSessionEnumerator(out e); e.GetCount(out m); }catch{ int st; d.GetState(out st); if(st!=1) continue; /* that speaker just went away */ throw; }
      for(int i=0;i<m;i++){ object s; e.GetSession(i,out s); var t=(ICt)s; int st,p; t.GetState(out st); if(st==2||t.GetProcessId(out p)!=0||p==0||Exe(p)=="") continue; /* ended, shared by several programs, or Windows' own. Windows lists a closed program's entry for a while, but opening that one does not help its next start. */
        var x=new Ses{S=s,Pid=p}; t.GetSessionInstanceIdentifier(out x.Id); t.GetSessionIdentifier(out x.Sid); r.Add(x); } } return r; }
  // key: a process id, or a program's name without .exe
  static List<Ses> Find(string key,List<Ses> all){ int want; bool byId=int.TryParse(key,out want); return all.Where(s=>byId?s.Pid==want:Exe(s.Pid)==key.ToLowerInvariant()).ToList(); }
  // The note: what is still silenced by us, and which entries were already there, so a newer one of the same program can be told apart.
  static string Line(Ent e){ return (e.Unsure&&(state!=null||!e.Tried)?"unsure\t":e.Tried&&e.Want?"tried\t":"mine\t")+e.Key+"\t"+e.Sid+"\t"+e.Id; } // tried: about to be silenced, not yet seen so. unsure: such a one from an earlier run, taken over by this one; nobody opens it any more
  static void Save(){ if(state==null) return; var mine=apps.Values.SelectMany(a=>a.E.Values).Where(e=>e.Mine).Concat(pending).ToList(); if(mine.Count==0){ if(File.Exists(state)) File.Delete(state); return; }
    File.WriteAllLines(state+".new",mine.Select(Line).Concat(seen.Select(i=>"seen\t\t\t"+i)).ToArray()); if(File.Exists(state)) File.Replace(state+".new",state,null); else File.Move(state+".new",state); }
  static bool Read(string file,List<Ent> mine,HashSet<string> known,bool sure=false){ if(!File.Exists(file)) return false; foreach(var l in File.ReadAllLines(file)){ var p=l.Split('\t'); if(p.Length!=4) continue; if(p[0]!="seen"){ bool t=p[0]=="tried"; mine.Add(new Ent{Key=p[1],Sid=p[2],Id=p[3],Mine=true,Tried=t,Want=t,Unsure=p[0]=="unsure"||t&&!sure}); } else known.Add(p[3]); } return true; }
  static bool Free(Ent e,Ses s){ if(!s.Muted) return true; if(e.Unsure||!s.Put(false)) return false; if(!Opened.Contains(e.Key)) Opened.Add(e.Key); return true; }
  // Opens what is left over, but not what is unsure: that stays on the list until it is seen open. An entry that is gone stays on the list until its program is back, because Windows would start it silenced.
  static bool Release(List<Ent> list,HashSet<string> known,List<Ses> all){ int before=list.Count; list.RemoveAll(e=>{ try{ var s=all.FirstOrDefault(x=>x.Id==e.Id); if(s!=null) return Free(e,s); var later=all.Where(x=>x.Sid==e.Sid&&!known.Contains(x.Id)).ToList(); return later.Count>0&&later.All(x=>Free(e,x)); }catch{ return false; } }); return list.Count!=before; }
  static void Tell(string what,string key){ if(told.Add(what+key)) Console.Out.WriteLine("note "+what+" "+key); }
  // Changed by hand: let go of this one only. That can only be said when our own last change was confirmed.
  static bool ByUser(Ses s,Ent e,App a){ if(e.HandsOff||e.Tried||s.Muted==e.Mine) return false; e.HandsOff=true; e.Mine=false; a.LetGo.Add(s.Sid); return true; }
  // ok: seen to be as wanted. none: no sound entry. heard: should be silent, but the user opened it. left alone: the user muted it. failed: not confirmed.
  static string Apply(string key,App a){ var all=All(); var now=Find(key,all); bool changed=false; int ok=0,off=0,bad=0,heard=0;
    foreach(var g in a.E.Values.Where(e=>all.All(s=>s.Id!=e.Id)).ToList()){ a.E.Remove(g.Id); if(g.Mine){ pending.Add(g); changed=true; } }
    foreach(var s in now) try{ Ent e; if(!a.E.TryGetValue(s.Id,out e)) continue; if(e.Tried&&s.Muted==e.Want){ e.Tried=false; e.Mine=e.Want; if(e.Want) a.Did.Add(s.Sid); changed=true; } /* it did work */ if(ByUser(s,e,a)) changed=true; }catch{} // before new entries are judged; what can't be read is counted below
    var fresh=now.Where(s=>!a.E.ContainsKey(s.Id)).ToList(); foreach(var s in fresh){ bool m=s.Muted; var e=new Ent{Key=key,Id=s.Id,Sid=s.Sid}; a.E[s.Id]=e; bool known=seen.Contains(s.Id);
        // Windows starts a program's new entry with the mute its last one had, and may still do so after that one was opened again. Ours was the last one: then this mute is ours too.
        bool ours=pending.Any(p=>!p.Unsure&&p.Id==s.Id) /* its speaker was gone, as when a headset loses its connection */||!known&&(pending.Any(p=>!p.Unsure&&p.Sid==s.Sid)||a.E.Values.Any(p=>p.Mine&&!p.Tried&&p.Sid==s.Sid)||a.Did.Contains(s.Sid)&&!a.LetGo.Contains(s.Sid)), theirs=a.E.Values.Any(p=>p!=e&&p.HandsOff&&p.Sid==s.Sid);
        if(m&&ours&&!theirs){ e.Mine=true; changed=true; } else if(m){ e.HandsOff=true; if(ours||pending.Any(p=>p.Key==key)) Tell("unclear",key); /* the note is kept */ } else if(a.LetGo.Contains(s.Sid)) e.HandsOff=true; }
    foreach(var s in fresh){ seen.Add(s.Id); if(a.E[s.Id].Mine) pending.RemoveAll(p=>p.Sid==s.Sid); }
    if(pending.Count>0&&Release(pending,seen,all)) changed=true;
    foreach(var s in now) try{ Ent e=a.E[s.Id]; if(ByUser(s,e,a)) changed=true; bool m=s.Muted;
        if(e.HandsOff){ off++; if(!m) heard++; continue; } if(m==a.Silent){ if(e.Tried){ e.Tried=false; e.Mine=m; if(m) a.Did.Add(s.Sid); changed=true; } ok++; continue; }
        if(a.Silent){ e.Mine=e.Tried=e.Want=true; foreach(var x in all) if(x.Sid==s.Sid) seen.Add(x.Id); Save(); /* written down before the sound goes */ if(s.Put(true)){ e.Tried=false; a.Did.Add(s.Sid); changed=true; /* and once more as confirmed */ ok++; } else bad++; } else { e.Tried=true; e.Want=false; if(s.Put(false)){ e.Mine=e.Tried=false; changed=true; ok++; } else bad++; } }catch{ bad++; }
    if(changed) Save(); return bad>0?"failed":now.Count==0?"none":a.Silent&&heard>0?"heard":ok==0?"left alone":"ok"; }
  public static string Want(string key,bool silent){ lock(L){ App a; if(!apps.TryGetValue(key,out a)) apps[key]=a=new App(); a.Silent=silent; return Apply(key,a); } }
  // An app may restart its sound or change speaker: new entries get the same treatment. Notes left by earlier runs are taken over.
  public static void Start(string file,string[] old){ state=file; lock(L){ foreach(var f in old) if(Read(f,pending,seen)){ Save(); File.Delete(f); } if(pending.Count>0&&Release(pending,seen,All())) Save(); }
    var t=new Thread(()=>{ int bad=0, n=0; while(!over){ n++; Thread.Sleep(200); lock(L){ if(over) return; if(Beat!=null) Beat.Set(); string why=null; foreach(var a in apps.ToArray()) if(a.Value.Silent||a.Value.E.Values.Any(e=>e.Mine)||pending.Count>0||a.Value.Did.Count>0&&n%5==0 /* an open one may get a new entry that starts silent */) try{ if(Apply(a.Key,a.Value)=="failed") why=a.Key; }catch{ why=a.Key; } bad=why==null?0:bad+1; if(bad==5) Tell("broken",why); /* a second without a sure answer: the helper must end */ } } }); t.IsBackground=true; t.Start(); }
  // Returns the programs that could not be opened yet. Their note stays, and the guard keeps trying.
  public static string End(){ lock(L){ over=true; for(int i=0;i<10;i++){ foreach(var a in apps){ a.Value.Silent=false; try{ Apply(a.Key,a.Value); }catch{} } if(apps.Count==0&&pending.Count>0) try{ if(Release(pending,seen,All())) Save(); }catch{} if(!apps.Values.Any(a=>a.E.Values.Any(e=>e.Mine))&&pending.Count==0) break; Thread.Sleep(100); }
      Save(); return string.Join(",",apps.Values.SelectMany(a=>a.E.Values).Where(e=>e.Mine).Concat(pending).Select(e=>e.Key).Distinct().ToArray()); } }
  // One try at a dead helper's note. True when nothing is left to do. The guard (sure) was there all the time, so for it an unconfirmed mute is the helper's. After a restart nobody was.
  public static bool Recover(string file,bool sure){ var mine=new List<Ent>(); var known=new HashSet<string>(); if(!Read(file,mine,known,sure)) return true; if(Release(mine,known,All())){ if(mine.Count==0){ File.Delete(file); return true; } File.WriteAllLines(file+".new",mine.Select(Line).Concat(known.Select(i=>"seen\t\t\t"+i)).ToArray()); File.Replace(file+".new",file,null); } return mine.Count==0; }
  public static string Muted(string key){ var f=Find(key,All()); return f.Count==0?"none":string.Join(",",f.Select(s=>s.Muted.ToString()).ToArray()); }
  public static void ByHand(string key,bool m,int only){ var f=Find(key,All()).OrderBy(s=>s.Id,StringComparer.Ordinal).ToList(); for(int i=0;i<f.Count;i++) if(only<0||only==i) f[i].Put(m); }
  // Asked for all the time, so which entries there are is looked up only once a second: on a busy PC that is the slow part. Only the main thread asks.
  static readonly Dictionary<string,List<Ses>> lv=new Dictionary<string,List<Ses>>(); static readonly Dictionary<string,Stopwatch> lvAge=new Dictionary<string,Stopwatch>();
  public static string Level(string key){ float t=0; List<Ses> l; if(!lv.TryGetValue(key,out l)||l.Count==0||lvAge[key].ElapsedMilliseconds>=1000){ lv[key]=l=Find(key,All()); lvAge[key]=Stopwatch.StartNew(); }
    foreach(var s in l) try{ float p; ((IMt)s.S).GetPeakValue(out p); if(p>t)t=p; }catch{ lv.Remove(key); } return t.ToString(System.Globalization.CultureInfo.InvariantCulture); }
}
