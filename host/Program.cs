using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Encodings.Web;
using Microsoft.Web.WebView2.Core;

namespace Sonora;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        ApplicationConfiguration.Initialize();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (_, e) => ShowError(e.Exception);
        try
        {
            var home = Path.TrimEndingDirectorySeparator(Path.GetFullPath(AppContext.BaseDirectory));
            var key = Convert.ToHexString(SHA256.HashData(Encoding.UTF8.GetBytes(home.ToUpperInvariant())))[..24];
            var name = @"Local\Sonora-" + key;
            using var wake = new EventWaitHandle(false, EventResetMode.AutoReset, name + "-wake");
            using var single = new Mutex(true, name, out bool first);
            if (!first)
            {
                wake.Set();
                return;
            }
            try
            {
                var local = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Sonora", key);
                var web = Path.Combine(home, "web");
                if (!File.Exists(Path.Combine(web, "index.html")))
                    throw new FileNotFoundException(@"找不到 web\index.html。请将整个软件包解压到同一目录后再运行。");
                var engine = Path.Combine(home, "engine", "sonora-engine.exe");
                if (!File.Exists(engine))
                    throw new FileNotFoundException(@"找不到 engine\sonora-engine.exe。请检查软件包是否完整。");
                var data = SelectDataPath(home, local);
                using var session = new Session(web, engine, data, Path.Combine(local, "WebView2"), TestPort(args));
                using var main = session.Main;
                var registration = ThreadPool.RegisterWaitForSingleObject(wake, (_, _) => session.ActivateMain(), null, Timeout.Infinite, false);
                try { Application.Run(main); }
                finally { registration.Unregister(null); }
            }
            finally { single.ReleaseMutex(); }
        }
        catch (Exception ex) { ShowError(ex); }
    }

    internal static string SelectDataPath(string home, string local)
    {
        foreach (var folder in new[] { Path.Combine(home, "data"), Path.Combine(local, "data") })
        {
            try
            {
                Directory.CreateDirectory(folder);
                using var probe = new FileStream(Path.Combine(folder, Path.GetRandomFileName()),
                    FileMode.CreateNew, FileAccess.Write, FileShare.None, 1, FileOptions.DeleteOnClose);
                return folder;
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        }
        throw new IOException("无法写入程序目录或当前用户的数据目录。请检查磁盘空间和文件夹权限。");
    }

    private static int TestPort(string[] args)
    {
        for (int i = 0; i < args.Length; i++)
        {
            var arg = args[i];
            var token = arg == "--test-port" && i + 1 < args.Length ? args[i + 1] :
                arg.StartsWith("--test-port=", StringComparison.Ordinal) ? arg[12..] : "";
            if (int.TryParse(token, out var port) && port is >= 1024 and <= 65535) return port;
        }
        return 0;
    }

    internal static void ShowError(Exception ex)
    {
        var message = ex is WebView2RuntimeNotFoundException ?
            "找不到 Microsoft Edge WebView2 运行时。请安装 WebView2 Evergreen Runtime 后重新打开 Sonora。" : ex.Message;
        MessageBox.Show(message, "Sonora", MessageBoxButtons.OK, MessageBoxIcon.Error);
    }
}

internal sealed class Session : IDisposable
{
    private static readonly JsonSerializerOptions Json = new() { Encoder = JavaScriptEncoder.UnsafeRelaxedJsonEscaping };
    internal static string Encode(object payload) => JsonSerializer.Serialize(payload, Json);
    internal readonly HostWindow Main;
    internal readonly Assets Assets;
    internal readonly CoverReader Covers = new();
    internal readonly string DataPath;
    private readonly string _profile;
    private readonly int _port;
    private Task<CoreWebView2Environment>? _environment;
    private HostWindow? _mini;
    private readonly Engine _engine;
    private string? _fatal;
    internal bool EngineStopped => _fatal != null;
    private volatile bool _exiting;
    internal Session(string web, string engine, string data, string profile, int port)
    {
        Assets = new(web);
        DataPath = data;
        _profile = profile;
        _port = port;
        Main = new(this, false);
        // A native close can be deferred while the page saves the latest mix.
        Main.FormClosed += (_, _) => { _exiting = true; _mini?.Close(); };
        _ = Main.Handle;
        _engine = new(engine, data, line => PostOnUi(() => Broadcast(line)), error => PostOnUi(() => ReportFatal(error)));
    }

    internal Task<CoreWebView2Environment> EnvironmentAsync()
    {
        if (_environment is not null) return _environment;
        Directory.CreateDirectory(_profile);
        var flags = "--autoplay-policy=no-user-gesture-required --disable-background-networking";
        if (_port > 0) flags += $" --remote-debugging-address=127.0.0.1 --remote-debugging-port={_port}";
        return _environment = CoreWebView2Environment.CreateAsync(null, _profile, new CoreWebView2EnvironmentOptions(flags));
    }

    private void PostOnUi(Action work)
    {
        try { if (!_exiting && Main.IsHandleCreated) Main.BeginInvoke((Action)(() => { if (!_exiting) work(); })); }
        catch (InvalidOperationException) { /* Window has closed. */ }
    }

    private void Broadcast(string line)
    {
        Main.Post(line);
        _mini?.Post(line);
    }

    private void ReportFatal(string error)
    {
        _fatal = Encode(new { @event = "fatal", error });
        Broadcast(_fatal);
    }

    internal void WindowReady(HostWindow window)
    {
        if (_fatal is not null) window.Post(_fatal);
    }

    internal void SendRequest(string json) => _engine.Submit(json);
    internal void ActivateMain() => PostOnUi(Main.Reveal);

    internal bool OpenMini()
    {
        if (_mini is { IsDisposed: false })
        {
            _mini.Reveal();
            return _mini.Ready;
        }
        _mini = new HostWindow(this, true);
        _mini.FormClosed += (_, _) =>
        {
            _mini = null;
            if (!_exiting) Main.Post(Encode(new { @event = "miniClosed" }));
        };
        _mini.Show(); // An owned window would auto-hide when the main one minimizes.
        return false;
    }

    internal void Peer(HostWindow from, JsonElement message) =>
        (from == Main ? _mini : Main)?.Post(Encode(new { @event = "peer", data = message }));

    public void Dispose()
    {
        _exiting = true;
        _mini?.Dispose();
        _engine.Dispose();
    }
}
