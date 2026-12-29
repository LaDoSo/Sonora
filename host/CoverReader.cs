using System.Buffers.Binary;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;

namespace Sonora;

/// <summary>Bounded, local, read-only artwork lookup, shared by both windows.</summary>
internal sealed class CoverReader
{
    internal const int BatchLimit = 64, MaxSide = 240;
    private const int MaxAncestors = 4, MaxFileBytes = 12 * 1024 * 1024, MaxPixels = 16 * 1024 * 1024;
    private const int Capacity = 256;
    private static readonly string[] Extensions = [".jpg", ".jpeg", ".png"];
    private static readonly char[] BadName = Path.GetInvalidFileNameChars();
    private static readonly StringComparer PathComparer = StringComparer.OrdinalIgnoreCase;
    private readonly SemaphoreSlim _workers = new(2, 2);
    private readonly record struct Key(string File, long Size, long Stamp);
    private readonly LinkedList<Key> _ages = new();
    private readonly Dictionary<Key, (LinkedListNode<Key> Node, Lazy<string?> Thumb)> _images = new();

    internal async Task<string> ReplyAsync(string id, JsonElement items)
    {
        if (items.ValueKind != JsonValueKind.Array || items.GetArrayLength() > BatchLimit)
            throw new ArgumentException($"封面请求需要数组，每次最多 {BatchLimit} 条。");
        await _workers.WaitAsync().ConfigureAwait(false);
        try
        {
            // Disk access, image codecs and serialization run outside the UI thread.
            return await Task.Run(() =>
            {
                var result = new string?[items.GetArrayLength()];
                var seen = new Dictionary<string, string?>(StringComparer.Ordinal);
                var index = 0;
                foreach (var item in items.EnumerateArray())
                {
                    try { result[index] = Find(item, seen); }
                    catch (Exception ex) when (IsReadError(ex) || ex is InvalidOperationException or JsonException) { }
                    index++;
                }
                return Session.Encode(new { id, ok = true, result });
            }).ConfigureAwait(false);
        }
        finally { _workers.Release(); }
    }

    private static bool IsReadError(Exception ex) => ex is IOException or ArgumentException or UnauthorizedAccessException
        or NotSupportedException or ExternalException or System.Security.SecurityException or OverflowException;

    private static string? Text(JsonElement item, string key) =>
        item.TryGetProperty(key, out var prop) && prop.ValueKind == JsonValueKind.String ? prop.GetString() : null;

    private static string PackKey(string s)
    {
        // The catalogue normalizes underscores and removes distributor tags.
        s = s.Normalize(NormalizationForm.FormKC).Trim();
        int end = s.IndexOf('】');
        if (s.StartsWith('【') && end > 0 && end + 1 < s.Length) s = s[(end + 1)..].Trim();
        if (s.StartsWith("Splice - ", StringComparison.OrdinalIgnoreCase)) s = s[9..];
        return string.Join(' ', s.Replace('_', ' ').Trim(' ', '-').Split(' ', StringSplitOptions.RemoveEmptyEntries));
    }

    private string? Find(JsonElement item, Dictionary<string, string?> seen)
    {
        if (item.ValueKind != JsonValueKind.Object || Text(item, "path") is not { Length: > 3 and <= 4096 } input
            || !Assets.LocalAudioName(input)) return null;
        if (item.TryGetProperty("pack", out var label) && label.ValueKind is not (JsonValueKind.String or JsonValueKind.Null))
            return null;
        var pack = Text(item, "pack")?.Trim() ?? "";
        if (pack.Length > 250 || pack.IndexOfAny(BadName) >= 0 || pack is "." or "..") return null;
        var audio = Path.GetFullPath(input);
        if (!PathComparer.Equals(audio, input.Replace('/', '\\')) || !IsAudioFile(audio)) return null;
        var stem = Path.GetFileNameWithoutExtension(audio);
        var folder = Directory.GetParent(audio);
        var key = PackKey(pack);
        List<DirectoryInfo> levels = [];
        bool matched = false;
        for (int i = 0; i <= MaxAncestors && folder?.Parent != null; i++, folder = folder.Parent)
        {
            levels.Add(folder);
            if (key.Length > 0 && PathComparer.Equals(PackKey(folder.Name), key))
            {
                matched = true;
                break; // Do not inherit a library-wide image beyond the pack.
            }
        }
        foreach (var dir in levels)
        {
            // Never treat the pack argument as a free-form image filename.
            List<string> names = ["cover", "folder", "artwork"];
            if (matched) names.Add(pack);
            if (matched && ReferenceEquals(dir, levels[^1])) names.Add(dir.Name);
            names.Add(stem);
            foreach (var name in names.Distinct(PathComparer))
            foreach (var ext in Extensions)
            {
                var path = Path.Combine(dir.FullName, name + ext);
                if (!seen.TryGetValue(path, out var data)) seen[path] = data = Thumbnail(path);
                if (data is not null) return data;
            }
        }
        return null;
    }

    private static bool IsAudioFile(string path)
    {
        // Walk down from the drive, rejecting junctions before opening descendants.
        int depth = 0;
        for (int i = path.IndexOf('\\', 3); i != -1; i = path.IndexOf('\\', i + 1))
            if (++depth > 64 || (File.GetAttributes(path[..i]) & FileAttributes.ReparsePoint) != 0) return false;
        if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory | FileAttributes.Offline)) != 0)
            return false;
        using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1);
        if (!PathComparer.Equals(path, Assets.PhysicalPath(file)) || file.Length < 16) return false;
        Span<byte> head = stackalloc byte[16];
        file.ReadExactly(head);
        return Path.GetExtension(path).ToLowerInvariant() switch
        {
            ".wav" or ".wave" or ".bwf" or ".rf64" => (head.StartsWith("RIFF"u8) || head.StartsWith("RF64"u8)
                || head.StartsWith("RIFX"u8) || head.StartsWith("BW64"u8)) && head[8..].StartsWith("WAVE"u8),
            ".w64" => head.StartsWith("riff"u8),
            ".aif" or ".aiff" or ".aifc" => head.StartsWith("FORM"u8) && (head[8..].StartsWith("AIFF"u8) || head[8..].StartsWith("AIFC"u8)),
            ".flac" => head.StartsWith("fLaC"u8) || head.StartsWith("ID3"u8),
            ".mp3" => head.StartsWith("ID3"u8) || (head[0] == 255 && (head[1] & 0xe0) == 0xe0),
            ".oga" or ".ogg" or ".opus" => head.StartsWith("OggS"u8),
            ".caf" => head.StartsWith("caff"u8),
            ".au" => head.StartsWith(".snd"u8) || head.StartsWith("dns."u8),
            _ => false
        };
    }

    private string? Thumbnail(string path)
    {
        try
        {
            var file = new FileInfo(path);
            if (!file.Exists || (file.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Offline)) != 0
                || file.Length is < 24 or > MaxFileBytes) return null;
            var key = new Key(path, file.Length, file.LastWriteTimeUtc.Ticks);
            Lazy<string?> thumb;
            lock (_images)
            {
                if (_images.TryGetValue(key, out var entry))
                {
                    _ages.Remove(entry.Node);
                    _ages.AddFirst(entry.Node);
                    thumb = entry.Thumb;
                }
                else
                {
                    if (_images.Count >= Capacity) { _images.Remove(_ages.Last!.Value); _ages.RemoveLast(); }
                    thumb = new(() => Decode(key));
                    _images.Add(key, (_ages.AddFirst(key), thumb));
                }
            }
            // Concurrent requests for the same file share one decode, without locking unrelated images.
            try { return thumb.Value; }
            catch
            {
                lock (_images)
                    if (_images.TryGetValue(key, out var e) && e.Thumb == thumb) { _images.Remove(key); _ages.Remove(e.Node); }
                throw;
            }
        }
        // GDI+ can signal an invalid image using OutOfMemoryException.
        catch (Exception ex) when (IsReadError(ex) || ex is OutOfMemoryException) { return null; }
    }

    // Inspect dimensions before handing compressed bytes to any native decoder.
    private static Size ReadSize(ReadOnlySpan<byte> bytes, bool png)
    {
        if (png)
        {
            ReadOnlySpan<byte> signature = [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 13, 73, 72, 68, 82];
            return bytes.Length >= 24 && bytes.StartsWith(signature)
                ? new(BinaryPrimitives.ReadInt32BigEndian(bytes[16..]), BinaryPrimitives.ReadInt32BigEndian(bytes[20..])) : default;
        }
        if (bytes.Length < 4 || bytes[0] != 255 || bytes[1] != 216) return default;
        int pos = 2;
        while (pos + 4 <= bytes.Length && bytes[pos++] == 255)
        {
            while (pos < bytes.Length && bytes[pos] == 255) pos++;
            if (pos + 3 > bytes.Length) break;
            int marker = bytes[pos++];
            if (marker is 0xda or 0xd9) break;
            int size = BinaryPrimitives.ReadUInt16BigEndian(bytes[pos..]);
            if (size < 2 || size > bytes.Length - pos) break;
            if (marker is 0xc0 or 0xc1 or 0xc2 && size >= 8)
                return new(BinaryPrimitives.ReadUInt16BigEndian(bytes[(pos + 5)..]), BinaryPrimitives.ReadUInt16BigEndian(bytes[(pos + 3)..]));
            pos += size;
        }
        return default;
    }

    private static string? Decode(Key key)
    {
        using var file = new FileStream(key.File, FileMode.Open, FileAccess.Read, FileShare.Read, 4096, FileOptions.SequentialScan);
        if (!PathComparer.Equals(key.File, Assets.PhysicalPath(file)) || file.Length != key.Size
            || File.GetLastWriteTimeUtc(file.SafeFileHandle).Ticks != key.Stamp) throw new IOException("封面文件已更改。");
        var bytes = new byte[(int)key.Size];
        file.ReadExactly(bytes);
        var size = ReadSize(bytes, key.File.EndsWith(".png", StringComparison.OrdinalIgnoreCase));
        if (size.Width is < 1 or > 8192 || size.Height is < 1 or > 8192 || size.Width * size.Height > MaxPixels) return null;
        using var stream = new MemoryStream(bytes, false);
        using var source = Image.FromStream(stream, false, true);
        if (source.Size != size) return null;
        if (source.PropertyIdList.Contains(0x112) && source.GetPropertyItem(0x112)?.Value is { Length: >= 2 } orientation)
        {
            var transform = orientation[0] switch
            {
                2 => RotateFlipType.RotateNoneFlipX, 3 => RotateFlipType.Rotate180FlipNone, 4 => RotateFlipType.Rotate180FlipX,
                5 => RotateFlipType.Rotate90FlipX, 6 => RotateFlipType.Rotate90FlipNone, 7 => RotateFlipType.Rotate270FlipX,
                8 => RotateFlipType.Rotate270FlipNone, _ => RotateFlipType.RotateNoneFlipNone
            };
            if (transform != RotateFlipType.RotateNoneFlipNone) source.RotateFlip(transform);
        }
        var scale = Math.Min(1, (double)MaxSide / Math.Max(source.Width, source.Height));
        using var thumb = new Bitmap(Math.Max(1, (int)Math.Round(source.Width * scale)),
            Math.Max(1, (int)Math.Round(source.Height * scale)), PixelFormat.Format24bppRgb);
        using (var g = Graphics.FromImage(thumb))
        {
            g.Clear(Color.FromArgb(24, 24, 29));
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.DrawImage(source, new Rectangle(0, 0, thumb.Width, thumb.Height), 0, 0, source.Width, source.Height, GraphicsUnit.Pixel);
        }
        using var jpeg = new MemoryStream();
        thumb.Save(jpeg, ImageFormat.Jpeg);
        return "data:image/jpeg;base64," + Convert.ToBase64String(jpeg.GetBuffer(), 0, (int)jpeg.Length);
    }
}
