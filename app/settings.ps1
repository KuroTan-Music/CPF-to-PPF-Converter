function Read-ConverterSettings {
    param([string]$Path)

    $settings = [pscustomobject]@{ Destination = ''; QueuedFiles = @() }
    if ([IO.File]::Exists($Path)) {
        try {
            $stored = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path)) -ErrorAction Stop
            $destination = $stored.destination
            $invalidChars = [IO.Path]::GetInvalidPathChars()
            if ($destination -is [string] -and $destination.IndexOfAny($invalidChars) -eq -1 -and
                [IO.Path]::IsPathRooted($destination)) {
                $settings.Destination = $destination
            }
            $settings.QueuedFiles = @(foreach ($file in $stored.queuedFiles) {
                if ($file -is [string] -and $file.IndexOfAny($invalidChars) -eq -1 -and
                    [IO.Path]::IsPathRooted($file) -and [IO.Path]::GetExtension($file) -ieq '.cpf') {
                    $file
                }
            })
        } catch { Write-Verbose $_.Exception.Message }
    }
    return $settings
}

function Save-ConverterSettings {
    param([string]$Path, [string]$Directory, [string[]]$QueuedFiles)

    $temporary = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    try {
        $json = ConvertTo-Json -Compress -InputObject @{ destination = $Directory; queuedFiles = @($QueuedFiles) }
        [IO.File]::WriteAllText($temporary, $json)
        try {
            [IO.File]::Move($temporary, $Path)
        } catch {
            if (-not [IO.File]::Exists($Path)) { throw }
            [IO.File]::Replace($temporary, $Path, [NullString]::Value)
        }
    } finally {
        [IO.File]::Delete($temporary)
    }
}
