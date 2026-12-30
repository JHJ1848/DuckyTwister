using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;

namespace DuckyTwister.Windows;

internal sealed partial class DuckyTwisterForm
{
    private const string FilePrefix = "ducky:file:", UpdatePrefix = "ducky:update:";
    private readonly JavaScriptSerializer transferJson = new() { MaxJsonLength = 200000, RecursionLimit = 4 };
    private readonly Dictionary<string, string> savedFilePaths = new();
    private string? saveId, destination, stagingPath;
    private FileStream? outputFile;
    private long expectedLength;
    private bool replaceApproved;

    private void TransferEvent(string name, object detail)
    {
        if (bridge == null || quitting || IsDisposed || Disposing) return;
        try
        {
            if (IsAppUrl(bridge.Source))
                _ = bridge.ExecuteScriptAsync($"window.dispatchEvent(new CustomEvent('{name}',{{detail:{transferJson.Serialize(detail)}}}))");
        }
        catch (Exception ex) when (ex is InvalidOperationException or COMException) { }
    }

    private void ReceiveTransfer(string message)
    {
        var update = message.StartsWith(UpdatePrefix, StringComparison.Ordinal);
        Dictionary<string, object> command;
        try
        {
            command = transferJson.Deserialize<Dictionary<string, object>>(message.Substring(update ? UpdatePrefix.Length : FilePrefix.Length));
            if (command == null) return;
        }
        catch (Exception ex) when (ex is ArgumentException or InvalidOperationException or FormatException) { return; }
        var action = Field(command, "action");
        if (update)
        {
            if (action == "cancelUpdate") updateCancellation?.Cancel();
            else if (action == "download" && FocusedHere) _ = DownloadUpgrade(command);
            else UpdateStatus("failed");
            return;
        }

        var id = Field(command, "id");
        if (!Regex.IsMatch(id, @"\A[A-Za-z0-9_.:-]{1,100}\z")) return;
        bool ok = false, cancelled = false;
        try
        {
            if (action == "reveal")
            {
                if (!FocusedHere || !savedFilePaths.TryGetValue(id, out var path) || !File.Exists(path)) return;
                var explorer = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.Windows), "explorer.exe");
                using var started = Process.Start(new ProcessStartInfo(explorer, "/select,\"" + path + "\"") { UseShellExecute = false });
                ok = true;
            }
            else if (action == "start")
            {
                if (saveId != null || !FocusedHere || !command.TryGetValue("size", out var size) ||
                    !long.TryParse(size?.ToString(), out var length) || length is < 0 or > 67108864) return;
                string name = Regex.Replace(Field(command, "name"), @"[\x00-\x1f<>:""/\\|?*\u202a-\u202e\u2066-\u2069]", "_").Trim(' ', '.');
                if (name.Length is < 1 or > 240) return;
                using var picker = new SaveFileDialog { FileName = name, CheckPathExists = true, RestoreDirectory = true,
                    OverwritePrompt = true, AddExtension = false, DereferenceLinks = false };
                if (picker.ShowDialog(this) != DialogResult.OK) { cancelled = true; return; }
                destination = picker.FileName;
                replaceApproved = File.Exists(destination);
                if (replaceApproved && (File.GetAttributes(destination) & FileAttributes.ReparsePoint) != 0) return;
                stagingPath = Path.Combine(Path.GetDirectoryName(destination)!, ".ducky-" + Guid.NewGuid().ToString("N") + ".part");
                saveId = id;
                expectedLength = length;
                outputFile = new FileStream(stagingPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
                ok = true;
            }
            else if (id == saveId && outputFile != null)
            {
                if (action == "chunk")
                {
                    var chunk = Convert.FromBase64String(Field(command, "data"));
                    if (chunk.Length > 131072 || outputFile.Length + chunk.Length > expectedLength) throw new InvalidDataException();
                    outputFile.Write(chunk, 0, chunk.Length);
                    ok = true;
                }
                else if (action == "end")
                {
                    if (outputFile.Length != expectedLength) throw new InvalidDataException();
                    outputFile.Dispose();
                    outputFile = null;
                    // Preserve Windows attachment warnings on files received from other users.
                    MarkInternetFile(stagingPath!);
                    if (replaceApproved && File.Exists(destination)) File.Replace(stagingPath!, destination!, null);
                    else File.Move(stagingPath!, destination!);
                    if (savedFilePaths.Count >= 64) savedFilePaths.Remove(savedFilePaths.Keys.First());
                    savedFilePaths[id] = destination!;
                    stagingPath = destination = saveId = null;
                    ok = true;
                }
                else if (action == "cancel") { AbortSave(); cancelled = ok = true; }
            }
        }
        catch (Exception ex) when (PreferenceError(ex) || ex is System.ComponentModel.Win32Exception or NotSupportedException or InvalidDataException)
        {
            if (id == saveId) AbortSave();
        }
        finally { TransferEvent("ducky-file", new { id, action, ok, cancelled }); }
    }

    [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
    private static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateFile(
        string name, uint access, uint share, IntPtr security, uint creation, uint attributes, IntPtr template);

    private static void MarkInternetFile(string path)
    {
        if (path.StartsWith(@"\\") || new DriveInfo(Path.GetPathRoot(path)!).DriveFormat != "NTFS") return;
        using var handle = CreateFile(path + ":Zone.Identifier", 0x40000000, 0, IntPtr.Zero, 2, 0, IntPtr.Zero);
        if (handle.IsInvalid) throw new IOException();
        using var stream = new FileStream(handle, FileAccess.Write);
        using var writer = new StreamWriter(stream);
        writer.Write("[ZoneTransfer]\r\nZoneId=3\r\n");
    }

    private void AbortSave()
    {
        try { outputFile?.Dispose(); if (stagingPath != null) File.Delete(stagingPath); }
        catch (Exception ex) when (PreferenceError(ex)) { }
        outputFile = null;
        stagingPath = destination = saveId = null;
    }
}
