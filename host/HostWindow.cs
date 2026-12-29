using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.Json;

namespace Sonora;

internal sealed partial class HostWindow : Form
{
    private readonly Session _session;
    private readonly bool _mini;
    private readonly WebView2 _web;
    private readonly FileDrag _drag = new();
    private readonly FileImports _imports = new(Assets.AcceptPath);
    private bool _error;
    private bool _closeApproved;
    private int _closeRequest;
    private System.Windows.Forms.Timer? _closeGuard;
    internal bool Ready { get; private set; }

    internal HostWindow(Session session, bool mini)
    {
        _session = session;
        _mini = mini;
        Text = mini ? "Sonora · 迷你播放器" : "Sonora";
        Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
        BackColor = Color.FromArgb(17, 18, 23);
        FormBorderStyle = FormBorderStyle.None;
        AutoScaleMode = AutoScaleMode.None;
        StartPosition = FormStartPosition.Manual;
        TopMost = mini;
        _web = new WebView2 { Dock = DockStyle.Fill, DefaultBackgroundColor = BackColor, AllowExternalDrop = true };
        Controls.Add(_web);
        Deactivate += (_, _) => _drag.Cancel();
        FormClosed += (_, _) => { StopCloseGuard(); _drag.Cancel(); _imports.Reset(); };
        var area = Screen.FromPoint(Cursor.Position).WorkingArea;
        SetInitialSize(area, DeviceDpi);
    }

    protected override async void OnShown(EventArgs e)
    {
        base.OnShown(e);
        try
        {
            var env = await _session.EnvironmentAsync();
            if (IsDisposed) return;
            await _web.EnsureCoreWebView2Async(env);
            if (IsDisposed) return;
            var view = _web.CoreWebView2;
            var settings = view.Settings;
            settings.AreDefaultContextMenusEnabled = false;
            settings.AreDevToolsEnabled = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.AreHostObjectsAllowed = false;
            settings.IsZoomControlEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.IsWebMessageEnabled = true;
            settings.IsNonClientRegionSupportEnabled = true;
            settings.IsBuiltInErrorPageEnabled = false;
            settings.IsGeneralAutofillEnabled = false;
            settings.IsPasswordAutosaveEnabled = false;
            view.NewWindowRequested += (_, ev) => ev.Handled = true;
            view.FrameNavigationStarting += (_, ev) => ev.Cancel = true;
            view.LaunchingExternalUriScheme += (_, ev) => ev.Cancel = true;
            view.DownloadStarting += (_, ev) => ev.Cancel = true;
            view.PermissionRequested += (_, ev) => ev.State = CoreWebView2PermissionState.Deny;
            view.NavigationStarting += (_, ev) =>
            {
                if (!Assets.IsPage(ev.Uri)) ev.Cancel = true;
                else { StopCloseGuard(); _drag.Cancel(); _imports.Reset(); Ready = false; }
            };
            view.NavigationCompleted += (_, ev) =>
            {
                if (ev.IsSuccess)
                {
                    Ready = true;
                    _session.WindowReady(this);
                    _web.Focus();
                }
                else if (ev.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled)
                    Error(new IOException($"无法载入 Sonora 界面（{ev.HttpStatusCode}，{ev.WebErrorStatus}）。请检查 web 目录是否完整。"));
            };
            view.ProcessFailed += (_, ev) =>
            {
                if (ev.ProcessFailedKind is CoreWebView2ProcessFailedKind.BrowserProcessExited or CoreWebView2ProcessFailedKind.RenderProcessExited)
                    Error(new InvalidOperationException("WebView2 页面进程已退出，请重新启动 Sonora。"));
            };
            view.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All, CoreWebView2WebResourceRequestSourceKinds.All);
            view.WebResourceRequested += _session.Assets.Requested;
            view.WebMessageReceived += Receive;
            await view.AddScriptToExecuteOnDocumentCreatedAsync(DropBridge);
            if (!IsDisposed) view.Navigate(Assets.Origin + (_mini ? "/?mini=1" : "/"));
        }
        catch (Exception ex) { Error(ex); }
    }

    private const string DropBridge = """
        (() => {
          if (location.origin !== 'https://app.sonora.invalid' || window.top !== window) return;
          function files(ev) { return ev.dataTransfer?.types?.includes('Files'); }
          window.addEventListener('dragover', ev => {
            if (files(ev)) { ev.preventDefault(); ev.dataTransfer.dropEffect = 'copy'; }
          }, true);
          window.addEventListener('drop', ev => {
            if (!files(ev)) return;
            ev.preventDefault();
            const startedAt = performance.timeOrigin + performance.now();
            const items = Array.from(ev.dataTransfer.files);
            const group = ev.target.closest?.('.group')?.dataset.g || null;
            if (items.length) chrome.webview.postMessageWithAdditionalObjects({op:'$nativeDrop', group, startedAt}, items);
          }, true);
        })();
        """;

    private void Error(Exception ex)
    {
        if (IsDisposed || Disposing || _error) return;
        _error = true;
        StopCloseGuard();
        _imports.Reset();
        BeginInvoke(() => { if (!IsDisposed) { Program.ShowError(ex); Close(); } });
    }

    internal void Post(string json)
    {
        if (IsDisposed || Disposing || _error) return;
        try { _web.CoreWebView2?.PostWebMessageAsJson(json); }
        catch (Exception ex) when (ex is InvalidOperationException or COMException or ArgumentException) { }
    }

    private void Receive(object? sender, CoreWebView2WebMessageReceivedEventArgs args)
    {
        if (!Assets.IsPage(args.Source) || IsDisposed) return;
        string? id = null;
        try
        {
            var raw = args.WebMessageAsJson;
            using var doc = JsonDocument.Parse(raw);
            var obj = doc.RootElement;
            if (obj.TryGetProperty("id", out var request)) id = request.GetString();
            var op = obj.GetProperty("op").GetString() ?? "";
            if (op == "$nativeDrop") ImportDrop(args, obj, id);
            else if (op == "$files")
            {
                var page = _imports.Page;
                BeginInvoke(() => PickAudioFiles(id, page));
            }
            else if (op.StartsWith('$'))
            {
                // Native dialogs, drag loops and window teardown must run outside WebView2 callbacks.
                var payload = obj.Clone();
                BeginInvoke(() => HandleNative(id, op, payload));
            }
            else _session.SendRequest(raw.Contains('\n') || raw.Contains('\r') ? Session.Encode(obj) : raw);
        }
        catch (Exception ex) { Reject(id, ex); }
    }

    private async void HandleNative(string? id, string op, JsonElement obj)
    {
        if (IsDisposed || Disposing) return;
        try
        {
            if (op == "$covers")
            {
                if (id is not null) Post(await _session.Covers.ReplyAsync(id, obj.GetProperty("items")));
                return;
            }
            object? result = op switch
            {
                "$folders" => SelectFolders(),
                "$drag" => await _drag.StartAsync(obj.GetProperty("paths"),
                    obj.TryGetProperty("gesture", out var gesture) ? gesture.GetString() : null,
                    () => Ready && !_error && !IsDisposed && !Disposing && (MouseButtons & MouseButtons.Left) != 0,
                    DragFiles),
                "$dragCancel" => obj.GetProperty("gesture").GetString() is { } key && _drag.Cancel(key),
                "$show" => RevealFile(obj.GetProperty("path").GetString()!),
                "$window" => ControlWindow(obj.GetProperty("action").GetString(), obj),
                "$broadcast" => Broadcast(obj.GetProperty("data")),
                _ => throw new InvalidOperationException("无法识别该窗口操作。")
            };
            if (id is not null) Post(Session.Encode(new { id, ok = true, result }));
        }
        catch (Exception ex) { Reject(id, ex); }
    }

    private void Reject(string? id, Exception ex) => Post(Session.Encode(new { id, ok = false, error = ex.Message }));

    private bool Broadcast(JsonElement data)
    {
        _session.Peer(this, data);
        return true;
    }

    private string[] SelectFolders()
    {
        using var dialog = new FolderBrowserDialog
        {
            Multiselect = true, UseDescriptionForTitle = true,
            Description = "选择采样文件夹（可按 Ctrl 多选）", ShowNewFolderButton = false
        };
        return dialog.ShowDialog(this) == DialogResult.OK ? dialog.SelectedPaths : [];
    }

    private void ImportDrop(CoreWebView2WebMessageReceivedEventArgs args, JsonElement obj, string? id)
    {
        void Failed(Exception ex)
        {
            if (id is not null) Reject(id, ex);
            else Post(Session.Encode(new { @event = "notice", message = ex.Message }));
        }
        try
        {
            var group = obj.TryGetProperty("group", out var target) && target.ValueKind == JsonValueKind.String
                ? target.GetString() : null;
            double? startedAt = obj.TryGetProperty("startedAt", out var value) && value.ValueKind == JsonValueKind.Number &&
                value.TryGetDouble(out var stamp) && double.IsFinite(stamp) ? stamp : null;
            // Snapshot COM properties before returning from WebMessageReceived.
            var snapshot = args.AdditionalObjects.OfType<CoreWebView2File>().Select(f => f.Path).ToArray();
            _imports.Enqueue(snapshot, true, paths => Post(Session.Encode(new { @event = "drop", paths, group, startedAt })), Failed);
        }
        catch (Exception ex) { Failed(ex); }
    }

    private void PickAudioFiles(string? id, CancellationToken page)
    {
        if (page.IsCancellationRequested || IsDisposed || Disposing || _error) return;
        void Reply(string[] paths)
        {
            if (id is not null) Post(Session.Encode(new { id, ok = true, result = paths }));
        }
        try
        {
            var snapshot = SelectAudioFiles();
            if (page.IsCancellationRequested) return;
            if (snapshot is null) { Reply([]); return; }
            _imports.Enqueue(snapshot, false, paths =>
            {
                if (paths.Length == 0) throw new IOException("请选择本地磁盘中受支持的音频文件。");
                Reply(paths);
            }, ex => Reject(id, ex));
        }
        catch (Exception ex) { if (!page.IsCancellationRequested) Reject(id, ex); }
    }

    private string[]? SelectAudioFiles()
    {
        using var dialog = new OpenFileDialog
        {
            Title = "选择本地采样（可按 Ctrl 或 Shift 多选）",
            Filter = "支持的音频文件|*.wav;*.wave;*.bwf;*.rf64;*.w64;*.aif;*.aiff;*.aifc;*.flac;*.mp3;*.ogg;*.oga;*.opus;*.caf;*.au",
            Multiselect = true, CheckFileExists = true, RestoreDirectory = true
        };
        return dialog.ShowDialog(this) == DialogResult.OK ? dialog.FileNames : null;
    }

    private bool DragFiles(string[] files)
    {
        var data = new DataObject();
        data.SetData(DataFormats.FileDrop, true, files);
        return DoDragDrop(data, DragDropEffects.Copy | DragDropEffects.Link) != DragDropEffects.None;
    }

    private static bool RevealFile(string path)
    {
        if (!Assets.AcceptPath(path)) throw new FileNotFoundException("文件或文件夹已移动，请重新扫描采样库。");
        var explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
        using var process = Process.Start(new ProcessStartInfo(explorer, $"/select,\"{Path.GetFullPath(path)}\"") { UseShellExecute = false });
        return true;
    }

    // A direct WM_CLOSE can be reported as TaskManagerClosing even for an
    // ordinary close request. Wait for pending writes in both cases, but
    // leave Windows shutdown and application teardown alone.
    // Keep the UI thread pumping so the engine can acknowledge pending writes.
    protected override void OnFormClosing(FormClosingEventArgs e)
    {
        base.OnFormClosing(e);
        if (e.Cancel || _mini || !Ready || _error || _session.EngineStopped || _closeApproved ||
            e.CloseReason is not (CloseReason.UserClosing or CloseReason.TaskManagerClosing)) return;
        e.Cancel = true;
        if (_closeGuard != null) return;
        var request = ++_closeRequest;
        var guard = _closeGuard = new System.Windows.Forms.Timer { Interval = 4500 };
        guard.Tick += (_, _) =>
        {
            if (_closeGuard != guard) return;
            guard.Stop();
            var answer = MessageBox.Show(this, "界面暂时没有响应。强制关闭可能丢失尚未保存的修改。仍要关闭吗？",
                "Sonora", MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2);
            if (_closeGuard == guard) StopCloseGuard();
            if (answer == DialogResult.Yes && !IsDisposed && !Disposing) ApproveClose();
        };
        guard.Start();
        Post(Session.Encode(new { @event = "closeRequested", request }));
    }

    private void StopCloseGuard()
    {
        _closeGuard?.Dispose();
        _closeGuard = null;
    }

    private void ApproveClose()
    {
        StopCloseGuard();
        if (_closeApproved) return;
        _closeApproved = true;
        BeginInvoke(Close);
    }

    private bool ControlWindow(string? action, JsonElement obj)
    {
        switch (action)
        {
            case "min": WindowState = FormWindowState.Minimized; break;
            case "max": WindowState = WindowState == FormWindowState.Maximized ? FormWindowState.Normal : FormWindowState.Maximized; break;
            case "closeReceived":
                if (obj.TryGetProperty("request", out var value) && value.TryGetInt32(out var id) && id == _closeRequest)
                    StopCloseGuard();
                break;
            case "close": ApproveClose(); break;
            case "move": MoveWindowByMouse(); break;
            case "mini": return _session.OpenMini();
            case "main": _session.Main.Reveal(); break;
            case "pin": TopMost = true; break;
            case "unpin": TopMost = false; break;
            case "bg": ApplyThemeColor(obj.TryGetProperty("color", out var col) ? col.GetString() : null); break;
            default: throw new ArgumentException("未知的窗口命令。");
        }
        return true;
    }
}

// Both windows use one WinForms UI thread. Only path validation runs on a worker.
internal sealed class FileDrag
{
    private sealed record Request(FileDrag Window, string? Gesture, CancellationTokenSource Stop)
    {
        internal bool Dragging;
    }
    private static Request? _active;

    internal bool Cancel(string? gesture = null)
    {
        if (_active is not { Dragging: false } current || current.Window != this ||
            (gesture != null && gesture != current.Gesture)) return false;
        _active = null;
        current.Stop.Cancel();
        return true;
    }

    internal async Task<bool> StartAsync(JsonElement selection, string? gesture, Func<bool> canStart,
        Func<string[], bool> drag)
    {
        if (_active != null || !canStart()) return false;
        using var stop = new CancellationTokenSource();
        var token = stop.Token;
        var current = _active = new Request(this, gesture, stop);
        try
        {
            var (files, valid) = await Task.Run(() =>
            {
                var files = selection.EnumerateArray().Select(x => x.GetString()!)
                    .Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                var valid = files.Length != 0 && files.All(path => !token.IsCancellationRequested &&
                    !string.IsNullOrEmpty(path) && Assets.AcceptPath(path, false));
                return (files, valid);
            }, token).WaitAsync(token);

            // The button may have been released and pressed again during disk access.
            if (token.IsCancellationRequested || !canStart()) return false;
            if (!valid) throw new FileNotFoundException(files.Length > 1
                ? "部分分组文件已丢失或不可用，本次未拖出任何文件。请重新导出分组。"
                : "找不到要拖出的音频文件，请确认原文件仍然存在。");
            current.Dragging = true; // Keep the guard throughout the nested OLE message loop.
            return drag(files);
        }
        catch (OperationCanceledException) when (token.IsCancellationRequested) { return false; }
        finally { if (ReferenceEquals(_active, current)) _active = null; }
    }
}
