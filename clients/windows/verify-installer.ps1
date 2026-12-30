param([switch]$UnicodePath, [switch]$InPlace, [switch]$Isolated)
$ErrorActionPreference = 'Stop'
$client = (Get-Item -LiteralPath $PSScriptRoot).FullName
$out = Join-Path $client $(if ($Isolated) { 'out\isolated' } else { 'out' })
$artifacts = Join-Path $client '..\..\artifacts\windows'
$oldInstaller = Join-Path $artifacts 'Ducky Twister-0.3.0-windows-x64.exe'
$oldPortable = Join-Path $artifacts 'Ducky Twister-0.3.0-windows-x64-portable.zip'
$stage = Join-Path $out 'stage'
$meta = Join-Path $stage 'site\build.json'
$version = Get-Content -LiteralPath $meta -Raw | ConvertFrom-Json
$name = 'Ducky Twister-0.6.0-windows-x64.exe'
$installer = Join-Path $(if ($Isolated) { Join-Path $out 'windows' } else { $artifacts }) $name
if ([Diagnostics.FileVersionInfo]::GetVersionInfo([IO.Path]::GetFullPath($installer)).FileVersion -ne "0.6.0.$($version.build)") {
    throw '需要匹配构建号的 0.6.0 安装程序'
}
$check = Join-Path $out ('verify-' + [Guid]::NewGuid().ToString('N'))
$temp = Join-Path $check 'temp'
$first = Join-Path $check $(if ($UnicodePath) { '太鸟 测试目录' } else { 'original' })
$other = Join-Path $check '另一份 Ducky'
$old = Join-Path $check 'portable'
$completed = $false
$sentinel = 'Keep unknown files and data intact.'
$marker = '.duckytwister-preview-install'

function Invoke-Setup([string]$Path, [string]$Mode, [int]$Expected = 0, [string]$Fault = '') {
    if (-not [IO.Path]::GetFullPath($Path).StartsWith($check + '\', [StringComparison]::OrdinalIgnoreCase)) {
        throw "拒绝访问隔离目录之外的路径 $Path"
    }
    $exe = $installer
    $arguments = '/S /TEST="' + $Path + '"'
    switch ($Mode) {
        'legacy' { $exe = $oldInstaller }
        'previous105' { $exe = Join-Path $artifacts 'Ducky Twister-0.5.0-windows-x64.exe' }
        'previous' { $exe = Join-Path $artifacts 'Ducky Twister-0.4.0-windows-x64-r4.exe' }
        'fresh' { }
        'upgrade' { $arguments = '/S /TESTUPGRADE="' + $Path + '"' }
        'remove' { $exe = Join-Path $Path 'Uninstall.exe'; $arguments = '/S' }
        'inplace' { $exe = Join-Path $Path 'Uninstall.exe'; $arguments = '/S _?=' + $Path }
        default { throw "无效测试模式 $Mode" }
    }
    $info = [Diagnostics.ProcessStartInfo]::new([IO.Path]::GetFullPath($exe))
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.WindowStyle = 'Hidden'
    $info.WorkingDirectory = $check
    $info.Arguments = $arguments
    $info.Environment['TEMP'] = $temp
    $info.Environment['TMP'] = $temp
    $info.Environment['DUCKYTWISTER_TEST_ONLY'] = $Path
    $info.Environment['DUCKYTWISTER_TEST_ABORT'] = $Fault
    $process = [Diagnostics.Process]::Start($info)
    try {
        if (-not $process.WaitForExit(30000)) {
            $process.Kill($true)
            throw "测试进程超时 $Mode"
        }
        if ($process.ExitCode -ne $Expected) { throw "$Mode $Fault 返回 $($process.ExitCode)，预期 $Expected，目录 $Path" }
    } finally { $process.Dispose() }
    if ($Mode -eq 'remove') {
        $until = [DateTime]::UtcNow.AddSeconds(15)
        # The NSIS parent exits before its temporary child finishes both file and directory cleanup.
        $last = if ($Path -eq $other) { $Path } else { $exe }
        $journals = Join-Path $temp 'DuckyTwister-setup'
        while ([DateTime]::UtcNow -lt $until) {
            if (-not (Test-Path -LiteralPath $last) -and
                -not (Get-ChildItem -LiteralPath $journals -File -Force -ErrorAction SilentlyContinue)) { break }
            Start-Sleep -Milliseconds 100
        }
        if (Test-Path -LiteralPath $last) { throw "卸载临时副本未能移除 $last" }
    }
}

function Assert-Payload([string]$Source, [string]$Target) {
    foreach ($file in Get-ChildItem -LiteralPath $Source -File -Recurse) {
        $relative = [IO.Path]::GetRelativePath($Source, $file.FullName)
        $copy = Join-Path $Target $relative
        if ((Get-FileHash -LiteralPath $copy).Hash -ne (Get-FileHash -LiteralPath $file.FullName).Hash) {
            throw "文件不符 $copy"
        }
    }
}

function Assert-Kept([string]$File) {
    if ((Get-Content -LiteralPath $File -Raw) -ne $sentinel) { throw "用户文件被修改 $File" }
}

# Map the actual old executable exactly as a Windows PE image. No entry
# point is called and no browser data, app window or personal profile is opened.
if (-not ('DuckyTestImage' -as [type])) {
    Add-Type -TypeDefinition @"
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
public sealed class DuckyTestImage : IDisposable {
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr LoadLibraryEx(string path, IntPtr file, uint flags);
    [DllImport("kernel32.dll")]
    static extern bool FreeLibrary(IntPtr handle);
    delegate bool Enumerate(IntPtr module, IntPtr type, IntPtr name, IntPtr context);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern bool EnumResourceNames(IntPtr module, IntPtr type, Enumerate callback, IntPtr context);
    [DllImport("kernel32.dll", CharSet=CharSet.Unicode)]
    static extern IntPtr FindResource(IntPtr module, IntPtr name, IntPtr type);
    [DllImport("kernel32.dll")] static extern IntPtr LoadResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll")] static extern int SizeofResource(IntPtr module, IntPtr resource);
    [DllImport("kernel32.dll")] static extern IntPtr LockResource(IntPtr resource);
    public static void CheckIcons(string program, string logo) {
        byte[] ico = System.IO.File.ReadAllBytes(logo);
        var expected = new System.Collections.Generic.HashSet<string>();
        for (int i=0; i < BitConverter.ToUInt16(ico, 4); ++i) {
            int record = 6 + i*16;
            expected.Add(Convert.ToBase64String(ico, BitConverter.ToInt32(ico, record+12), BitConverter.ToInt32(ico, record+8)));
        }
        using (var image = new DuckyTestImage(program)) {
            EnumResourceNames(image.handle, new IntPtr(3), (module, type, name, context) => {
                IntPtr resource = FindResource(module, name, type);
                var bytes = new byte[SizeofResource(module, resource)];
                Marshal.Copy(LockResource(LoadResource(module, resource)), bytes, 0, bytes.Length);
                expected.Remove(Convert.ToBase64String(bytes));
                return true;
            }, IntPtr.Zero);
        }
        if (expected.Count > 0) throw new Exception("Missing " + expected.Count + " brand icon sizes in " + program);
    }
    private IntPtr handle;
    public DuckyTestImage(string path) {
        handle = LoadLibraryEx(path, IntPtr.Zero, 0x20); // LOAD_LIBRARY_AS_IMAGE_RESOURCE
        if (handle == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
    }
    public void Dispose() {
        if (handle != IntPtr.Zero) FreeLibrary(handle);
        handle = IntPtr.Zero;
    }
}
"@
}

New-Item -ItemType Directory -Path $temp, $first -Force | Out-Null
try {
    foreach ($base in @(
        @{ Name = '0.5.0'; Mode = 'previous105' },
        @{ Name = '0.4.0 R4'; Mode = 'previous' }
    )) {
        $previousCopy = Join-Path $check ($base.Name + ' upgrade')
        Invoke-Setup $previousCopy $base.Mode
        $previousId = Get-Content -LiteralPath (Join-Path $previousCopy '.duckytwister-files') -First 1
        $draft = Join-Path $previousCopy 'untracked-draft.txt'
        Set-Content -LiteralPath $draft -Value $sentinel -NoNewline
        Invoke-Setup $previousCopy upgrade
        Assert-Payload $stage $previousCopy
        Assert-Kept $draft
        if ((Get-Content -LiteralPath (Join-Path $previousCopy '.duckytwister-files') -First 1) -cne $previousId) {
            throw '升级后安装身份改变'
        }
        Invoke-Setup $previousCopy remove
        Assert-Kept $draft
        Write-Host "$($base.Name) → 0.6.0 原目录升级、安装身份与未知文件保留通过。"
    }
    Expand-Archive -LiteralPath $oldPortable -DestinationPath $old
    Invoke-Setup $first legacy
    Assert-Payload $old $first
    $db = Join-Path $first 'chat.sqlite'
    $unknown = Join-Path $first 'site\user.txt'
    Set-Content -LiteralPath $db, $unknown -Value $sentinel -NoNewline
    $legacyUninstall = Join-Path $first 'Uninstall.exe'
    $bytes = [IO.File]::ReadAllBytes($legacyUninstall)
    try {
        Set-Content -LiteralPath $legacyUninstall -Value $sentinel -NoNewline
        Invoke-Setup $first upgrade 31
        Assert-Kept $legacyUninstall
    } finally { [IO.File]::WriteAllBytes($legacyUninstall, $bytes) }
    Invoke-Setup $first upgrade 34 'space'
    Assert-Payload $old $first
    $lock = [IO.File]::Open((Join-Path $first 'DuckyTwister.exe'), 'Open', 'Read', 'None')
    try { Invoke-Setup $first upgrade 32 } finally { $lock.Dispose() }
    $lock = [IO.File]::Open((Join-Path $first 'DuckyTwister.exe'), 'Open', 'Read', 'Read')
    try { Invoke-Setup $first upgrade 32 } finally { $lock.Dispose() }
    Assert-Payload $old $first
    # 0.3.0 has no per-directory gate. Windows may replace its mapped
    # image and still reject deletion of the renamed executable.
    $image = [DuckyTestImage]::new((Join-Path $first 'DuckyTwister.exe'))
    try {
        Invoke-Setup $first upgrade 32
        Assert-Payload $old $first
        if ((Test-Path -LiteralPath (Join-Path $first '.duckytwister-files')) -or
            (Get-ChildItem -LiteralPath $first -Force -Filter '.ducky-*') -or
            (Get-ChildItem -LiteralPath (Join-Path $temp 'DuckyTwister-setup') -Force -File -ErrorAction SilentlyContinue)) {
            throw '旧版映像正在使用时不应先替换文件或写入事务'
        }
    } finally { $image.Dispose() }
    Invoke-Setup $first upgrade 30 'io'
    Assert-Payload $old $first
    Invoke-Setup $first upgrade 35 'interrupt'
    Invoke-Setup $first upgrade 34 'space'
    Assert-Payload $old $first

    # The first installer was able to commit a replacement and then returned
    # a generic error deleting the mapped backup. Recreate its .done state.
    $legacyHash = (Get-FileHash -LiteralPath (Join-Path $first 'DuckyTwister.exe')).Hash
    $journals = Join-Path $temp 'DuckyTwister-setup'
    Invoke-Setup $first upgrade 35 'committed'
    $backup = @(Get-ChildItem -LiteralPath $first -Directory -Force -Filter '.ducky-*' |
        ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -File -Filter 'old-*' } |
        Where-Object { (Get-FileHash -LiteralPath $_.FullName).Hash -eq $legacyHash })
    if ($backup.Count -ne 1) { throw '未找到旧程序备份' }
    $image = [DuckyTestImage]::new($backup[0].FullName)
    try {
        Invoke-Setup $first upgrade 32
        Assert-Payload $stage $first
        Assert-Kept $db
        if (@(Get-ChildItem -LiteralPath $journals -File -Force -Filter '.done-*').Count -ne 1 -or
            (Get-ChildItem -LiteralPath $journals -File -Force -Filter '.pending-*')) {
            throw '清理被占用时应保留原完成记录，不能叠加新事务'
        }
    } finally { $image.Dispose() }
    Invoke-Setup $first upgrade
    Assert-Payload $stage $first
    if ((Get-ChildItem -LiteralPath $first -Force -Filter '.ducky-*') -or
        (Get-ChildItem -LiteralPath $journals -File -Force)) { throw '释放映像后未能恢复之前的安装' }
    # A reader can acquire a backup after the commit. The installer should
    # succeed, preserve recovery evidence, then retry cleanup on the next run.
    Invoke-Setup $first upgrade 0 'late-lock'
    Assert-Payload $stage $first
    if (@(Get-ChildItem -LiteralPath $journals -File -Force -Filter '.done-*').Count -ne 1) {
        throw '安装完成后的临时占用没有留下可恢复记录'
    }
    $held = @(Get-ChildItem -LiteralPath $first -Directory -Force -Filter '.ducky-*' |
        ForEach-Object { Get-ChildItem -LiteralPath $_.FullName -File -Filter 'old-*' } |
        Where-Object { (Get-FileHash -LiteralPath $_.FullName).Hash -eq (Get-FileHash -LiteralPath (Join-Path $stage 'DuckyTwister.exe')).Hash })
    if ($held.Count -ne 1) { throw '暂时占用的原文件丢失' }
    $original = [IO.File]::ReadAllBytes($held[0].FullName)
    try {
        Set-Content -LiteralPath $held[0].FullName -Value $sentinel -NoNewline
        Invoke-Setup $first upgrade 31
        Assert-Kept $held[0].FullName
    } finally { [IO.File]::WriteAllBytes($held[0].FullName, $original) }
    Invoke-Setup $first upgrade
    if ((Get-ChildItem -LiteralPath $first -Force -Filter '.ducky-*') -or
        (Get-ChildItem -LiteralPath $journals -File -Force)) { throw '延迟清理未完成' }
    if ([Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $first 'DuckyTwister.exe')).FileVersion -ne "0.6.0.$($version.build)") {
        throw '升级后版本不符'
    }
    Invoke-Setup $other fresh 0 'shortcut'
    Invoke-Setup $first upgrade
    Assert-Payload $stage $first
    Assert-Payload $stage $other
    $logo = [IO.Path]::GetFullPath((Join-Path $client '..\..\assets\icon.ico'))
    foreach ($program in @($installer, (Join-Path $first 'DuckyTwister.exe'), (Join-Path $first 'Uninstall.exe'))) {
        [DuckyTestImage]::CheckIcons([IO.Path]::GetFullPath($program), $logo)
    }
    Write-Host '安装器、主程序与卸载器的各尺寸图标均与 assets/icon.ico 一致。'
    if ((Get-Content (Join-Path $first '.duckytwister-files') -First 1) -eq
        (Get-Content (Join-Path $other '.duckytwister-files') -First 1)) { throw '不同目录的实例标识冲突' }

    # Missing resources can be restored. Modified files and missing program
    # components still block both operations before any files are replaced.
    $page = Join-Path $first 'site\index.html'
    $library = Join-Path $first 'WebView2Loader.dll'
    foreach ($item in @($page, $library)) {
        $saved = [IO.File]::ReadAllBytes($item)
        try {
            if ($item -eq $page) { Set-Content -LiteralPath $page -Value $sentinel -NoNewline }
            else { Remove-Item -LiteralPath $library }
            Invoke-Setup $first upgrade 31
            Invoke-Setup $first inplace 31
            if ($item -eq $page) { Assert-Kept $page }
            elseif (Test-Path -LiteralPath $library) { throw '不应替换缺失的程序组件' }
        } finally { [IO.File]::WriteAllBytes($item, $saved) }
    }
    Remove-Item -LiteralPath $page
    Invoke-Setup $first upgrade 30 'io'
    if (Test-Path -LiteralPath $page) { throw '回滚不应留下补装文件' }
    Invoke-Setup $first upgrade 0 'shortcut'
    Assert-Payload $stage $first
    Assert-Kept $db
    Assert-Kept $unknown

    # Simulate exiting after the uninstall was committed but before cleanup.
    # _?= keeps the running uninstaller in place until the test process exits.
    $otherUninstall = Join-Path $other 'Uninstall.exe'
    $uninstallHash = (Get-FileHash -LiteralPath $otherUninstall).Hash
    Invoke-Setup $other inplace 35 'committed'
    if ((Get-FileHash -LiteralPath $otherUninstall).Hash -ne $uninstallHash) { throw '原地卸载器意外变化' }
    Remove-Item -LiteralPath $otherUninstall
    Invoke-Setup $other fresh
    Assert-Payload $stage $other

    $unowned = Join-Path $check 'unowned'
    New-Item -ItemType Directory -Path $unowned | Out-Null
    $foreign = Join-Path $unowned 'archive.db'
    Set-Content -LiteralPath $foreign -Value $sentinel -NoNewline
    Invoke-Setup $unowned fresh 31
    Assert-Kept $foreign
    Invoke-Setup (Join-Path $other 'nested') fresh 31
    $redirect = Join-Path $check 'junction'
    New-Item -ItemType Junction -Path $redirect -Target $other | Out-Null
    try { Invoke-Setup $redirect upgrade 33 } finally { [IO.Directory]::Delete($redirect, $false) }
    $receipt = Join-Path $first '.duckytwister-files'
    $originalReceipt = [IO.File]::ReadAllBytes($receipt)
    try {
        Copy-Item -LiteralPath (Join-Path $other '.duckytwister-files') -Destination $receipt -Force
        Invoke-Setup $first upgrade 31
        [IO.File]::WriteAllBytes($receipt, $originalReceipt)
        Add-Content -LiteralPath $receipt -Value ((Get-FileHash -LiteralPath $db).Hash + ' chat.sqlite')
        Invoke-Setup $first inplace 31
        Assert-Kept $db
    } finally { [IO.File]::WriteAllBytes($receipt, $originalReceipt) }
    $stamp = Join-Path $first $marker
    $original = [IO.File]::ReadAllBytes($stamp)
    try {
        Set-Content -LiteralPath $stamp -Value 'wrong' -NoNewline
        Invoke-Setup $first inplace 31
    } finally { [IO.File]::WriteAllBytes($stamp, $original) }
    $lock = [IO.File]::Open((Join-Path $first 'DuckyTwister.exe'), 'Open', 'Read', 'None')
    try { Invoke-Setup $first inplace 32 } finally { $lock.Dispose() }
    Assert-Payload $stage $first
    Remove-Item -LiteralPath $page
    foreach ($owner in @('.owns-desktop-shortcut', '.owns-start-menu-shortcut')) {
        [IO.File]::WriteAllText((Join-Path $first $owner), '1')
    }
    if ($InPlace) {
        Invoke-Setup $first inplace 0 'shortcut'
        Remove-Item -LiteralPath $legacyUninstall
    } else { Invoke-Setup $first remove 0 'shortcut' }
    Assert-Kept $db
    Assert-Kept $unknown
    if (@(Get-ChildItem -LiteralPath $first -File -Recurse -Force).Count -ne 2) { throw '卸载后文件数不符' }
    Assert-Payload $stage $other
    Invoke-Setup $other remove
    if (Test-Path -LiteralPath $other) { throw '空目录未清除' }
    $completed = $true
    Write-Host "0.3.0 → 0.6.0、在用旧映像保护、已提交安装恢复、延迟清理、篡改备份保护、重复升级、并行实例、缺失资源修复、改动保护、快捷方式失败模拟、空间/占用/回滚、升级和卸载中断恢复、陌生目录和联接点、数据库保留通过。UnicodePath=$UnicodePath InPlace=$InPlace"
} finally {
    if ($completed) {
        $entry = Get-Item -LiteralPath $check -Force
        if ($entry.Parent.FullName -ne $out -or $entry.Name -notmatch '^verify-[a-f0-9]{32}$' -or $entry.LinkType -or
            (Get-ChildItem -LiteralPath $check -Recurse -Force | Where-Object LinkType)) { throw "拒绝清理 $check" }
        Remove-Item -LiteralPath $entry.FullName -Recurse -Force
    } else { Write-Warning "保留验收现场 $check" }
}
