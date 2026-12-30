# Windows pipeline: allocate a monotonically increasing build, sign both clients, and stage offline.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Destination,
    [Parameter(Mandatory)][string]$SigningScript,
    [Parameter(Mandatory)][ValidatePattern('^[a-fA-F0-9]{64}$')][string]$WindowsSignerSha256,
    [ValidateSet('stable','beta','dev')][string]$Track,
    [switch]$UseReservedBuild
)
$ErrorActionPreference='Stop'
$root=[IO.Path]::GetFullPath((Join-Path $PSScriptRoot '..'))
$path=Join-Path $root 'release.json'
if (-not (Test-Path -LiteralPath $SigningScript -PathType Leaf)) { throw '未找到仓库外的 Windows 代码签名脚本。' }
if (-not [IO.Path]::IsPathFullyQualified($Destination) -or (Test-Path -LiteralPath $Destination)) { throw '请指定一个新的独立目录。' }
$SigningScript=(Resolve-Path -LiteralPath $SigningScript).Path
$lockDir=Join-Path $root 'output'
[IO.Directory]::CreateDirectory($lockDir) | Out-Null
$lock=[IO.File]::Open((Join-Path $lockDir 'release-build.lock'), 'OpenOrCreate', 'ReadWrite', 'None')
Push-Location -LiteralPath $root
try {
    $release=Get-Content -LiteralPath $path -Encoding utf8 -Raw | ConvertFrom-Json
    if ($release.version -cne (Get-Content -LiteralPath 'package.json' -Raw | ConvertFrom-Json).version) { throw '版本源不一致。' }
    if ($release.build -isnot [long] -or $release.build -lt 1 -or $release.build -gt 65535) { throw '构建号无效。' }
    if ($Track) { $release.track=$Track.ToLowerInvariant() }
    if (-not $UseReservedBuild) { $release.build++ }
    if ($release.build -gt 65535) { throw '超出 Windows 四段版本的构建号范围。' }
    # Failed attempts keep their number. Never reuse a published Android versionCode.
    $temp=Join-Path $root ('output/release-' + [Guid]::NewGuid().ToString('N') + '.json')
    [IO.File]::WriteAllText($temp, (($release | ConvertTo-Json -Depth 6) + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
    [IO.File]::Move($temp,$path,$true)
    & npm.cmd run build:release
    if ($LASTEXITCODE -ne 0) { throw '网页构建失败。' }
    & (Join-Path $root 'clients/windows/build.ps1') -SigningScript $SigningScript
    if ($LASTEXITCODE -ne 0) { throw 'Windows 构建失败。' }
    & python -X utf8 clients/android/build.py
    if ($LASTEXITCODE -ne 0) { throw 'Android 构建失败。' }
    & (Join-Path $PSScriptRoot 'prepare-updates.ps1') -Destination $Destination -WindowsSignerSha256 $WindowsSignerSha256
} finally {
    Pop-Location
    $lock.Dispose()
}
