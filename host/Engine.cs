using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading.Channels;
using Microsoft.Win32.SafeHandles;

namespace Sonora;

/// <summary>One UTF-8 line channel for both windows. No pipe IO runs on the UI thread.</summary>
internal sealed class Engine : IDisposable
{
    private readonly Channel<string> _stdin = Channel.CreateUnbounded<string>(new UnboundedChannelOptions { SingleReader = true });
    private readonly Process _process;
    private readonly SafeFileHandle? _job;
    private readonly Task _writer;
    private readonly Action<string> _fatal;
    private volatile bool _stopping;
    private int _failed;

    internal Engine(string executable, string data, Action<string> receive, Action<string> fatal)
    {
        _fatal = fatal;
        var utf8 = new UTF8Encoding(false);
        var info = new ProcessStartInfo(executable)
        {
            WorkingDirectory = Path.GetDirectoryName(executable)!,
            UseShellExecute = false,
            CreateNoWindow = true,
            RedirectStandardInput = true, RedirectStandardOutput = true, RedirectStandardError = true,
            StandardInputEncoding = utf8, StandardOutputEncoding = utf8, StandardErrorEncoding = utf8
        };
        info.ArgumentList.Add("--data");
        info.ArgumentList.Add(data);
        info.Environment["PYTHONIOENCODING"] = "utf-8";
        info.Environment["PYTHONUNBUFFERED"] = "1";
        _process = Process.Start(info) ?? throw new InvalidOperationException("无法启动采样引擎。");
        _job = ChildJob.Attach(_process);
        _writer = Task.Run(WriteAsync);
        _ = Task.Run(() => ReadAsync(receive));
    }

    internal void Submit(string json)
    {
        if (_stopping || Volatile.Read(ref _failed) != 0 || !_stdin.Writer.TryWrite(json))
            throw new InvalidOperationException("采样引擎已关闭，请重新启动 Sonora。");
    }

    private async Task WriteAsync()
    {
        try
        {
            using var input = _process.StandardInput;
            input.NewLine = "\n";
            input.AutoFlush = true;
            await foreach (var line in _stdin.Reader.ReadAllAsync()) await input.WriteLineAsync(line);
        }
        catch (Exception ex) { Failed("无法发送请求到采样引擎。" + ex.Message); }
    }

    private async Task<string?> ReadErrorsAsync()
    {
        string? last = null;
        while (await _process.StandardError.ReadLineAsync() is { } line)
            if (!string.IsNullOrWhiteSpace(line)) last = line[..Math.Min(line.Length, 500)];
        return last;
    }

    private async Task ReadAsync(Action<string> receive)
    {
        try
        {
            var diagnostics = ReadErrorsAsync();
            while (await _process.StandardOutput.ReadLineAsync() is { } line)
                if (!string.IsNullOrWhiteSpace(line)) receive(line);
            await _process.WaitForExitAsync();
            var detail = await diagnostics;
            Failed($"采样引擎意外退出（代码 {_process.ExitCode}），请重新启动 Sonora。" + detail);
        }
        catch (Exception ex) { Failed("与采样引擎的连接已断开。" + ex.Message); }
    }

    private void Failed(string message)
    {
        if (!_stopping && Interlocked.Exchange(ref _failed, 1) == 0)
        {
            _stdin.Writer.TryComplete();
            _fatal(message);
        }
    }

    public void Dispose()
    {
        if (_stopping) return;
        _stopping = true;
        _stdin.Writer.TryComplete(); // Drain pending writes, then signal EOF for a clean DB shutdown.
        try
        {
            _writer.Wait(500);
            if (!_process.WaitForExit(1800))
            {
                _process.Kill(entireProcessTree: true);
                _process.WaitForExit(750);
            }
        }
        catch (Exception ex) when (ex is InvalidOperationException or System.ComponentModel.Win32Exception or AggregateException) { }
        finally { _job?.Dispose(); _process.Dispose(); }
    }
}

internal static class ChildJob
{
    [StructLayout(LayoutKind.Sequential)]
    private struct JobLimits
    {
        public long UserTime, JobTime;
        public uint Flags;
        public nuint MinimumWorkingSet, MaximumWorkingSet;
        public uint ActiveProcesses;
        public nuint Affinity;
        public uint PriorityClass, SchedulingClass;
        public ulong ReadOps, WriteOps, OtherOps, ReadBytes, WriteBytes, OtherBytes;
        public nuint ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
    }
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateJobObject(nint security, string? name);
    [DllImport("kernel32.dll")]
    private static extern bool SetInformationJobObject(SafeFileHandle job, int kind, ref JobLimits info, int length);
    [DllImport("kernel32.dll")]
    private static extern bool AssignProcessToJobObject(SafeFileHandle job, SafeProcessHandle process);

    internal static SafeFileHandle? Attach(Process process)
    {
        var job = CreateJobObject(0, null);
        var info = new JobLimits { Flags = 0x2000 }; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
        if (!job.IsInvalid && SetInformationJobObject(job, 9, ref info, Marshal.SizeOf<JobLimits>())
            && AssignProcessToJobObject(job, process.SafeHandle)) return job;
        job.Dispose(); // Restricted parent jobs may not permit nesting. Dispose() also kills explicitly.
        return null;
    }
}
