function Read-ConverterSettings {
    param([string]$Path)

    $settings = [pscustomobject]@{ Destination = ''; QueuedFiles = @(); Language = ''; Theme = 'system' }
    if ([IO.File]::Exists($Path)) {
        try {
            $stored = ConvertFrom-Json -InputObject ([IO.File]::ReadAllText($Path)) -ErrorAction Stop
            if ($stored.language -is [string]) { $settings.Language = $stored.language }
            if ($stored.theme -cin @('system', 'light', 'dark')) { $settings.Theme = $stored.theme }
            $destination = $stored.destination
            $invalidChars = [IO.Path]::GetInvalidPathChars()
            if ($destination -is [string] -and $destination.IndexOfAny($invalidChars) -eq -1 -and
                [IO.Path]::IsPathRooted($destination)) {
                $settings.Destination = $destination
            }
            $settings.QueuedFiles = @(foreach ($file in $stored.queuedFiles) {
                if ($file -is [string] -and $file.IndexOfAny($invalidChars) -eq -1 -and
                    [IO.Path]::IsPathRooted($file) -and [IO.Path]::GetExtension($file) -in @('.cpf', '.cpi')) {
                    $file
                }
            })
        } catch { Write-Verbose $_.Exception.Message }
    }
    return $settings
}

function Save-ConverterSettings {
    param([string]$Path, [string]$Directory, [string[]]$QueuedFiles, [string]$Language, [string]$Theme)

    $temporary = $Path + '.' + [guid]::NewGuid().ToString('N') + '.tmp'
    try {
        $settings = @{ destination = $Directory; queuedFiles = @($QueuedFiles) }
        if ($Language) { $settings.language = $Language }
        if ($Theme) { $settings.theme = $Theme }
        $json = ConvertTo-Json -Compress -InputObject $settings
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

function Select-ConverterLanguage {
    param([string[]]$Supported, [string]$Saved, [string]$System)

    if ($Saved -cin $Supported) { return $Saved }
    $id = switch -Regex ($System) {
        '^zh-(?:Hant|TW|HK|MO)(?:-|$)' { 'zh-Hant'; break }
        '^zh(?:-|$)' { 'zh-Hans'; break }
        '^pt-BR(?:-|$)' { 'pt-BR'; break }
        '^pt(?:-|$)' { 'pt-PT'; break }
        '^(?:no|nn)(?:-|$)' { 'nb'; break }
        '^sr-Latn(?:-|$)' { 'sr-Latn'; break }
        default { ($System -split '-')[0].ToLowerInvariant() }
    }
    if ($id -cin $Supported) { return $id }
    return $Supported[0]
}
