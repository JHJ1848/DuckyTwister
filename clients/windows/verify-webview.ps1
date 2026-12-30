param([switch]$Isolated)
$ErrorActionPreference = 'Stop'
$client = (Get-Item -LiteralPath $PSScriptRoot).FullName.TrimEnd('\')
$root = (Resolve-Path -LiteralPath (Join-Path $client '..\..')).Path.TrimEnd('\')
$out = Join-Path $client $(if ($Isolated) { 'out\isolated' } else { 'out' })
$artifacts = if ($Isolated) { Join-Path $out 'windows' } else { Join-Path $root 'artifacts\windows' }
$zip = Join-Path $artifacts 'Ducky Twister-0.4.0-windows-x64-portable.zip'
$check = Join-Path $out ('webview-test-' + [Guid]::NewGuid().ToString('N'))
$stage = Join-Path $out 'stage'
$testSource = Join-Path $client 'WindowsRuntime.cs'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path -LiteralPath $zip)) { throw "找不到 0.4.0 免安装包：$zip" }
if (-not (Test-Path -LiteralPath (Join-Path $stage 'DuckyTwister.exe'))) {
    throw "找不到 0.4.0 待验证 payload：$stage。请由主会话完成构建后再运行。"
}
if (-not (Test-Path -LiteralPath $testSource)) { throw "找不到 WebView2 验收源文件：$testSource" }

New-Item -ItemType Directory -Path $check -Force | Out-Null
Expand-Archive -LiteralPath $zip -DestinationPath $check
$inputs = @(Get-ChildItem -LiteralPath $stage -File -Recurse)
$extracted = @(Get-ChildItem -LiteralPath $check -File -Recurse)
if ($inputs.Count -ne $extracted.Count) { throw '免安装包与构建 payload 的文件数量不同。' }
foreach ($file in $inputs) {
    $name = [IO.Path]::GetRelativePath($stage, $file.FullName)
    $extractedFile = Join-Path $check $name
    if (-not (Test-Path -LiteralPath $extractedFile -PathType Leaf)) { throw "免安装包缺少 $name" }
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath $extractedFile).Hash) {
        throw "免安装包与 stage 不一致：$name"
    }
}

$runtimeTest = Join-Path $check 'RuntimeTest.exe'
$manifest = Join-Path $client 'app.net48.manifest'
Push-Location -LiteralPath $check
try {
    & $compiler /nologo /platform:x64 /target:exe "/out:$runtimeTest" "/win32manifest:$manifest" /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll $testSource
    if ($LASTEXITCODE -ne 0) { throw 'WebView2 验收宿主编译失败。' }

    $startInfo = [System.Diagnostics.ProcessStartInfo]::new($runtimeTest)
    $startInfo.WorkingDirectory = $check
    $startInfo.Environment['DUCKYTWISTER_TEST_NO_NOTIFICATIONS'] = '1'
    $startInfo.Environment['TEMP'] = $check
    $startInfo.Environment['TMP'] = $check
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $probe = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $probe) { throw '无法启动无窗口 WebView2 验收宿主。' }
    if (-not $probe.WaitForExit(50000)) {
        $probe.Kill()
        $probe.WaitForExit()
        throw 'WebView2 验收超时。'
    }
    $stdout = $probe.StandardOutput.ReadToEnd()
    $stderr = $probe.StandardError.ReadToEnd()
    if ($stdout) { Write-Host $stdout.TrimEnd() }
    if ($probe.ExitCode -ne 0) { throw "WebView2 验收失败：$stderr" }
} finally {
    Pop-Location
}

$parent = $out
$entry = Get-Item -LiteralPath $check -Force
if ($entry.Parent.FullName -ne $parent -or $entry.Name -notmatch '^webview-test-[a-f0-9]{32}$' -or $entry.LinkType) {
    throw "拒绝清理超出 windows/out 的临时目录：$check"
}
for ($attempt = 0; $attempt -lt 36; $attempt++) {
    Start-Sleep -Milliseconds 250
    try {
        if ((Get-ChildItem -LiteralPath $check -Recurse -Force | Where-Object LinkType)) { throw '存在重解析点' }
        Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction Stop
        break
    } catch {
        if ($attempt -eq 35) { Write-Warning "临时 WebView2 副本保留在 $check" }
    }
}
