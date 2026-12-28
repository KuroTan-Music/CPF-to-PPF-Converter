function New-ConversionResult {
    param([string]$Code, [string]$Detail = '', $Summary = $null)
    [pscustomobject]@{ Code = $Code; Detail = $Detail; Summary = $Summary }
}

function Start-PackConversion {
    param([string]$Node, [string]$Worker, [string]$InputFile, [string]$Destination)
    $extension = if ([IO.Path]::GetExtension($InputFile) -ieq '.cpi') { '.ppi' } else { '.ppf' }
    $target = Join-Path $Destination ([IO.Path]::GetFileNameWithoutExtension($InputFile) + $extension)

    $pending = Join-Path $Destination ('.' + [guid]::NewGuid().ToString('N') + $extension + '.part')
    $process = New-Object Diagnostics.Process
    $process.StartInfo.FileName = $Node
    # These are complete Windows file paths. They cannot contain quotes or end in a separator.
    $process.StartInfo.Arguments = '"' + $Worker + '" "' + $InputFile + '" "' + $pending + '"'
    $process.StartInfo.UseShellExecute = $false
    $process.StartInfo.CreateNoWindow = $true
    $process.StartInfo.RedirectStandardOutput = $true
    $process.StartInfo.RedirectStandardError = $true
    $process.StartInfo.StandardOutputEncoding = [Text.Encoding]::UTF8
    $process.StartInfo.StandardErrorEncoding = [Text.Encoding]::UTF8

    try {
        [void]$process.Start()
        return [pscustomobject]@{
            Result = $null
            Process = $process
            Output = $process.StandardOutput.ReadToEndAsync()
            Errors = $process.StandardError.ReadToEndAsync()
            Pending = $pending
            Target = $target
        }
    } catch {
        $process.Dispose()
        return [pscustomobject]@{ Result = (New-ConversionResult 'worker' $_.Exception.Message) }
    }
}

function Publish-PackOutput {
    param($Job, [scriptblock]$ResolveConflict)

    $target = $Job.Target
    try {
        [IO.File]::Move($Job.Pending, $target)
        return $target
    } catch {
        if (-not ([IO.File]::Exists($target) -or [IO.Directory]::Exists($target))) { throw }
    }

    switch (& $ResolveConflict $target) {
        'overwrite' {
            # The validated staging file and its destination are in the same directory.
            if ([IO.File]::Exists($target)) {
                [IO.File]::Replace($Job.Pending, $target, [NullString]::Value)
            } else {
                [IO.File]::Move($Job.Pending, $target)
            }
            return $target
        }
        'numbered' {
            $folder = [IO.Path]::GetDirectoryName($target)
            $stem = [IO.Path]::GetFileNameWithoutExtension($target)
            $extension = [IO.Path]::GetExtension($target)
            for ($index = 1; ; $index++) {
                $number = $index.ToString([Globalization.CultureInfo]::InvariantCulture)
                $candidate = Join-Path $folder "$stem ($number)$extension"
                try {
                    [IO.File]::Move($Job.Pending, $candidate)
                    return $candidate
                } catch {
                    if (-not ([IO.File]::Exists($candidate) -or [IO.Directory]::Exists($candidate))) { throw }
                }
            }
        }
    }
}

function Close-PackConversion {
    param($Job)

    $Job.Process.Dispose()
    try { [IO.File]::Delete($Job.Pending) } catch { Write-Verbose $_.Exception.Message }
}

function Complete-PackConversion {
    param($Job, [scriptblock]$ResolveConflict)
    try {
        try {
            $output = $Job.Output.GetAwaiter().GetResult()
            $errorOutput = $Job.Errors.GetAwaiter().GetResult()
            if ([string]::IsNullOrWhiteSpace($output)) {
                return New-ConversionResult 'worker' $errorOutput
            }
            $summary = ConvertFrom-Json -InputObject $output -ErrorAction Stop
        } catch {
            return New-ConversionResult 'worker' $_.Exception.Message
        }
        if ($Job.Process.ExitCode -ne 0 -or $summary.ok -ne $true) {
            $code = if ($summary.code -in @('read', 'invalidPack', 'write')) { $summary.code } else { 'worker' }
            return New-ConversionResult $code $summary.detail
        }
        try {
            $published = Publish-PackOutput $Job $ResolveConflict
        } catch {
            return New-ConversionResult 'write' $_.Exception.Message
        }
        if (-not $published) { return New-ConversionResult 'skipped' }
        return New-ConversionResult 'converted' $published $summary
    } finally {
        Close-PackConversion $Job
    }
}
