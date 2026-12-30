using System.Drawing.Drawing2D;
using System.Runtime.InteropServices;

namespace DuckyTwister.Windows;

// Use normal WinForms menu items for focus, keyboard navigation and accessibility.
// Only their appearance is drawn here. The owner keeps one menu per layout.
internal sealed class TrayMenu : ContextMenuStrip
{
    internal enum Command { Open, Notify, Quiet, Settings, SignOut, Quit }

    private readonly int dpi;
    private readonly string language;
    private readonly bool dark, contrast = SystemInformation.HighContrast;
    private readonly Font body, title, caption;
    private readonly Color ink, muted, line, hover, active;
    private readonly string[] words;
    private readonly Bitmap? mark;
    private readonly ToolStripLabel header;
    private readonly ToolStripMenuItem[] actions = new ToolStripMenuItem[6];
    private bool connected;
    protected override Padding DefaultPadding => new Padding(Px(6));
    private int Px(int value) => (int)Math.Round(value * dpi / 96d);

    [DllImport("user32.dll")] private static extern IntPtr MonitorFromPoint(Point point, uint flags);
    [DllImport("shcore.dll")] private static extern int GetDpiForMonitor(IntPtr monitor, int kind, out uint x, out uint y);

    internal static int MonitorDpi(Point point, int fallback)
    {
        try
        {
            if (GetDpiForMonitor(MonitorFromPoint(point, 2), 0, out var x, out _) == 0 && x is >= 96 and <= 768)
                return (int)x;
        }
        catch (DllNotFoundException) { }
        catch (EntryPointNotFoundException) { }
        return fallback;
    }

    internal bool Matches(string lang, int scale, bool night) =>
        language == lang && dpi == scale && dark == night && contrast == SystemInformation.HighContrast;

    internal TrayMenu(string lang, int scale, bool night, Icon? icon, Action<Command> fire)
    {
        dpi = scale;
        dark = night;
        language = lang;
        words = DesktopText.Words(lang);
        mark = icon?.ToBitmap();
        Color Tone(int light, int deep, Color system) =>
            contrast ? system : Color.FromArgb(unchecked((int)0xff000000) | (dark ? deep : light));
        BackColor = Tone(0xfcfcfd, 0x212123, SystemColors.Menu);
        ink = Tone(0x1c1c1e, 0xf5f5f7, SystemColors.MenuText);
        muted = Tone(0x646469, 0xb4b4ba, SystemColors.GrayText);
        line = Tone(0xe1e1e5, 0x39393d, SystemColors.MenuText);
        hover = Tone(0xededf0, 0x363639, SystemColors.Highlight);
        active = Tone(0xe3e3e7, 0x424245, SystemColors.Highlight);
        var family = lang switch
        {
            "zh-CN" => "Microsoft YaHei UI", "zh-TW" => "Microsoft JhengHei UI",
            "ja" => "Yu Gothic UI", "ko" => "Malgun Gothic", _ => "Segoe UI"
        };
        body = new Font(family, Px(14), FontStyle.Regular, GraphicsUnit.Pixel);
        title = new Font(family, Px(15), FontStyle.Bold, GraphicsUnit.Pixel);
        caption = new Font(family, Px(12), FontStyle.Regular, GraphicsUnit.Pixel);
        Font = body;
        AutoSize = ShowItemToolTips = ShowImageMargin = ShowCheckMargin = CanOverflow = false;
        DropShadowEnabled = true;
        LayoutStyle = ToolStripLayoutStyle.VerticalStackWithOverflow;
        Padding = new Padding(Px(6));
        Renderer = new Surface(this);
        int width = Math.Max(Px(220), words.Skip(2).Take(6).Max(t => TextRenderer.MeasureText(t, body).Width) + Px(110));
        width = Math.Max(width, Px(86) + TextRenderer.MeasureText(DesktopText.Brand(lang), title).Width +
            Math.Max(TextRenderer.MeasureText(words[0], caption).Width, TextRenderer.MeasureText(words[1], caption).Width));
        int height = Padding.Vertical;
        void Add(ToolStripItem item, int h)
        {
            item.AutoSize = false;
            item.Margin = Padding.Empty;
            item.Padding = Padding.Empty;
            // DropDownMenu lays out menu items from x=0, unlike labels.
            item.Size = new Size(item is Row ? width + Padding.Horizontal : width, Px(h));
            item.Overflow = ToolStripItemOverflow.Never;
            Items.Add(item);
            height += Px(h);
        }

        SuspendLayout();
        header = new ToolStripLabel { AccessibleRole = AccessibleRole.StaticText };
        header.Paint += (_, e) => PaintHeader(e.Graphics, header.Bounds.Size);
        Add(header, 44);
        for (int i = 0; i < actions.Length; i++)
        {
            if (i == 0 || i == 4) Add(new ToolStripSeparator(), 11);
            var command = (Command)i;
            var item = actions[i] = new Row(this, command, words[i + 2]);
            item.Click += (_, _) => fire(command);
            Add(item, 38);
        }
        Size = new Size(width + Padding.Horizontal, height);
        ResumeLayout(true);
        using var outline = Rounded(0, 0, Width, Height, Px(12));
        Region = new Region(outline);
    }

    internal void RefreshState(bool signedIn, bool online, bool notify, bool dnd)
    {
        connected = online;
        header.AccessibleName = DesktopText.Brand(language) + " · " + words[online ? 0 : 1];
        for (int i = 1; i <= 4; i++) actions[i].Enabled = signedIn;
        actions[(int)Command.Notify].Checked = signedIn && notify;
        actions[(int)Command.Quiet].Checked = signedIn && dnd;
        Invalidate(true);
    }

    internal void OpenAt(Point point)
    {
        var area = Screen.FromPoint(point).WorkingArea;
        int x = point.X + Width + Px(4) <= area.Right ? point.X + Px(4) : point.X - Width - Px(4);
        int y = point.Y + Height + Px(4) <= area.Bottom ? point.Y + Px(4) : point.Y - Height - Px(4);
        Show(new Point(Math.Max(area.Left, Math.Min(x, area.Right - Width)),
            Math.Max(area.Top, Math.Min(y, area.Bottom - Height))));
    }

    protected override void Dispose(bool disposing)
    {
        base.Dispose(disposing);
        if (disposing) { mark?.Dispose(); body.Dispose(); title.Dispose(); caption.Dispose(); }
    }

    private static GraphicsPath Rounded(float left, float top, float w, float h, float r)
    {
        var path = new GraphicsPath();
        float d = r * 2;
        path.AddArc(left, top, d, d, 180, 90);
        path.AddArc(left + w - d, top, d, d, 270, 90);
        path.AddArc(left + w - d, top + h - d, d, d, 0, 90);
        path.AddArc(left, top + h - d, d, d, 90, 90);
        path.CloseFigure();
        return path;
    }

    private sealed class Surface(TrayMenu menu) : ToolStripRenderer
    {
        protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e) => e.Graphics.Clear(menu.BackColor);
        protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
        {
            e.Graphics.SmoothingMode = SmoothingMode.AntiAlias;
            using var pen = new Pen(menu.line);
            using var edge = Rounded(.5f, .5f, menu.Width - 1, menu.Height - 1, menu.Px(12));
            e.Graphics.DrawPath(pen, edge);
        }
        protected override void OnRenderSeparator(ToolStripSeparatorRenderEventArgs e)
        {
            using var pen = new Pen(menu.line);
            int y = e.Item.Height / 2;
            e.Graphics.DrawLine(pen, menu.Px(13), y, e.Item.Width - menu.Px(13), y);
        }
    }

    private const TextFormatFlags TextFlags = TextFormatFlags.NoPadding | TextFormatFlags.VerticalCenter |
        TextFormatFlags.SingleLine | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix;

    private void PaintHeader(Graphics g, Size size)
    {
        int h = size.Height, w = size.Width;
        if (mark != null)
        {
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.DrawImage(mark, new Rectangle(Px(10), (h - Px(26)) / 2, Px(26), Px(26)));
        }
        string status = words[connected ? 0 : 1];
        int sw = TextRenderer.MeasureText(status, caption, Size.Empty, TextFlags & ~TextFormatFlags.EndEllipsis).Width;
        int x = w - Px(12) - sw;
        TextRenderer.DrawText(g, DesktopText.Brand(language), title, new Rectangle(Px(45), 0, x - Px(64), h), ink, TextFlags);
        g.SmoothingMode = SmoothingMode.AntiAlias;
        using var dot = new SolidBrush(connected && !contrast ? Color.FromArgb(43, 181, 123) : muted);
        g.FillEllipse(dot, x - Px(12), (h - Px(7)) / 2, Px(7), Px(7));
        TextRenderer.DrawText(g, status, caption, new Rectangle(x, 0, sw + Px(8), h), muted, TextFlags & ~TextFormatFlags.EndEllipsis);
    }

    private sealed class Row(TrayMenu menu, Command command, string text) : ToolStripMenuItem(text)
    {
        protected override void OnPaint(PaintEventArgs e) => menu.PaintRow(e.Graphics, this, command);
    }

    private void PaintRow(Graphics g, ToolStripMenuItem row, Command action)
    {
        int inset = Px(6), w = row.Width, h = row.Height;
        bool selected = row.Enabled && (row.Selected || row.Pressed);
        bool toggle = action is Command.Notify or Command.Quiet;
        var color = !row.Enabled ? muted : selected && contrast ? SystemColors.HighlightText : ink;
        g.SmoothingMode = SmoothingMode.AntiAlias;
        if (selected)
        {
            using var fill = new SolidBrush(row.Pressed ? active : hover);
            using var path = Rounded(inset, 0, w - 2 * inset, h, Px(7));
            g.FillPath(fill, path);
        }
        TextRenderer.DrawText(g, row.Text, body, new Rectangle(inset + Px(45), 0, w - 2 * inset - Px(toggle ? 96 : 54), h), color, TextFlags);
        var state = g.Save();
        g.TranslateTransform(inset + Px(13), (h - Px(20)) / 2f);
        g.ScaleTransform(dpi / 96f, dpi / 96f);
        using var pen = new Pen(color, 1.55f) { StartCap = LineCap.Round, EndCap = LineCap.Round, LineJoin = LineJoin.Round };
        DrawSymbol(g, pen, action);
        g.Restore(state);
        if (!toggle) return;
        int width = Px(30), height = Px(17), left = w - width - Px(12) - inset, top = (h - height) / 2;
        using var track = Rounded(left, top, width, height, height / 2f);
        using var fillTrack = new SolidBrush(row.Checked ? color : contrast ? SystemColors.Menu : dark ? Color.FromArgb(85,85,90) : Color.FromArgb(200,200,206));
        g.FillPath(fillTrack, track);
        if (contrast) { using var edge = new Pen(color); g.DrawPath(edge, track); }
        using var thumb = new SolidBrush(row.Checked ? BackColor : contrast ? color : Color.White);
        int gap = Px(2);
        g.FillEllipse(thumb, left + gap + (row.Checked ? width - height : 0), top + gap, height - gap * 2, height - gap * 2);
    }

    private static void DrawSymbol(Graphics g, Pen p, Command command)
    {
        switch (command)
        {
            case Command.Open:
                using (var box = Rounded(2, 3, 16, 14, 3)) g.DrawPath(p, box);
                g.DrawLine(p, 7, 3, 7, 17);
                break;
            case Command.Notify:
                using (var bell = new GraphicsPath())
                {
                    bell.AddBezier(2.8f, 14, 6, 10, 2.5f, 3, 10, 2);
                    bell.AddBezier(10, 2, 17.5f, 3, 14, 10, 17.2f, 14);
                    bell.CloseFigure();
                    g.DrawPath(p, bell);
                }
                g.DrawArc(p, 8, 14, 4, 4, 25, 130);
                break;
            case Command.Quiet:
                g.DrawBezier(p, 8, 2, -2, 5, 2, 22, 14, 17);
                g.DrawBezier(p, 14, 17, 16, 16, 17, 15, 18, 12);
                g.DrawBezier(p, 18, 12, 11, 15, 5, 9, 8, 2);
                break;
            case Command.Settings:
                g.DrawLine(p, 2, 6, 5, 6);
                g.DrawEllipse(p, 5, 3.5f, 5, 5);
                g.DrawLine(p, 10, 6, 18, 6);
                g.DrawLine(p, 2, 14, 10, 14);
                g.DrawEllipse(p, 10, 11.5f, 5, 5);
                g.DrawLine(p, 15, 14, 18, 14);
                break;
            case Command.SignOut:
                g.DrawLines(p, new Point[] { new(8, 3), new(3, 3), new(3, 17), new(8, 17) });
                g.DrawLine(p, 8, 10, 18, 10);
                g.DrawLines(p, new Point[] { new(14, 6), new(18, 10), new(14, 14) });
                break;
            case Command.Quit:
                g.DrawArc(p, 2.5f, 3, 15, 15, -48, 276);
                g.DrawLine(p, 10, 2, 10, 9);
                break;
        }
    }
}
