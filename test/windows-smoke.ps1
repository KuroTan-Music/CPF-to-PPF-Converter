param([string]$Screenshot, [ValidateSet('Dark','Light')][string]$ScreenshotTheme = 'Dark')
$ErrorActionPreference = 'Stop'
. (Join-Path (Split-Path -Parent $PSScriptRoot) 'app\main.ps1') -LoadOnly

function Assert-Value($Expected, $Actual, $Label) {
    if ($Expected -cne $Actual) { throw "Unexpected $Label. Expected [$Expected], got [$Actual]." }
}

function Wait-ForBatchCondition([scriptblock]$Check) {
    $deadline = [DateTime]::UtcNow.AddSeconds(15)
    while (-not (& $Check)) {
        if ([DateTime]::UtcNow -ge $deadline) { throw 'The batch did not reach the expected state.' }
        $window.Dispatcher.Invoke([Action]{}, [Windows.Threading.DispatcherPriority]::Background)
        Start-Sleep -Milliseconds 20
    }
}

$fixtureDirectory = Join-Path ([IO.Path]::GetTempPath()) ('cpf-test-' + [guid]::NewGuid().ToString('N'))
$fixtureDirectory = [IO.Path]::GetFullPath($fixtureDirectory)
[void][IO.Directory]::CreateDirectory($fixtureDirectory)
$destination = Join-Path $fixtureDirectory 'output'
[void][IO.Directory]::CreateDirectory($destination)
try {
    if (-not $node) { throw 'Could not find the Node.js runtime.' }
    & $node (Join-Path $PSScriptRoot 'make-fixtures.mjs') $fixtureDirectory
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic CPF generation failed.' }
    $existing = Join-Path $destination '03-existing.ppf'
    [IO.File]::WriteAllText($existing, 'existing data')
    $sourceFixture = Join-Path $fixtureDirectory '03-existing.cpf'
    foreach ($stem in @('04-overwrite', '05-numbered', '06-after')) {
        [IO.File]::Copy($sourceFixture, (Join-Path $fixtureDirectory "$stem.cpf"))
    }
    $overwrite = Join-Path $destination '04-overwrite.ppf'
    $numbered = Join-Path $destination '05-numbered.ppf'
    $firstSuffix = Join-Path $destination '05-numbered (1).ppf'
    [IO.File]::WriteAllText($overwrite, 'replace this')
    [IO.File]::WriteAllText($numbered, 'keep original')
    [IO.File]::WriteAllText($firstSuffix, 'keep suffix')
    $inputs = @(Get-ChildItem -LiteralPath $fixtureDirectory -File | Sort-Object Name)
    $preferencesFolder = Join-Path $fixtureDirectory 'preferences'
    [void][IO.Directory]::CreateDirectory($preferencesFolder)
    $settingsPath = Join-Path $preferencesFolder '.cpf-to-ppf-settings.json'
    $table.Clear()
    $script:preferredLanguage = ''
    $empty = Read-ConverterSettings $settingsPath
    Assert-Value '' $empty.Destination 'fresh installation starts with a blank folder'
    Assert-Value 0 $empty.QueuedFiles.Count 'fresh installation starts with an empty queue'
    [IO.File]::WriteAllText($settingsPath, (ConvertTo-Json -Compress -InputObject @{ destination = $destination }))
    $legacy = Read-ConverterSettings $settingsPath
    Assert-Value $destination $legacy.Destination 'folder restored from earlier settings'
    Assert-Value 0 $legacy.QueuedFiles.Count 'earlier folder-only settings load an empty queue'
    Assert-Value '' $legacy.Language 'earlier settings follow the system language'
    Assert-Value 'ko' (Select-ConverterLanguage @($locales.id) $legacy.Language 'ko-KR') 'Windows display language'
    Assert-Value 'zh-Hant' (Select-ConverterLanguage @($locales.id) 'unsupported' 'zh-HK') 'invalid saved ID falls back to system'
    Assert-Value 'en' (Select-ConverterLanguage @($locales.id) '' 'fi-FI') 'unsupported display language falls back to English'
    Add-PackFiles ($inputs.FullName + $inputs[0].FullName)
    Assert-Value 6 $table.Rows.Count 'distinct queued files'
    Assert-Value ($inputs.FullName -join '|') ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'paths saved in queue order without duplicates'
    $first = $table.Rows[0]
    $third = $table.Rows[2]
    $fifth = $table.Rows[4]
    Assert-Value $true (Move-PackRows @($third, $first) $fifth $true) 'moves selected rows after target'
    $newOrder = ($inputs[1,3,4,0,2,5].FullName -join '|')
    Assert-Value $newOrder (($view.Files.Items | ForEach-Object { $_.Row['Path'] }) -join '|') 'displayed order'
    Assert-Value $newOrder ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'reordered paths are saved'
    Assert-Value 2 $view.Files.SelectedItems.Count 'moved rows retain selection'
    Assert-Value $true (Move-PackRows @($table.Rows[3]) $table.Rows[0] $false) 'restore first row'
    Assert-Value $true (Move-PackRows @($table.Rows[4]) $table.Rows[2] $false) 'restore third row'
    $view.Files.SelectedItems.Clear()
    Set-DestinationFolder $preferencesFolder
    Set-DestinationFolder $destination
    $saved = Read-ConverterSettings $settingsPath
    Assert-Value $destination $saved.Destination 'most recent save folder persisted'
    Assert-Value 6 $saved.QueuedFiles.Count 'folder change preserves queue'
    Assert-Value 1 @(Get-ChildItem -LiteralPath $preferencesFolder -File -Force).Count 'no temporary preference files'
    [IO.File]::WriteAllText($settingsPath, '{invalid')
    $unreadable = Read-ConverterSettings $settingsPath
    Assert-Value 'system' $unreadable.Theme 'malformed preference follows the system appearance'
    Assert-Value '' $unreadable.Destination 'malformed preference starts blank'
    Assert-Value 0 $unreadable.QueuedFiles.Count 'malformed preference has no queued files'
    Set-DestinationFolder $destination

    Assert-Value ("CPF to PPF Converter $version - " + ($script:locale.credit -f 'KuroTan')) $window.Title 'versioned window title and creator'
    $expectedLocales = @('en','de','fr','es','it','zh-Hans','zh-Hant','ja','ko','ar','pt-PT','pt-BR','vi','id','ru',
        'tr','ro','fa','pl','el','hi','uk','hu','cs','th','nl','nb','sv','sr','sr-Latn','bg')
    Assert-Value ($expectedLocales -join ',') ($locales.id -join ',') 'locale IDs'
    $required = $locales[0].PSObject.Properties.Name
    for ($index = 0; $index -lt $locales.Count; $index++) {
        $translation = $locales[$index]
        foreach ($key in $required) {
            if ([string]::IsNullOrWhiteSpace($translation.$key)) { throw "Missing translation $key for $($translation.id)." }
        }
        $view.Language.SelectedIndex = $index
        Assert-Value $translation.add $view.Add.Content 'localized action'
        Assert-Value $translation.clearList $view.ClearList.Content 'localized clear button'
        Assert-Value $translation.queued $table.Rows[0]['Status'] 'localized row'
        Assert-Value $translation.errorDetails $view.ErrorDetails.Content 'localized diagnostics button'
        $themeLabels = $appearance.labels.($translation.id)
        Assert-Value $themeLabels.label $view.Theme.ToolTip 'localized appearance tooltip'
        foreach ($mode in @('system', 'light', 'dark')) {
            Assert-Value $themeLabels.$mode $themeButtons[$mode].ToolTip 'localized mode tooltip'
        }
        $direction = if ($translation.id -in @('ar', 'fa')) { 'RightToLeft' } else { 'LeftToRight' }
        Assert-Value $direction $window.Content.FlowDirection 'locale direction'
    }
    $view.Language.SelectedIndex = 8
    Assert-Value $true $view.Files.CanUserResizeColumns 'file list supports resizing columns'
    Assert-Value $true $view.Files.AllowDrop 'file list accepts drops'
    $saved = Read-ConverterSettings $settingsPath
    Assert-Value 'ko' $saved.Language 'language selector persists the chosen language'
    Assert-Value 'ko' (Select-ConverterLanguage @($locales.id) $saved.Language 'en-US') 'saved language takes precedence on startup'
    Set-DestinationFolder $destination
    $saved = Read-ConverterSettings $settingsPath
    Assert-Value 'ko' $saved.Language 'saving the folder preserves the updated language'
    Assert-Value 6 $saved.QueuedFiles.Count 'saving the language preserves the queue'
    $click = [Windows.Controls.Button]::ClickEvent
    $themeButtons['dark'].RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Assert-Value 'dark' $script:appliedTheme 'dark mode'
    $darkBackground = $window.Background.Color.ToString()
    $themeButtons['light'].RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Assert-Value 'light' $script:appliedTheme 'light mode'
    Assert-Value $false ($darkBackground -eq $window.Background.Color.ToString()) 'palette changes'
    Assert-Value 'light' (Read-ConverterSettings $settingsPath).Theme 'manual appearance persists'
    $themeButtons['system'].RaiseEvent([Windows.RoutedEventArgs]::new($click))
    Assert-Value 'system' $script:theme 'system mode'
    Assert-Value $true $themeTimer.IsEnabled 'system appearance is monitored'
    Assert-Value 'system' (Read-ConverterSettings $settingsPath).Theme 'system selection persists'

    # Keep production conflict handling, but choose buttons in the window's first render callback.
    $originalConflictWindow = ${function:New-OutputConflictWindow}
    $script:prompted = New-Object 'System.Collections.Generic.List[string]'
    $script:choices = @{
        '03-existing.ppf' = 'Skip'
        '04-overwrite.ppf' = 'Overwrite'
        '05-numbered.ppf' = 'Numbered'
    }
    function New-OutputConflictWindow {
        param([string]$Target)
        $dialog = & $originalConflictWindow $Target
        $dialog.Opacity = 0
        $dialog.Add_ContentRendered({
            param($sender)
            $file = $sender.FindName('TargetName').Text
            $script:prompted.Add($file)
            $choice = $script:choices[$file]
            if (-not $choice) { $sender.Close(); return }
            $button = $sender.FindName($choice)
            $button.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
        })
        return $dialog
    }
    [void]([Windows.Interop.WindowInteropHelper]::new($window).EnsureHandle())

    Assert-Value $true $view.Convert.IsEnabled 'Convert action enabled'
    Assert-Value $true $view.ClearList.IsEnabled 'Clear button enabled with queued files'
    $view.Convert.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Assert-Value ($inputs[1..5].FullName -join '|') ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'current conversion excluded from saved queue'
    Assert-Value $false $view.ClearList.IsEnabled 'Clear button disabled during conversion'
    Wait-ForBatchCondition { $null -eq $script:run }
    Assert-Value $null $script:run 'batch completion'
    Assert-Value 'invalidPack,converted,skipped,converted,converted,converted' (($table.Rows | ForEach-Object { $_['Code'] }) -join ',') 'per-file outcomes'
    Assert-Value '03-existing.ppf,04-overwrite.ppf,05-numbered.ppf' ($script:prompted -join ',') 'one conflict prompt per duplicate'
    Assert-Value ($locales[8].finished -f 4, 6) $view.BatchStatus.Text 'batch totals'
    Assert-Value 0 (Read-ConverterSettings $settingsPath).QueuedFiles.Count 'terminal statuses are excluded'
    $view.Files.SelectedIndex = 0
    Assert-Value $true $view.ErrorDetails.IsEnabled 'failure detail available'
    Assert-Value $locales[8].invalidPack $table.Rows[0]['Detail'] 'localized failure summary'
    $detailsWindow = New-ErrorDetailsWindow $view.Files.SelectedItem.Row
    Assert-Value 'PPF contains missing waveform references: 404.APCp' $detailsWindow.Content.Children[3].Text 'worker diagnostics preserved through the details view'
    $detailsWindow.Close()
    $view.Files.SelectedIndex = 1
    Assert-Value $false $view.ErrorDetails.IsEnabled 'no error details for success'
    $view.Files.SelectedIndex = 2
    Assert-Value $false $view.ErrorDetails.IsEnabled 'skip is not an error'
    $view.Files.SelectedIndex = 0
    Assert-Value 'existing data' ([IO.File]::ReadAllText($existing)) 'existing output contents'
    Assert-Value 'keep original' ([IO.File]::ReadAllText($numbered)) 'numbering preserves the original'
    Assert-Value 'keep suffix' ([IO.File]::ReadAllText($firstSuffix)) 'numbering preserves occupied suffixes'
    $nextSuffix = Join-Path $destination '05-numbered (2).ppf'
    Assert-Value '05-numbered (2).ppf' $table.Rows[4]['OutputName'] 'numbered result shows its saved filename'
    Assert-Value $true ($table.Rows[4]['Detail'].Contains('05-numbered (2).ppf')) 'numbered result displayed'
    Assert-Value $false ([IO.File]::Exists((Join-Path $destination '01-bad.ppf'))) 'failed output absent'
    Assert-Value 7 @(Get-ChildItem -LiteralPath $destination -File -Force).Count 'destination contents and staging cleanup'
    $good = Join-Path $destination ([IO.Path]::GetFileNameWithoutExtension($inputs[1].Name) + '.ppf')
    foreach ($outputFile in @($good, $overwrite, $nextSuffix, (Join-Path $destination '06-after.ppf'))) {
        Assert-Value 'XPFH' ([Text.Encoding]::ASCII.GetString([IO.File]::ReadAllBytes($outputFile), 0, 4)) 'PPF header'
    }

    Assert-Value $true $view.Retry.IsEnabled 'retry is available alongside error details'
    $view.Retry.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ForBatchCondition { $null -eq $script:run }
    Assert-Value ($locales[8].finished -f 0, 1) $view.BatchStatus.Text 'retry processes only failed files'
    Assert-Value '03-existing.ppf,04-overwrite.ppf,05-numbered.ppf' ($script:prompted -join ',') 'retry skips previously converted inputs'
    Assert-Value $true $view.ErrorDetails.IsEnabled 'diagnostic remains available after another failure'

    # Simulate a different process creating the final path after conversion starts.
    $racingDirectory = Join-Path $fixtureDirectory 'collision'
    [void][IO.Directory]::CreateDirectory($racingDirectory)
    $racingJob = Start-PackConversion $node $worker $inputs[1].FullName $racingDirectory
    [IO.File]::WriteAllText($racingJob.Target, 'winning output')
    $racingJob.Process.WaitForExit()
    $racingResult = Complete-PackConversion $racingJob { 'numbered' }
    Assert-Value 'converted' $racingResult.Code 'publication collision'
    Assert-Value ([IO.Path]::GetFileNameWithoutExtension($inputs[1].Name) + ' (1).ppf') ([IO.Path]::GetFileName($racingResult.Detail)) 'first available suffix'
    Assert-Value 'winning output' ([IO.File]::ReadAllText($racingJob.Target)) 'publication winner preserved'
    Assert-Value 2 @(Get-ChildItem -LiteralPath $racingDirectory -File -Force).Count 'staging cleanup'

    $invalidJob = Start-PackConversion $node $worker $inputs[0].FullName $racingDirectory
    [IO.File]::WriteAllText($invalidJob.Target, 'keep on failure')
    $invalidJob.Process.WaitForExit()
    Assert-Value 'invalidPack' (Complete-PackConversion $invalidJob { throw 'Invalid result must not prompt' }).Code 'invalid worker result'
    Assert-Value 'keep on failure' ([IO.File]::ReadAllText($invalidJob.Target)) 'invalid result preserves existing output'

    if ($Screenshot) { Set-Theme $ScreenshotTheme }
    $content = $window.Content
    $size = [Windows.Size]::new(980, 565)
    $content.Measure($size)
    $content.Arrange([Windows.Rect]::new($size))
    $content.UpdateLayout()
    $origin = [Windows.Point]::new(0, 0)
    Assert-Value $true ($view.Destination.ActualWidth -ge $view.Files.ActualWidth * 0.75) 'full-width save path'
    Assert-Value $true ($view.Destination.TranslatePoint($origin, $content).Y -lt $view.Files.TranslatePoint($origin, $content).Y) 'save path above file list'
    Assert-Value $true ($view.Convert.TranslatePoint($origin, $content).Y -gt $view.Files.TranslatePoint($origin, $content).Y) 'conversion action below file list'

    if ($Screenshot) {
        $canvas = New-Object Windows.Media.DrawingVisual
        $context = $canvas.RenderOpen()
        try {
            $bounds = [Windows.Rect]::new($size)
            $context.DrawRectangle($window.Background, $null, $bounds)
            $context.DrawRectangle([Windows.Media.VisualBrush]::new($content), $null, $bounds)
        } finally { $context.Close() }
        $bitmap = [Windows.Media.Imaging.RenderTargetBitmap]::new([int]$size.Width, [int]$size.Height, 96, 96, [Windows.Media.PixelFormats]::Pbgra32)
        $bitmap.Render($canvas)
        $encoder = New-Object Windows.Media.Imaging.PngBitmapEncoder
        $encoder.Frames.Add([Windows.Media.Imaging.BitmapFrame]::Create($bitmap))
        $stream = [IO.File]::Create($Screenshot)
        try { $encoder.Save($stream) } finally { $stream.Dispose() }
    }
    $view.ClearList.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Assert-Value 0 $table.Rows.Count 'clear all queue rows'
    Assert-Value $false $view.ClearList.IsEnabled 'empty queue disables Clear'
    Assert-Value $false $view.Convert.IsEnabled 'empty queue disables Convert'
    Assert-Value $destination $view.Destination.Text 'clear preserves destination'
    Assert-Value 7 @(Get-ChildItem -LiteralPath $destination -File -Force).Count 'clear preserves output files'
    Assert-Value 6 @(Get-ChildItem -LiteralPath $fixtureDirectory -File -Force).Count 'clear preserves input files'
    Add-PackFiles $inputs[0..2].FullName
    $view.Files.SelectedIndex = 1
    $view.Remove.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Assert-Value ($inputs[0,2].FullName -join '|') ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'removed entry no longer remembered'
    $view.ClearList.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Assert-Value 0 (Read-ConverterSettings $settingsPath).QueuedFiles.Count 'clearing queue is persisted'

    $stopInputs = Join-Path $fixtureDirectory 'stop inputs'
    $stopOutputs = Join-Path $fixtureDirectory 'stop outputs'
    [void][IO.Directory]::CreateDirectory($stopInputs)
    [void][IO.Directory]::CreateDirectory($stopOutputs)
    $names = @('01-finished', '02-stalled', '03-finished', '04-stalled', '05-queued')
    $stopPaths = foreach ($stem in $names) {
        $file = Join-Path $stopInputs "$stem.cpf"
        [IO.File]::Copy($sourceFixture, $file)
        $file
    }
    $testWorker = @'
import { writeFileSync } from 'node:fs';
if (process.argv[2].endsWith('-stalled.cpf')) {
  writeFileSync(process.argv[3], 'partially written fixture');
  setInterval(() => {}, 1000);
} else {
  await import(ORIGINAL_WORKER_URL);
}
'@
    $workerUrl = ConvertTo-Json -Compress -InputObject ([uri]$worker).AbsoluteUri
    $worker = Join-Path $stopInputs 'stall-fixture.mjs'
    [IO.File]::WriteAllText($worker, $testWorker.Replace('ORIGINAL_WORKER_URL', $workerUrl))
    Add-PackFiles $stopPaths
    Set-DestinationFolder $stopOutputs
    $view.Convert.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ForBatchCondition {
        $null -ne $script:run -and $script:run.Index -eq 1 -and
            $null -ne $script:run.Job -and [IO.File]::Exists($script:run.Job.Pending)
    }
    Assert-Value $locales[8].skipCurrent $view.ErrorDetails.Content 'active button skips current'
    Assert-Value $locales[8].cancelBatch $view.Convert.Content 'active button cancels queue'
    Assert-Value $window.Resources['Danger'].Color.ToString() $view.Convert.Background.Color.ToString() 'Cancel button is red'
    Assert-Value ($stopPaths[2..4] -join '|') ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'only later queued files remembered'
    $abandoned = $script:run.Job.Pending
    $view.ErrorDetails.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ForBatchCondition {
        $null -ne $script:run -and $script:run.Index -eq 3 -and
            $null -ne $script:run.Job -and [IO.File]::Exists($script:run.Job.Pending)
    }
    Assert-Value $false ([IO.File]::Exists($abandoned)) 'skip removed staged file'
    Assert-Value $stopPaths[4] ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'skipped and converted files are not remembered'
    $view.Convert.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ForBatchCondition { $null -eq $script:run }
    Assert-Value 'converted,skippedCurrent,converted,cancelled,cancelled' (($table.Rows | ForEach-Object { $_['Code'] }) -join ',') 'skip continues and cancel preserves completed rows'
    Assert-Value ($locales[8].cancelledSummary -f 2, 5) $view.BatchStatus.Text 'cancelled batch totals'
    Assert-Value 0 (Read-ConverterSettings $settingsPath).QueuedFiles.Count 'cancelled files are not remembered'
    Assert-Value (@('01-finished.ppf','03-finished.ppf') -join ',') ((Get-ChildItem -LiteralPath $stopOutputs -File -Force | Sort-Object Name).Name -join ',') 'only completed files survive both interruptions'
    Assert-Value $locales[8].convert $view.Convert.Content 'Convert button restored'
    Assert-Value $locales[8].errorDetails $view.ErrorDetails.Content 'Error details button restored'

    $resumeOutputs = Join-Path $fixtureDirectory 'resume outputs'
    [void][IO.Directory]::CreateDirectory($resumeOutputs)
    $view.ClearList.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Add-PackFiles $stopPaths
    Set-DestinationFolder $resumeOutputs
    $view.Convert.RaiseEvent([Windows.RoutedEventArgs]::new([Windows.Controls.Button]::ClickEvent))
    Wait-ForBatchCondition {
        $null -ne $script:run -and $script:run.Index -eq 1 -and
            $null -ne $script:run.Job -and [IO.File]::Exists($script:run.Job.Pending)
    }
    $script:windowWasClosed = $false
    $window.Add_Closed({ $script:windowWasClosed = $true })
    $window.Close()
    Wait-ForBatchCondition { $script:windowWasClosed }
    Assert-Value $null $script:run 'batch stopped before window closed'
    Assert-Value ($stopPaths[2..4] -join '|') ((Read-ConverterSettings $settingsPath).QueuedFiles -join '|') 'closing preserves only pending files'
    Assert-Value '01-finished.ppf' ((Get-ChildItem -LiteralPath $resumeOutputs -File -Force).Name -join '|') 'closing preserves completed output and cleans the active stage'
    Write-Output 'Windows smoke checks passed using synthetic CPF files.'
} finally {
    if ($null -ne $script:run -and $null -ne $script:run.Job) {
        $timer.Stop()
        $job = $script:run.Job
        if (-not $job.Process.HasExited) { $job.Process.Kill(); $job.Process.WaitForExit() }
        Close-PackConversion $job
    }
    # Delete only this test's directory and the files it generated.
    $temporaryRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    if (-not $fixtureDirectory.StartsWith($temporaryRoot, [StringComparison]::OrdinalIgnoreCase) -or
        [IO.Path]::GetFileName($fixtureDirectory) -notmatch '^cpf-test-[a-f0-9]{32}$') {
        throw "Unexpected fixture directory $fixtureDirectory"
    }
    Remove-Item -LiteralPath $fixtureDirectory -Recurse -Force
}
