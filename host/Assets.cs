using System.Buffers.Text;
using System.Net.Http.Headers;
using System.Runtime.InteropServices;
using System.Text;
using Microsoft.Win32.SafeHandles;
using Microsoft.Web.WebView2.Core;

namespace Sonora;

internal sealed record Resource(int Code, string Reason, string Headers, Stream? Body = null);

internal sealed class Assets(string web)
{
    internal const string Origin = "https://app.sonora.invalid";
    private const string Media = "https://media.sonora.invalid";
    private const string Cors = "Access-Control-Allow-Origin: " + Origin + "\r\nAccess-Control-Allow-Methods: GET, HEAD, OPTIONS\r\nAccess-Control-Allow-Headers: Range\r\nAccess-Control-Expose-Headers: Content-Length, Content-Range, Accept-Ranges, X-Sonora-Version\r\n";
    private const string Policy = "Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'wasm-unsafe-eval' blob:; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' " + Media + " blob: data:; connect-src 'self' " + Media + " blob: data:; worker-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; frame-src 'none'; form-action 'none'; object-src 'none'\r\n";
    private static readonly Dictionary<string, string> Audio = new(StringComparer.OrdinalIgnoreCase)
    {
        [".wav"]="audio/wav", [".wave"]="audio/wav", [".bwf"]="audio/wav", [".rf64"]="audio/wav", [".w64"]="audio/wav",
        [".aif"]="audio/aiff", [".aiff"]="audio/aiff", [".aifc"]="audio/aiff", [".flac"]="audio/flac", [".mp3"]="audio/mpeg",
        [".ogg"]="audio/ogg", [".oga"]="audio/ogg", [".opus"]="audio/ogg", [".caf"]="audio/x-caf", [".au"]="audio/basic"
    };
    private static readonly Dictionary<string, string> WebTypes = new(StringComparer.OrdinalIgnoreCase)
    {
        [".html"]="text/html; charset=utf-8", [".css"]="text/css; charset=utf-8", [".js"]="text/javascript; charset=utf-8",
        [".mjs"]="text/javascript; charset=utf-8", [".json"]="application/json; charset=utf-8", [".wasm"]="application/wasm",
        [".txt"]="text/plain; charset=utf-8", [".svg"]="image/svg+xml", [".png"]="image/png", [".jpg"]="image/jpeg",
        [".jpeg"]="image/jpeg", [".ico"]="image/x-icon", [".webp"]="image/webp", [".avif"]="image/avif", [".gif"]="image/gif",
        [".ttf"]="font/ttf", [".otf"]="font/otf", [".woff"]="font/woff", [".woff2"]="font/woff2"
    };
    private readonly string _root = Path.TrimEndingDirectorySeparator(Path.GetFullPath(web)) + Path.DirectorySeparatorChar;
    private static readonly Encoding StrictUtf8 = new UTF8Encoding(false, true);
    private static readonly Resource Missing = new(404, "Not Found", Cors);
    private static readonly Resource Denied = new(403, "Forbidden", "");

    private static bool At(Uri uri, string origin) => uri.IsAbsoluteUri && uri.Scheme == Uri.UriSchemeHttps
        && uri.UserInfo.Length == 0 && uri.GetLeftPart(UriPartial.Authority) == origin;
    internal static bool IsPage(string url) => Uri.TryCreate(url, UriKind.Absolute, out var uri)
        && At(uri, Origin) && uri.AbsolutePath is "/" or "/index.html";
    private static bool Local(string p) => p.Length >= 3 && char.IsAsciiLetter(p[0]) && p[1] == ':' && p[2] is '\\' or '/'
        && !p.AsSpan(2).Contains(':') && new DriveInfo(p[..1]).DriveType is DriveType.Fixed or DriveType.Removable or DriveType.CDRom or DriveType.Ram;
    internal static bool AcceptPath(string path, bool folders = true) => Local(path) &&
        ((folders && Directory.Exists(path)) || (Audio.ContainsKey(Path.GetExtension(path)) && File.Exists(path)));
    internal static bool LocalAudioName(string path) => Local(path) && Audio.ContainsKey(Path.GetExtension(path));

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern uint GetFinalPathNameByHandle(SafeFileHandle file, StringBuilder buffer, uint capacity, uint flags);

    internal static string PhysicalPath(FileStream file)
    {
        var path = new StringBuilder(512);
        var count = GetFinalPathNameByHandle(file.SafeFileHandle, path, (uint)path.Capacity, 0);
        if (count >= path.Capacity)
        {
            path.EnsureCapacity(checked((int)count+1));
            count = GetFinalPathNameByHandle(file.SafeFileHandle, path, (uint)path.Capacity, 0);
        }
        if (count == 0 || count >= path.Capacity) return "";
        var result = path.ToString();
        return result.StartsWith(@"\\?\", StringComparison.Ordinal) ? result[4..] : result;
    }

    internal Resource Resolve(string url, string method, string? range, bool streaming = false)
    {
        if (!Uri.TryCreate(url, UriKind.Absolute, out var uri)) return Denied;
        bool media = At(uri, Media);
        if (!media && !At(uri, Origin)) return Denied;
        if (media && method == "OPTIONS") return new(204, "No Content", Cors);
        if (method is not ("GET" or "HEAD")) return new(405, "Method Not Allowed", Cors);
        FileStream? file = null;
        try
        {
            string path;
            if (media)
            {
                var token = uri.AbsolutePath.AsSpan(1);
                if (token.Length > 131072 || token.IsEmpty || !Base64Url.IsValid(token)) return Missing;
                path = StrictUtf8.GetString(Base64Url.DecodeFromChars(token));
                if (!AcceptPath(path, false)) return Missing;
            }
            else
            {
                var name = Uri.UnescapeDataString(uri.AbsolutePath[1..]);
                if (name.Length == 0) name = "index.html";
                if (name.Contains(':') || Path.IsPathRooted(name)) return Denied;
                path = Path.GetFullPath(name, _root);
                if (!path.StartsWith(_root, StringComparison.OrdinalIgnoreCase)) return Denied;
            }
            var types = media ? Audio : WebTypes;
            if (!types.TryGetValue(Path.GetExtension(path), out var mime)) return Missing;
            file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 65536, FileOptions.SequentialScan);
            var final = PhysicalPath(file);
            if (media ? !Local(final) || !Audio.ContainsKey(Path.GetExtension(final)) : !final.StartsWith(_root, StringComparison.OrdinalIgnoreCase)) return Denied;
            var length = file.Length;
            long start = 0, end = length - 1;
            bool partial = false;
            if (media && !string.IsNullOrEmpty(range) && RangeHeaderValue.TryParse(range, out var set) &&
                set.Unit.Equals("bytes", StringComparison.OrdinalIgnoreCase) && set.Ranges.Count == 1)
            {
                var item = set.Ranges.First();
                start = item.From ?? Math.Max(0, length - item.To!.Value);
                if (item.From.HasValue && item.To.HasValue) end = Math.Min(end, item.To.Value);
                if (start > end || start >= length) return new(416, "Range Not Satisfiable", Cors + $"Content-Range: bytes */{length}\r\n");
                // WebView2 buffers a response before the media element sees the
                // first byte. Bound open-ended reads and let it request the next
                // range. Never truncate a fetch, HEAD, suffix or explicit range.
                const int window = 256 * 1024;
                if (streaming && method == "GET" && item.From.HasValue && !item.To.HasValue && end - start >= window)
                    end = start + window - 1;
                partial = true;
            }
            var size = end - start + 1;
            string headers = (media ? Cors + "Accept-Ranges: bytes\r\n" : Policy) +
                $"Content-Type: {mime}\r\nContent-Length: {size}\r\nCache-Control: no-store\r\nX-Content-Type-Options: nosniff\r\n";
            // Identify the open media file, even if another file replaces its path
            // during the request. A HEAD validates cached PCM without rereading it.
            if (media && !partial) headers += $"X-Sonora-Version: {length:x}-{File.GetLastWriteTimeUtc(file.SafeFileHandle).Ticks:x}\r\n";
            if (partial) headers += $"Content-Range: bytes {start}-{end}/{length}\r\n";
            Stream? body = null;
            if (method == "GET")
            {
                file.Position = start;
                if (size <= 512 * 1024 || media && !partial && size <= 4 * 1024 * 1024)
                {
                    var bytes = new byte[(int)size];
                    file.ReadExactly(bytes);
                    body = new MemoryStream(bytes, false);
                }
                else
                {
                    body = new Slice(file, start, size);
                    file = null; // The response owns this handle until WebView2 releases the stream.
                }
            }
            return new(partial ? 206 : 200, partial ? "Partial Content" : "OK", headers, body);
        }
        catch (Exception e) when (e is IOException or ArgumentException or UnauthorizedAccessException or FormatException or NotSupportedException)
        { return Missing; }
        finally { file?.Dispose(); }
    }

    internal async void Requested(object? sender, CoreWebView2WebResourceRequestedEventArgs args)
    {
        var view = (CoreWebView2)sender!;
        var req = args.Request;
        var url = req.Uri;
        var method = req.Method;
        var range = req.Headers.Contains("Range") ? req.Headers.GetHeader("Range") : null;
        var streaming = args.ResourceContext == CoreWebView2WebResourceContext.Media;
        var deferral = args.GetDeferral();
        try
        {
            Resource resource;
            try { resource = await Task.Run(() => Resolve(url, method, range, streaming)); }
            catch { resource = Missing; }
            args.Response = view.Environment.CreateWebResourceResponse(resource.Body, resource.Code, resource.Reason, resource.Headers);
        }
        catch (Exception e) when (e is COMException or InvalidOperationException) { }
        finally { try { deferral.Complete(); } catch (COMException) { } }
    }

    private sealed class Slice(FileStream file, long offset, long size) : Stream
    {
        public override bool CanRead => true;
        public override bool CanSeek => true;
        public override bool CanWrite => false;
        public override long Length => size;
        public override long Position { get => file.Position - offset; set => Seek(value, SeekOrigin.Begin); }
        public override int Read(byte[] buffer, int index, int count) => file.Read(buffer, index, (int)Math.Min(count, Math.Max(0, size - Position)));
        public override long Seek(long value, SeekOrigin origin)
        {
            var next = checked((origin switch { SeekOrigin.Current => Position, SeekOrigin.End => size, _ => 0 }) + value);
            if (next < 0) throw new IOException("无效的音频读取位置。");
            file.Position = checked(offset + next);
            return next;
        }
        public override void Flush() { }
        public override void SetLength(long value) => throw new NotSupportedException();
        public override void Write(byte[] buffer, int offset, int count) => throw new NotSupportedException();
        protected override void Dispose(bool disposing) { if (disposing) file.Dispose(); base.Dispose(disposing); }
    }
}
