using System.Runtime.InteropServices;

namespace Sonora;

internal sealed partial class HostWindow
{
    [DllImport("user32.dll")] private static extern bool ReleaseCapture();
    [DllImport("user32.dll")] private static extern nint SendMessageW(nint hwnd, int message, nint w, nint l);
    [DllImport("user32.dll")] private static extern bool SetForegroundWindow(nint hwnd);
    [DllImport("user32.dll")] private static extern bool ShowWindow(nint hwnd, int command);
    [DllImport("dwmapi.dll")] private static extern int DwmSetWindowAttribute(nint hwnd, int attribute, ref int value, int size);

    [StructLayout(LayoutKind.Sequential)]
    private struct MinMaxInfo
    {
        public Point reserved, maxSize, maxPosition, minTrackSize, maxTrackSize;
    }

    protected override CreateParams CreateParams
    {
        get
        {
            var cp = base.CreateParams;
            // Keep resizing, keyboard system menu, snap, minimize and maximize with a custom client area.
            cp.Style |= 0x00040000 | 0x00080000 | 0x00010000 | 0x00020000;
            return cp;
        }
    }

    private void SetInitialSize(Rectangle area, int dpi)
    {
        int Scale(int n) => (int)Math.Round(n * dpi / 96.0);
        MinimumSize = MinSize(area, dpi);
        var width = Math.Min(Scale(_mini ? 540 : 1440), Math.Max(MinimumSize.Width, area.Width - Scale(40)));
        var height = Math.Min(Scale(_mini ? 655 : 930), Math.Max(MinimumSize.Height, area.Height - Scale(36)));
        int x = _mini ? Math.Max(area.Left, area.Right - width - Scale(26)) : area.Left + (area.Width - width) / 2;
        Bounds = new Rectangle(x, area.Top + (area.Height - height) / 2, width, height);
        UpdateFrame();
    }

    private Size MinSize(Rectangle area, int dpi) => new(Math.Min(area.Width, (_mini ? 460 : 940) * dpi / 96),
        Math.Min(area.Height, (_mini ? 490 : 630) * dpi / 96));

    protected override void OnHandleCreated(EventArgs e)
    {
        base.OnHandleCreated(e);
        int dark = 1;
        _ = DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int)); // DWMWA_USE_IMMERSIVE_DARK_MODE
        int corner = 2; // DWMWCP_ROUND
        _ = DwmSetWindowAttribute(Handle, 33, ref corner, sizeof(int)); // DWMWA_WINDOW_CORNER_PREFERENCE
        int borderNone = unchecked((int)0xFFFFFFFE); // DWMWA_COLOR_NONE
        _ = DwmSetWindowAttribute(Handle, 34, ref borderNone, sizeof(int)); // DWMWA_BORDER_COLOR
    }

    internal void ApplyThemeColor(string? hex)
    {
        if (string.IsNullOrEmpty(hex) || hex.Length != 7 || hex[0] != '#') return;
        try
        {
            var c = ColorTranslator.FromHtml(hex);
            if (BackColor != c) { BackColor = c; Invalidate(); }
            if (_web is not null) _web.DefaultBackgroundColor = c;
            int dark = (c.R * 299 + c.G * 587 + c.B * 114) < 128000 ? 1 : 0;
            if (IsHandleCreated) _ = DwmSetWindowAttribute(Handle, 20, ref dark, sizeof(int));
        }
        catch { }
    }

    protected override void OnDpiChanged(DpiChangedEventArgs e)
    {
        base.OnDpiChanged(e);
        MinimumSize = MinSize(Screen.FromRectangle(e.SuggestedRectangle).WorkingArea, e.DeviceDpiNew);
        UpdateFrame();
    }

    protected override void OnResize(EventArgs e)
    {
        base.OnResize(e);
        UpdateFrame();
    }

    private void UpdateFrame()
    {
        int inset = WindowState == FormWindowState.Normal ? Math.Max(2, (int)Math.Round(2 * DeviceDpi / 96.0)) : 0;
        if (Padding.Left != inset) Padding = new Padding(inset);
    }

    internal void Reveal()
    {
        if (IsDisposed) return;
        if (WindowState == FormWindowState.Minimized) ShowWindow(Handle, 9); // SW_RESTORE, also preserves maximized state.
        Show();
        BringToFront();
        Activate();
        SetForegroundWindow(Handle);
        _web.Focus();
    }

    private void MoveWindowByMouse()
    {
        if ((MouseButtons & MouseButtons.Left) == 0) return;
        var p = Cursor.Position;
        ReleaseCapture();
        SendMessageW(Handle, 0xA1, 2, ((p.Y & 0xffff) << 16) | (p.X & 0xffff));
    }

    protected override void WndProc(ref Message m)
    {
        switch (m.Msg)
        {
            case 0x0083: // WM_NCCALCSIZE
                m.Result = 0;
                return;
            case 0x0085: // WM_NCPAINT - suppress legacy Win32 3D thick-frame white border
                m.Result = 0;
                return;
            case 0x0086: // WM_NCACTIVATE - prevent legacy non-client border repaint on focus/blur
                m.Result = 1;
                return;
            case 0x0024 when m.LParam != 0: // WM_GETMINMAXINFO
                base.WndProc(ref m);
                var screen = Screen.FromHandle(m.HWnd);
                var area = screen.WorkingArea;
                var sizes = Marshal.PtrToStructure<MinMaxInfo>(m.LParam);
                sizes.maxPosition = new Point(area.Left - screen.Bounds.Left, area.Top - screen.Bounds.Top);
                sizes.maxSize = new Point(area.Width, area.Height);
                Marshal.StructureToPtr(sizes, m.LParam, false);
                return;
            case 0x0084 when WindowState == FormWindowState.Normal: // WM_NCHITTEST
                var packed = (long)m.LParam;
                var p = PointToClient(new Point((short)(packed & 0xffff), (short)((packed >> 16) & 0xffff)));
                int edge = Math.Max(4, Padding.Left * 2);
                int corner = edge * 3;
                bool left = p.X < edge, right = p.X >= ClientSize.Width - edge;
                bool top = p.Y < edge, bottom = p.Y >= ClientSize.Height - edge;
                if (left || right || top || bottom)
                {
                    bool nearLeft = p.X < corner, nearRight = p.X >= ClientSize.Width - corner;
                    if (p.Y < corner) m.Result = nearLeft ? 13 : nearRight ? 14 : 12;
                    else if (p.Y >= ClientSize.Height - corner) m.Result = nearLeft ? 16 : nearRight ? 17 : 15;
                    else m.Result = left ? 10 : 11;
                    return;
                }
                break;
        }
        base.WndProc(ref m);
    }
}
