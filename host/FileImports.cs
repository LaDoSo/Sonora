namespace Sonora;

// Owned by one UI thread. Only immutable path strings are passed to the worker.
internal sealed class FileImports(Func<string, bool, bool> accept)
{
    private sealed record Batch(string[] Paths, bool Folders, Action<string[]> Success, Action<Exception> Failure);
    private readonly Queue<Batch> _pending = new();
    private CancellationTokenSource? _page;
    private bool _busy;
    internal CancellationToken Page => (_page ??= new()).Token;

    internal void Reset()
    {
        _pending.Clear();
        _page?.Cancel();
        _page?.Dispose();
        _page = null;
    }

    internal void Enqueue(string[] snapshot, bool folders, Action<string[]> success, Action<Exception> failure)
    {
        _pending.Enqueue(new(snapshot, folders, success, failure));
        if (!_busy) _ = DrainAsync();
    }

    private async Task DrainAsync()
    {
        _busy = true;
        try
        {
            while (_pending.TryDequeue(out var batch))
            {
                var page = Page;
                try
                {
                    var paths = await Task.Run(() => Filter(batch.Paths, batch.Folders, page), page);
                    if (!page.IsCancellationRequested) batch.Success(paths);
                }
                catch (Exception ex)
                {
                    if (!page.IsCancellationRequested) batch.Failure(ex);
                }
            }
        }
        finally { _busy = false; }
    }

    private string[] Filter(string[] paths, bool folders, CancellationToken token)
    {
        var accepted = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        var ordered = new List<string>();
        foreach (string path in paths)
        {
            token.ThrowIfCancellationRequested();
            // A rejected spelling must not suppress a later, valid case variant.
            if (accepted.Contains(path) || !accept(path, folders)) continue;
            accepted.Add(path);
            ordered.Add(path);
        }
        return ordered.ToArray();
    }
}
