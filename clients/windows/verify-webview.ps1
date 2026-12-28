$ErrorActionPreference = 'Stop'
$root = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..\..')).Path
$zip = Join-Path $root 'artifacts\windows\Ducky Twister-0.1.0-windows-x64-portable.zip'
$check = Join-Path $PSScriptRoot ('out\webview-test-' + [Guid]::NewGuid().ToString('N'))
$stage = Join-Path $PSScriptRoot 'out\stage'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$testSource = Join-Path $root 'tests\WindowsRuntime.cs'
$health = Invoke-RestMethod 'http://127.0.0.1:47831/api/health' -TimeoutSec 3 -MaximumRedirection 0
if (-not $health.ok -or $health.registration -notin @('open','invite','closed')) { throw 'Local server is not ready.' }
Expand-Archive -LiteralPath $zip -DestinationPath $check
$inputs = @(Get-ChildItem -LiteralPath $stage -File -Recurse)
if ($inputs.Count -ne @(Get-ChildItem -LiteralPath $check -Recurse -File).Count) { throw 'ZIP payload differs from stage' }
foreach ($file in $inputs) {
    $name = [IO.Path]::GetRelativePath($stage, $file.FullName)
    if ((Get-FileHash -LiteralPath $file.FullName).Hash -ne (Get-FileHash -LiteralPath (Join-Path $check $name)).Hash) {
        throw "ZIP mismatch $name"
    }
}
Write-Host "Verified $($inputs.Count) ZIP files against installation payload."
Push-Location -LiteralPath $check
try {
    & $compiler /nologo /platform:x64 /target:exe /out:RuntimeTest.exe /r:System.Windows.Forms.dll /r:System.Drawing.dll /r:Microsoft.Web.WebView2.Core.dll /r:Microsoft.Web.WebView2.WinForms.dll $testSource
    if ($LASTEXITCODE -ne 0) { throw 'Compilation failed' }
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new((Join-Path $check 'RuntimeTest.exe'))
    $startInfo.WorkingDirectory = $check
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.WindowStyle = [System.Diagnostics.ProcessWindowStyle]::Hidden
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $probe = [System.Diagnostics.Process]::Start($startInfo)
    if (-not $probe.WaitForExit(27000)) { throw 'WebView2 test timed out' }
    Write-Host $probe.StandardOutput.ReadToEnd()
    if ($probe.ExitCode -ne 0) { throw $probe.StandardError.ReadToEnd() }
} finally { Pop-Location }
# Wait for the WebView2 subprocesses to release the newly created disposable profile.
$parent = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot 'out')).Path
$entry = Get-Item -LiteralPath $check -Force
if ($entry.Parent.FullName -ne $parent -or $entry.Name -notmatch '^webview-test-[a-f0-9]{32}$' -or $entry.LinkType) {
    throw "Unexpected test profile path $check"
}
for ($attempt=0; $attempt -lt 12; $attempt++) {
    Start-Sleep -Milliseconds 250
    try {
        if ((Get-ChildItem -LiteralPath $check -Recurse -Force | Where-Object LinkType)) { throw 'reparse point' }
        Remove-Item -LiteralPath $entry.FullName -Recurse -Force -ErrorAction Stop
        break
    } catch { if ($attempt -eq 11) { Write-Warning "Temporary profile retained in $check" } }
}
