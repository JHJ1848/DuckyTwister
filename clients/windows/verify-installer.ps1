param([switch]$UnicodePath, [switch]$InPlace)
$ErrorActionPreference = 'Stop'

$client = (Get-Item -LiteralPath $PSScriptRoot).FullName.TrimEnd('\')
$duckytwister = (Resolve-Path -LiteralPath (Join-Path $client '..\..')).Path.TrimEnd('\')
$installer = Join-Path $duckytwister 'artifacts\windows\Ducky Twister-0.1.0-windows-x64.exe'
$stage = Join-Path $client 'out\stage'
$out = Join-Path $client 'out'

if (-not (Test-Path -LiteralPath $installer)) { throw "找不到安装包：$installer" }
if (-not (Test-Path -LiteralPath (Join-Path $stage 'DuckyTwister.exe'))) {
    throw "找不到待验证 payload：$stage。请先运行 .\build.ps1。"
}

$testRoot = Join-Path $out ('installer-verify-' + [guid]::NewGuid().ToString('N'))
$testInstall = Join-Path $testRoot $(if ($UnicodePath) { 'Ducky Twister 测试目录' } else { 'install' })
New-Item -ItemType Directory -Path $testInstall -Force | Out-Null

function Get-RegistrySnapshot([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path)) { return '<missing>' }
    $item = Get-ItemProperty -LiteralPath $Path
    $values = @($item.PSObject.Properties |
        Where-Object { $_.Name -notmatch '^PS' } |
        Sort-Object Name |
        ForEach-Object { '{0}={1}' -f $_.Name, [string]$_.Value })
    return $values -join ' || '
}

function Get-FileSnapshot([string]$Path) {
    if (-not (Test-Path -LiteralPath $Path -PathType Leaf)) { return '<missing>' }
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Invoke-SilentProcess([string]$FilePath, [string]$Arguments, [int]$ExpectedExit = 0) {
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new($FilePath)
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $startInfo.Arguments = $Arguments
    $process = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $process) { throw "无法启动：$FilePath" }
    if (-not $process.WaitForExit(15000)) { throw "静默进程超时：$FilePath" }
    if ($process.ExitCode -ne $ExpectedExit) { throw "进程返回 $($process.ExitCode)，预期 $ExpectedExit，路径 $FilePath" }
}

$appRegistry = 'HKCU:\Software\DuckyTwister\Chat\Preview\com.duckytwister.chat.preview'
$uninstallRegistry = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\com.duckytwister.chat.preview'
$desktop = [Environment]::GetFolderPath([Environment+SpecialFolder]::DesktopDirectory)
$programs = Join-Path ([Environment]::GetFolderPath([Environment+SpecialFolder]::StartMenu)) 'Programs'
$startMenuShortcut = Join-Path $programs 'Ducky Twister（内测）\Ducky Twister（内测）.lnk'
$desktopShortcut = Join-Path $desktop 'Ducky Twister（内测）.lnk'
$before = @{
    AppRegistry = Get-RegistrySnapshot $appRegistry
    UninstallRegistry = Get-RegistrySnapshot $uninstallRegistry
    StartMenuShortcut = Get-FileSnapshot $startMenuShortcut
    DesktopShortcut = Get-FileSnapshot $desktopShortcut
}

Invoke-SilentProcess $installer ('/S /TEST="' + $testInstall + '"')

$stageFiles = @(Get-ChildItem -LiteralPath $stage -File -Recurse)
foreach ($file in $stageFiles) {
    $relativePath = [System.IO.Path]::GetRelativePath($stage, $file.FullName)
    $extractedPath = Join-Path $testInstall $relativePath
    if (-not (Test-Path -LiteralPath $extractedPath -PathType Leaf)) {
        throw "安装包未提取文件：$relativePath"
    }
    $sourceHash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    $extractedHash = (Get-FileHash -LiteralPath $extractedPath -Algorithm SHA256).Hash
    if ($sourceHash -ne $extractedHash) { throw "安装包内容校验失败：$relativePath" }
}
if (-not (Test-Path -LiteralPath (Join-Path $testInstall 'Uninstall.exe'))) {
    throw '测试安装没有生成 Uninstall.exe。'
}

$sentinelPath = Join-Path $testInstall 'keep-user-file.txt'
$sentinelText = 'must survive exact-file uninstall'
Set-Content -LiteralPath $sentinelPath -Value $sentinelText -NoNewline
$nestedSentinel = Join-Path $testInstall 'site\keep-another-file.txt'
Set-Content -LiteralPath $nestedSentinel -Value $sentinelText -NoNewline
$uninstaller = Join-Path $testInstall 'Uninstall.exe'
$marker = Join-Path $testInstall '.duckytwister-preview-install'
$mainExe = Join-Path $testInstall 'DuckyTwister.exe'
$inPlaceArgs = '/S _?=' + $testInstall

# Invalid markers must reject deletion even when the auxiliary test marker exists.
$markerId = Get-Content -LiteralPath $marker -Raw
if ($markerId -ne 'com.duckytwister.chat.preview') { throw '安装标记不正确。' }
Set-Content -LiteralPath $marker -Value 'invalid-marker' -NoNewline -Encoding ascii
try {
    Invoke-SilentProcess $uninstaller $inPlaceArgs 31
    if ((Get-FileSnapshot $mainExe) -ne (Get-FileSnapshot (Join-Path $stage 'DuckyTwister.exe'))) { throw '错误标记未能保护文件。' }
} finally { Set-Content -LiteralPath $marker -Value $markerId -NoNewline -Encoding ascii }

# If the app is still running, retain all files and metadata for retry.
foreach ($busy in @($mainExe, (Join-Path $testInstall 'WebView2Loader.dll'))) {
    $lock = [System.IO.File]::Open($busy, 'Open', 'Read', 'Read')
    try { Invoke-SilentProcess $uninstaller $inPlaceArgs 32 } finally { $lock.Dispose() }
}
foreach ($file in $stageFiles) {
    $name = [System.IO.Path]::GetRelativePath($stage, $file.FullName)
    if ((Get-FileSnapshot (Join-Path $testInstall $name)) -ne (Get-FileSnapshot $file.FullName)) { throw "文件被意外更改 $name" }
}
if ($InPlace) {
    Invoke-SilentProcess $uninstaller $inPlaceArgs
    if (Test-Path -LiteralPath $marker) { throw '升级模式未删除原安装标记。' }
    if (Test-Path -LiteralPath $uninstaller) { Remove-Item -LiteralPath $uninstaller }
} else {
    Invoke-SilentProcess $uninstaller '/S'
    $stopAt = [DateTime]::UtcNow.AddSeconds(12)
    while (((Test-Path -LiteralPath $uninstaller) -or (Test-Path -LiteralPath $marker)) -and [DateTime]::UtcNow -lt $stopAt) {
        Start-Sleep -Milliseconds 100
    }
}

if (Test-Path -LiteralPath (Join-Path $testInstall 'DuckyTwister.exe')) {
    throw '卸载后仍存在 DuckyTwister.exe。'
}
if (Test-Path -LiteralPath (Join-Path $testInstall 'Uninstall.exe')) {
    throw '卸载后仍存在 Uninstall.exe。'
}
if ((Get-Content -LiteralPath $sentinelPath -Raw) -ne $sentinelText) {
    throw '卸载器修改了安装目录中的哨兵文件。'
}
if ((Get-Content -LiteralPath $nestedSentinel -Raw) -ne $sentinelText) {
    throw '卸载器修改了子目录中的哨兵文件。'
}

$after = @{
    AppRegistry = Get-RegistrySnapshot $appRegistry
    UninstallRegistry = Get-RegistrySnapshot $uninstallRegistry
    StartMenuShortcut = Get-FileSnapshot $startMenuShortcut
    DesktopShortcut = Get-FileSnapshot $desktopShortcut
}
foreach ($key in $before.Keys) {
    if ($before[$key] -ne $after[$key]) { throw "测试安装修改了用户状态：$key" }
}

$remaining = @(Get-ChildItem -LiteralPath $testInstall -Force -File -Recurse)
if ($remaining.Count -ne 2) { throw "卸载后存在残余文件：$testInstall" }
Remove-Item -LiteralPath $nestedSentinel
Remove-Item -LiteralPath (Join-Path $testInstall 'site')
$remaining = @(Get-ChildItem -LiteralPath $testInstall -Force)
if ($remaining.Count -ne 1 -or $remaining[0].FullName -ne $sentinelPath) {
    throw "卸载后测试目录内容异常：$testInstall"
}

Remove-Item -LiteralPath $sentinelPath
Remove-Item -LiteralPath $testInstall
Remove-Item -LiteralPath $testRoot
Write-Host "通过 /TEST 文件校验、无效标记拒绝、占用拒绝和静默卸载，共 $($stageFiles.Count) 个文件，注册表及快捷方式未变，两处用户文件均保留。UnicodePath=$UnicodePath InPlace=$InPlace"
