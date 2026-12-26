// Passes the microphone on to a virtual one, which the assistants' programs use. While muted, silence is passed on. The real microphone is never touched, so everything else goes on hearing, joint voice too. Nothing is recorded.
// Muted is whatever Muted() says, looked at about 50 times a second.
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Threading; using System.Diagnostics; using System.IO;
public static class Pass {
 
 [ComImport, Guid("A95664D2-9614-4F35-A746-DE8DB63617E6"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IE { [PreserveSig] int Enum(int f,int m,out IC c); [PreserveSig] int Default(int f,int r,out ID d); }
 [ComImport, Guid("0BD7A1BE-7A1A-44DB-8397-CC5392387B5E"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IC { [PreserveSig] int GetCount(out int n); [PreserveSig] int Item(int i,out ID d); }
 [ComImport, Guid("D666063F-1587-4E43-81F1-B948E807363F"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface ID { [PreserveSig] int Activate(ref Guid id,int ctx,IntPtr p,[MarshalAs(UnmanagedType.IUnknown)] out object o); [PreserveSig] int OpenPropertyStore(int a,out IP p); [PreserveSig] int GetId([MarshalAs(UnmanagedType.LPWStr)] out string id); }
 [StructLayout(LayoutKind.Sequential)] struct PK { public Guid f; public int p; }
 [StructLayout(LayoutKind.Sequential)] struct PV { public short t; short a,b,c; public IntPtr p; IntPtr q; }
 [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface IP { [PreserveSig] int a(out int n); [PreserveSig] int b(int i,out PK k); [PreserveSig] int GetValue(ref PK k,out PV v); }
 [ComImport, Guid("1CB9AD4C-DBFA-4c32-B178-C2F568A703B2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface AC { [PreserveSig] int Initialize(int m,int fl,long b,long p,IntPtr f,IntPtr g); [PreserveSig] int GetBufferSize(out int n); [PreserveSig] int GetStreamLatency(out long l); [PreserveSig] int GetCurrentPadding(out int n); [PreserveSig] int IsFormatSupported(int m,IntPtr f,IntPtr z); [PreserveSig] int GetMixFormat(out IntPtr f); [PreserveSig] int GetDevicePeriod(out long d,out long m); [PreserveSig] int Start(); [PreserveSig] int Stop(); [PreserveSig] int Reset(); [PreserveSig] int SetEventHandle(IntPtr h); [PreserveSig] int GetService(ref Guid id,[MarshalAs(UnmanagedType.IUnknown)] out object o); }
 [ComImport, Guid("C8ADBD64-E71E-48a0-A4DE-185C395CD317"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface CC { [PreserveSig] int GetBuffer(out IntPtr p,out int n,out int fl,out long pos,out long qpc); [PreserveSig] int ReleaseBuffer(int n); [PreserveSig] int Next(out int n); }
 [ComImport, Guid("F294ACFC-3146-4483-A7BF-ADDCA7C260E2"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)] interface RC { [PreserveSig] int GetBuffer(int n,out IntPtr p); [PreserveSig] int ReleaseBuffer(int n,int fl); }
 [DllImport("winmm.dll")] static extern int timeBeginPeriod(int n); [DllImport("avrt.dll",CharSet=CharSet.Unicode)] static extern IntPtr AvSetMmThreadCharacteristicsW(string s,ref int i);
 const int R=44100;
 static string Name(ID d){ IP p; PV v; d.OpenPropertyStore(0,out p); var k=new PK{f=new Guid("a45c254e-df1c-4efd-8020-67d146a850e0"),p=14}; p.GetValue(ref k,out v); return Marshal.PtrToStringUni(v.p)??""; }
 static string Std(){ ID d; string id; if(((IE)(object)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")))).Default(1,0,out d)<0) return null; d.GetId(out id); return id; }
 static string Device(string name){ int i=name.IndexOf('('); return i<0?name:name.Substring(i); } // "CABLE Input (VB-Audio Virtual Cable)": the part both sides share
 static ID Find(int flow,string name){ if(name==""){ ID std; Ck(((IE)(object)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")))).Default(flow,0,out std),"no microphone"); return std; } IC c; int n; ((IE)(object)Activator.CreateInstance(Type.GetTypeFromCLSID(new Guid("BCDE0395-E52F-467C-8E3D-C4579291692E")))).Enum(flow,1,out c); c.GetCount(out n); ID hit=null; for(int i=0;i<n;i++){ ID d; c.Item(i,out d); if(Name(d).StartsWith(name,StringComparison.OrdinalIgnoreCase)){ if(hit!=null) throw new Exception("more than one: "+name); hit=d; } } if(hit==null) throw new Exception("not found: "+name); return hit; }
 static AC Open(ID d,int mode,int flags,long buf,long per){ object o; var g=typeof(AC).GUID; Ck(d.Activate(ref g,23,IntPtr.Zero,out o),"activate"); var a=(AC)o; var w=Marshal.AllocHGlobal(18); Marshal.WriteInt16(w,0,1);Marshal.WriteInt16(w,2,1);Marshal.WriteInt32(w,4,R);Marshal.WriteInt32(w,8,R*2);Marshal.WriteInt16(w,12,2);Marshal.WriteInt16(w,14,16);Marshal.WriteInt16(w,16,0); Ck(a.Initialize(mode,flags,buf,per,w,IntPtr.Zero),"open"); return a; }
 static void Ck(int h,string s){ if(h<0) throw new Exception(s+" 0x"+h.ToString("X")); }
 const int CONVERT=unchecked((int)0x88000000);
 public static volatile bool Off, End; public static Func<bool> Muted; public static Action<bool> Told; public static long Under, Dropped, Passed; public static int MaxQueue;
 // from: name of the real microphone. to: name of the speaker side of the virtual one. test: samples used in place of the microphone, at the microphone's pace.
 public static void Run(string from,string to,short[] test){
  timeBeginPeriod(1); int ix=0; AvSetMmThreadCharacteristicsW("Pro Audio",ref ix); object o; Guid g;
  AC c=null; CC cap=null; string std=null; if(test==null){ std=Std(); var mic=Find(1,from); if(Device(Name(mic))==Device(Name(Find(0,to)))) throw new Exception("the microphone is the virtual one itself: "+Name(mic)); c=Open(mic,0,CONVERT,1000000,0); g=typeof(CC).GUID; Ck(c.GetService(ref g,out o),"capture"); cap=(CC)o; }
  var r=Open(Find(0,to),0,CONVERT,400000,0); int size; r.GetBufferSize(out size); g=typeof(RC).GUID; Ck(r.GetService(ref g,out o),"render"); var ren=(RC)o;
  var q=new Queue<short>(); var tmp=new short[R]; int at=0; const int want=R/100; // aims at about 10 ms waiting here and 20 ms in the device
  IntPtr b; Ck(ren.GetBuffer(R/50,out b),"fill"); ren.ReleaseBuffer(R/50,2); if(c!=null) Ck(c.Start(),"start"); Ck(r.Start(),"start"); var sw=Stopwatch.StartNew();
  int round=0; bool said=!Off; long seen=0;
  try { while(!End){ int n; if(round++%8==0 && Muted!=null) Off=Muted(); if(Off!=said || sw.ElapsedMilliseconds-seen>2000){ if(Off!=said && Off) q.Clear(); said=Off; seen=sw.ElapsedMilliseconds; if(Told!=null) Told(Off); if(c!=null && from=="" && Std()!=std) throw new Exception("Windows has another default microphone now"); }
   if(c!=null){ for(;;){ Ck(cap.Next(out n),"microphone"); if(n==0) break; int fl; long pos,qpc; Ck(cap.GetBuffer(out b,out n,out fl,out pos,out qpc),"microphone"); Marshal.Copy(b,tmp,0,n); bool quiet=(fl&2)!=0||Off; for(int i=0;i<n;i++) q.Enqueue(quiet?(short)0:tmp[i]); cap.ReleaseBuffer(n); } }
   else { int due=(int)(sw.Elapsed.TotalSeconds*R); while(at<due){ short v=at<test.Length?test[at]:(short)0; at++; q.Enqueue(Off?(short)0:v); } }
   if(q.Count>MaxQueue) MaxQueue=q.Count; if(q.Count>want*4){ int cut=q.Count-want; Dropped+=cut; while(cut-->0) q.Dequeue(); }
   int pad; Ck(r.GetCurrentPadding(out pad),"speaker"); int room=R/50-pad; if(room>0){ int give=Math.Min(room,q.Count); if(pad<R/200 && give<R/200-pad){ Under++; }
     int put=Math.Max(give, pad<R/200?R/200-pad:0); if(put>0){ Ck(ren.GetBuffer(put,out b),"write"); for(int i=0;i<put;i++) tmp[i]=i<give?q.Dequeue():(short)0; Marshal.Copy(tmp,0,b,put); ren.ReleaseBuffer(put,0); Passed+=give; } }
   Thread.Sleep(2); }
  } finally { if(c!=null){ c.Stop(); Marshal.ReleaseComObject(c); } r.Stop(); Marshal.ReleaseComObject(r); } }
}
