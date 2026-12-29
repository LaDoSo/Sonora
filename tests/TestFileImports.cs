global using System.Threading;
using System.Collections.Concurrent;
using Sonora;

// FileImports belongs to one UI thread. Pump its real continuations without opening a window.
internal sealed class TestFileImports : SynchronizationContext
{
    private readonly BlockingCollection<Action> posted = new();
    private readonly int owner = Environment.CurrentManagedThreadId;
    private int checks;

    public override void Post(SendOrPostCallback action, object? state) => posted.Add(() => action(state));

    private void Until(Func<bool> complete)
    {
        long deadline = Environment.TickCount64 + 10000;
        while (!complete())
        {
            long left = deadline - Environment.TickCount64;
            if (left <= 0 || !posted.TryTake(out var resume, (int)left))
                throw new TimeoutException("FileImports did not finish the batch");
            resume();
        }
    }

    private void Check(bool ok, string label)
    {
        if (!ok) throw new InvalidDataException(label);
        ++checks;
    }

    private void Run(string dir, string first, string second, string text)
    {
        var missing = Path.Combine(dir, "absent.wav");
        var variant = Path.ChangeExtension(first, ".WAV");
        var results = new List<(string Tag, string[] Paths, Exception? Error, int Thread)>();
        void Submit(FileImports queue, string tag, bool folders, params string[] paths) =>
            queue.Enqueue(paths, folders,
                accepted => results.Add((tag, accepted, null, Environment.CurrentManagedThreadId)),
                error => results.Add((tag, [], error, Environment.CurrentManagedThreadId)));

        var imports = new FileImports(Assets.AcceptPath);
        Submit(imports, "drop", true, missing, second, dir, first, variant, text, second);
        Submit(imports, "picker", false, dir, first, text, second, missing);
        Submit(imports, "empty", false, missing, text, dir);
        Until(() => results.Count >= 3);
        Check(results.Select(r => r.Tag).SequenceEqual(["drop", "picker", "empty"]), "batch order");
        Check(results.All(r => r.Error is null), "unexpected filter error");
        Check(results[0].Paths.SequenceEqual([second, dir, first]), "drop order, folders and duplicates");
        Check(results[1].Paths.SequenceEqual([first, second]), "picker accepts only audio files");
        Check(results[2].Paths.Length == 0, "unsupported entries");
        imports.Reset();

        // Inject one disk error and one rejected spelling. All other paths use the host predicate.
        var fault = new IOException("test read failure");
        imports = new FileImports((path, folders) => path == missing ? throw fault :
            path != variant && Assets.AcceptPath(path, folders));
        Submit(imports, "fault", false, missing);
        Submit(imports, "next", false, variant, first);
        Until(() => results.Count >= 5);
        Check(results[3].Tag == "fault" && ReferenceEquals(results[3].Error, fault), "validation failure");
        Check(results[4].Tag == "next" && results[4].Paths.SequenceEqual([first]), "retry valid spelling after rejection");
        imports.Reset();

        // Reset with a batch waiting behind the active reader. A final read can still succeed,
        // whereas a non-final read must stop before touching the next path.
        void ResetDuringRead(params string[] paths)
        {
            using var entered = new ManualResetEventSlim();
            using var release = new ManualResetEventSlim();
            var calls = new ConcurrentQueue<(string Path, int Thread)>();
            var queue = new FileImports((path, folders) =>
            {
                calls.Enqueue((path, Environment.CurrentManagedThreadId));
                if (path == first)
                {
                    entered.Set();
                    if (!release.Wait(10000)) throw new TimeoutException("read not released");
                }
                return Assets.AcceptPath(path, folders);
            });
            int before = results.Count;
            var old = queue.Page;
            Submit(queue, "in flight", false, paths);
            try
            {
                Check(entered.Wait(10000), "background validation did not start");
                Submit(queue, "queued", true, dir);
                queue.Reset();
                Check(old.IsCancellationRequested && !queue.Page.IsCancellationRequested, "new page token");
                Submit(queue, "new page", false, second);
            }
            finally { release.Set(); }
            Until(() => results.Skip(before).Any(r => r.Tag == "new page"));
            Check(calls.Select(c => c.Path).SequenceEqual([first, second]), "obsolete paths skipped");
            Check(results.Count == before + 1 && results[before].Paths.SequenceEqual([second]), "only the new page receives a reply");
            Check(calls.All(c => c.Thread != owner), "validation runs off owner thread");
            queue.Reset();
        }
        ResetDuringRead(first);
        ResetDuringRead(first, text);
        Check(results.All(r => r.Thread == owner), "all replies return to owner thread");
    }

    public static int Main()
    {
        try
        {
            TestMediaRanges.Main();
            var test = new TestFileImports();
            var previous = Current;
            var dir = Directory.CreateTempSubdirectory("sonora-import-").FullName;
            var first = Path.Combine(dir, "试听 1.wav");
            var second = Path.Combine(dir, "试听 2.flac");
            var text = Path.Combine(dir, "readme.txt");
            try
            {
                SetSynchronizationContext(test);
                foreach (var path in new[] { first, second, text }) File.WriteAllBytes(path, []);
                test.Run(dir, first, second, text);
            }
            finally
            {
                SetSynchronizationContext(previous);
                test.posted.Dispose();
                File.Delete(first);
                File.Delete(second);
                File.Delete(text);
                Directory.Delete(dir);
            }
            Console.WriteLine($"File import checks passed: {test.checks}");
            return 0;
        }
        catch (Exception ex) { Console.Error.WriteLine(ex); return 1; }
    }
}
