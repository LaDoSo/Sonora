// Compile with host/Assets.cs and the pinned WebView2.Core assembly on Windows.
global using System;
global using System.Collections.Generic;
global using System.IO;
global using System.Linq;
global using System.Threading.Tasks;
using System.Buffers.Text;
using System.Text;
using Sonora;

internal static class TestMediaRanges
{
    private const int Block = 256 * 1024;
    private static int checks;
    private static void Check(bool ok, string hint)
    {
        if (!ok) throw new InvalidDataException(hint);
        ++checks;
    }

    public static void Main()
    {
        var file = Path.Combine(Path.GetTempPath(), $"sonora-试听-{Guid.NewGuid():N}.wav");
        var assets = new Assets(Path.GetTempPath());
        var url = "https://media.sonora.invalid/" + Base64Url.EncodeToString(Encoding.UTF8.GetBytes(file));
        var bytes = new byte[17 * Block + 71];
        new Random(31).NextBytes(bytes);
        int size = bytes.Length;
        string? Read(string? header, bool stream, int code, int start, int count, string method = "GET")
        {
            var res = assets.Resolve(url, method, header, stream);
            var label = $"{method} {header} stream={stream}";
            using var body = res.Body;
            Check(res.Code == code, label + " code");
            if (code == 416)
            {
                Check(body == null && res.Headers.Contains($"Content-Range: bytes */{size}\r\n"), label);
                return null;
            }
            var version = res.Headers.Split("\r\n").SingleOrDefault(x => x.StartsWith("X-Sonora-Version: "));
            Check(res.Headers.Contains($"Content-Length: {count}\r\n"), label + " length");
            Check(res.Headers.Contains("Accept-Ranges: bytes\r\n") && res.Headers.Contains("Accept-Ranges, X-Sonora-Version\r\n"), label + " expose");
            if (code == 206)
            {
                Check(version == null, label + " partial version");
                Check(res.Headers.Contains($"Content-Range: bytes {start}-{start+count-1}/{size}\r\n"), label + " content range");
            }
            else Check(version == $"X-Sonora-Version: {size:x}-{File.GetLastWriteTimeUtc(file).Ticks:x}", label + " version");
            if (method == "HEAD") Check(body == null, label + " no body");
            else
            {
                Check(body != null && body.Length == count && body.Position == 0 && !body.CanWrite, label + " size");
                var actual = new byte[count];
                body!.ReadExactly(actual);
                Check(body.ReadByte() == -1 && bytes.AsSpan(start, count).SequenceEqual(actual), label + " contents");
                if (count > 0) Check(body.Seek(-1, SeekOrigin.End) == count-1 && body.ReadByte() == actual[^1], label + " last byte");
            }
            return version;
        }
        try
        {
            File.WriteAllBytes(file, bytes);
            var version = Read(null, false, 200, 0, size, "HEAD");
            Check(version == Read(null, false, 200, 0, size), "GET and HEAD agree");
            Read(null, true, 200, 0, size);
            Read("bytes=0-", false, 206, 0, size);
            Read("bytes=9-", true, 206, 9, size-9, "HEAD");
            Read("bytes=11-580000", true, 206, 11, 579990);
            Read("bytes=-790000", true, 206, size-790000, 790000);
            Read("bytes=777-", true, 206, 777, Block);
            Read($"bytes={size-Block}-", true, 206, size-Block, Block);
            Read($"bytes={size-1}-", true, 206, size-1, 1);
            Read($"bytes={size}-", true, 416, 0, 0);
            Read("bytes=0-0", true, 206, 0, 1);
            for (int offset=0; offset<size; offset+=Block)
                Read($"bytes={offset}-", true, 206, offset, Math.Min(Block, size-offset));
            File.SetLastWriteTimeUtc(file, File.GetLastWriteTimeUtc(file).AddSeconds(-17));
            Check(version != Read(null, false, 200, 0, size, "HEAD"), "change invalidates version");
            size = Block-1;
            File.WriteAllBytes(file, bytes.AsSpan(0, size));
            Read("bytes=0-", true, 206, 0, size);
            Read(null, false, 200, 0, size);
            size = 0;
            File.WriteAllBytes(file, Array.Empty<byte>());
            Read("bytes=0-", true, 416, 0, 0);
            Read(null, false, 200, 0, 0);
            Console.WriteLine($"Media range checks passed: {checks}");
        }
        finally { File.Delete(file); }
    }
}
