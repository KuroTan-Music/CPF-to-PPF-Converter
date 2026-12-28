param(
    [Parameter(Mandatory)][string]$NodeArchive,
    [Parameter(Mandatory)][string]$Checksums,
    [string]$Output
)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.IO.Compression.FileSystem

$archivePath = (Get-Item -LiteralPath $NodeArchive).FullName
$archiveRoot = [IO.Path]::GetFileNameWithoutExtension($archivePath)
if ($archivePath -notmatch '[\\/]node-v24\.\d+\.\d+-win-(x64|arm64)\.zip$') {
    throw 'Use an official Node.js 24 Windows x64 or ARM64 ZIP.'
}
$architecture = $Matches[1]
$archiveName = [IO.Path]::GetFileName($archivePath)
$pattern = '^([0-9a-f]{64})\s+\*?' + [regex]::Escape($archiveName) + '$'
$expected = @(Get-Content -LiteralPath $Checksums | ForEach-Object {
    if ($_ -match $pattern) { $Matches[1] }
})
if ($expected.Count -ne 1 -or (Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $expected[0]) {
    throw 'The Node.js ZIP does not match the supplied official SHA-256 manifest.'
}

$version = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'VERSION') -Raw).Trim()
if ($version -cnotmatch '^\d+\.\d+\.\d+$') { throw 'VERSION must contain a version in major.minor.patch format.' }
if (-not $Output) { $Output = Join-Path $PSScriptRoot "dist\CPF-to-PPF-Converter-$version-windows-$architecture.zip" }
$target = $ExecutionContext.SessionState.Path.GetUnresolvedProviderPathFromPSPath($Output)
[void][IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($target))
$source = [IO.Compression.ZipFile]::OpenRead($archivePath)
try {
    $runtime = @{}
    foreach ($filename in @('node.exe', 'LICENSE')) {
        $entry = $source.GetEntry("$archiveRoot/$filename")
        if ($null -eq $entry) { throw "Missing Node.js archive entry $filename" }
        $runtime[$filename] = $entry
    }
    $result = [IO.Compression.ZipFile]::Open($target, [IO.Compression.ZipArchiveMode]::Create)
    try {
        $projectFiles = @(
            'Start.cmd', 'README.md', 'CHANGELOG.md', 'CHANGELOG.ko.md', 'LICENSE', 'VERSION', 'build-portable.ps1',
            'app\main.ps1', 'app\batch.ps1', 'app\settings.ps1', 'app\drop-files.cs', 'app\window.xaml', 'app\conflict.xaml', 'app\locales.json', 'app\themes.json', 'app\appearance.json',
            'src\worker.mjs', 'src\convert.mjs', 'src\cpf.mjs', 'src\cpf-pattern.mjs', 'src\cpi.mjs',
            'src\ppf.mjs', 'src\chunks.mjs', 'src\png.mjs',
            'test\convert.test.mjs', 'test\cpi.test.mjs', 'test\synthetic-cpf.mjs', 'test\synthetic-cpi.mjs',
            'test\make-fixtures.mjs', 'test\windows-smoke.ps1', 'docs\format-notes.md'
        )
        foreach ($file in $projectFiles) {
            $entryName = $file.Replace('\', '/')
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
                $result, (Join-Path $PSScriptRoot $file), $entryName)
        }

        foreach ($filename in @('node.exe', 'LICENSE')) {
            $sourceEntry = $runtime[$filename].Open()
            try {
                $destinationEntry = $result.CreateEntry("runtime/$filename").Open()
                try { $sourceEntry.CopyTo($destinationEntry) } finally { $destinationEntry.Dispose() }
            } finally { $sourceEntry.Dispose() }
        }
        $result.Dispose()
    } catch {
        $result.Dispose()
        [IO.File]::Delete($target)
        throw
    }
} finally {
    $source.Dispose()
}

Write-Output $target
