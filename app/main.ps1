param([switch]$LoadOnly)

$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName PresentationFramework, System.Windows.Forms
. (Join-Path $PSScriptRoot 'batch.ps1')
. (Join-Path $PSScriptRoot 'settings.ps1')

$root = Split-Path -Parent $PSScriptRoot
$settingsPath = Join-Path $root '.cpf-to-ppf-settings.json'
$importFolder = Join-Path $root '.cpf-to-ppf-imports'
$dropSource = Join-Path $PSScriptRoot 'drop-files.cs'
$worker = Join-Path $root 'src\worker.mjs'
$node = Join-Path $root 'runtime\node.exe'
if (-not [IO.File]::Exists($node)) {
    $node = (Get-Command node.exe -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1).Source
}
if ($node -and ([Diagnostics.FileVersionInfo]::GetVersionInfo($node).ProductMajorPart -lt 24)) {
    $node = $null
}

$locales = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'locales.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$themes = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'themes.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$appearance = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'appearance.json') -Raw -Encoding UTF8 | ConvertFrom-Json
$version = (Get-Content -LiteralPath (Join-Path $root 'VERSION') -Raw).Trim()
[xml]$design = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'window.xaml') -Raw -Encoding UTF8
[xml]$conflictDesign = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'conflict.xaml') -Raw -Encoding UTF8
$reader = New-Object System.Xml.XmlNodeReader $design
try { $window = [Windows.Markup.XamlReader]::Load($reader) } finally { $reader.Close() }
$productTitle = $window.Title
$view = @{}
foreach ($name in @('Language', 'Theme', 'ThemeMenu', 'ThemeChoices', 'Files', 'Add', 'Remove', 'ClearList', 'OutputLabel', 'Destination', 'Browse', 'Convert', 'ErrorDetails', 'Retry', 'BatchStatus', 'Progress')) {
    $view[$name] = $window.FindName($name)
}

$table = New-Object Data.DataTable
foreach ($name in @('Name', 'Path', 'Code', 'Status', 'Detail', 'Diagnostic', 'PackTitle', 'OutputName')) {
    [void]$table.Columns.Add($name, [string])
}
foreach ($name in @('Count', 'Warnings')) {
    [void]$table.Columns.Add($name, [int])
}
[void]$table.Columns.Add('IsError', [bool])
$view.Files.ItemsSource = $table.DefaultView
$script:locale = $locales[0]
$script:theme = 'system'
$script:appliedTheme = ''
$themeButtons = @{}
$themeTimer = New-Object Windows.Threading.DispatcherTimer
$themeTimer.Interval = [TimeSpan]::FromSeconds(1)
$script:run = $null
$script:lastBatch = $null
$timer = New-Object Windows.Threading.DispatcherTimer
$timer.Interval = [TimeSpan]::FromMilliseconds(100)

function Update-Controls {
    $idle = $null -eq $script:run
    $language = $script:locale
    $view.Add.IsEnabled = $idle
    $view.Remove.IsEnabled = $idle -and $view.Files.SelectedItems.Count -gt 0
    $view.ClearList.IsEnabled = $idle -and $table.Rows.Count -gt 0
    $view.Browse.IsEnabled = $idle
    $hasFailures = $table.Select('IsError = true').Count -gt 0
    $view.Retry.Visibility = if ($hasFailures) { 'Visible' } else { 'Collapsed' }
    $view.Retry.IsEnabled = $false
    if ($idle) {
        $view.Convert.Content = $language.convert
        $view.Convert.IsEnabled = $node -and $table.Rows.Count -gt 0 -and [IO.Directory]::Exists($view.Destination.Text)
        $view.Retry.IsEnabled = $hasFailures -and $view.Convert.IsEnabled
        $view.ErrorDetails.Content = $language.errorDetails
        $view.ErrorDetails.IsEnabled = $view.Files.SelectedItems.Count -eq 1 -and
            -not [string]::IsNullOrWhiteSpace($view.Files.SelectedItem.Row['Diagnostic'])
        $buttonBackground = 'Accent'
        $buttonForeground = 'OnAccent'
    } else {
        $view.Convert.Content = $language.cancelBatch
        $view.Convert.IsEnabled = $script:run.Interruption -notin @('cancel', 'exit')
        $view.ErrorDetails.Content = $language.skipCurrent
        $view.ErrorDetails.IsEnabled = $null -ne $script:run.Job -and -not $script:run.Interruption
        $buttonBackground = 'Danger'
        $buttonForeground = 'OnDanger'
    }
    $view.Convert.SetResourceReference([Windows.Controls.Control]::BackgroundProperty, $buttonBackground)
    $view.Convert.SetResourceReference([Windows.Controls.Control]::BorderBrushProperty, $buttonBackground)
    $view.Convert.SetResourceReference([Windows.Controls.Control]::ForegroundProperty, $buttonForeground)
}

function Save-CurrentSettings {
    param([switch]$ReportFailure, [string[]]$DiscardedFiles)

    $queuedFiles = @(foreach ($row in $table.Rows) {
        if ($row['Code'] -eq 'queued') { $row['Path'] }
    })
    try {
        Save-ConverterSettings $settingsPath $view.Destination.Text $queuedFiles $script:preferredLanguage $script:theme
    } catch {
        Write-Verbose $_.Exception.Message
        if ($ReportFailure) {
            Show-ConverterMessage $script:locale.preferenceError
        }
        return
    }
    foreach ($path in $DiscardedFiles) {
        $folder = [IO.Path]::GetDirectoryName($path)
        if ([IO.Path]::GetDirectoryName($folder) -ine $importFolder -or [IO.Path]::GetFileName($folder) -notmatch '^[a-f0-9]{32}$') { continue }
        try {
            [IO.File]::Delete($path)
            [IO.Directory]::Delete($folder)
        } catch { Write-Verbose $_.Exception.Message }
    }
}

function Set-DestinationFolder {
    param([string]$Directory)

    $view.Destination.Text = $Directory
    Save-CurrentSettings -ReportFailure
}

function New-ThemeIcon {
    param([string]$Name, [int]$Size = 22)

    $path = New-Object Windows.Shapes.Path
    $path.Data = [Windows.Media.Geometry]::Parse($appearance.icons.$Name)
    $path.StrokeThickness = 1.55
    $path.StrokeStartLineCap = 'Round'
    $path.StrokeEndLineCap = 'Round'
    $path.StrokeLineJoin = 'Round'
    $path.SetResourceReference([Windows.Shapes.Shape]::StrokeProperty, 'Ink')
    $canvas = New-Object Windows.Controls.Canvas
    $canvas.Width = 22
    $canvas.Height = 22
    [void]$canvas.Children.Add($path)
    $icon = New-Object Windows.Controls.Viewbox
    $icon.Width = $Size
    $icon.Height = $Size
    $icon.FlowDirection = 'LeftToRight'
    $icon.Child = $canvas
    return $icon
}

function Update-ThemeLabel {
    $labels = $appearance.labels.($script:locale.id)
    $view.Theme.ToolTip = $labels.label
    $activeLabel = $labels.($script:theme)
    [Windows.Automation.AutomationProperties]::SetName($view.Theme, "$($labels.label) - $activeLabel")
    foreach ($mode in $themeButtons.Keys) {
        $button = $themeButtons[$mode]
        $button.ToolTip = $labels.$mode
        [Windows.Automation.AutomationProperties]::SetName($button, $labels.$mode)
    }
}

function Update-ThemeColors {
    $mode = $script:theme
    if ($mode -eq 'system') {
        $key = 'HKEY_CURRENT_USER\Software\Microsoft\Windows\CurrentVersion\Themes\Personalize'
        $lightApps = [Microsoft.Win32.Registry]::GetValue($key, 'AppsUseLightTheme', 1)
        $mode = if ($lightApps -eq 0) { 'dark' } else { 'light' }
    }
    if ($script:appliedTheme -eq $mode) { return }
    $script:appliedTheme = $mode
    foreach ($color in $themes.$mode.PSObject.Properties) {
        $brush = [Windows.Media.SolidColorBrush]::new([Windows.Media.ColorConverter]::ConvertFromString($color.Value))
        $brush.Freeze()
        $window.Resources[$color.Name] = $brush
    }
}

function Set-Theme {
    param([ValidateSet('system','dark','light')][string]$Mode)

    $Mode = $Mode.ToLowerInvariant()
    $script:theme = $Mode
    $themeTimer.Stop()
    Update-ThemeColors
    if ($Mode -eq 'system') { $themeTimer.Start() }
    $icons = New-Object Windows.Controls.StackPanel
    $icons.Orientation = 'Horizontal'
    $icons.FlowDirection = 'LeftToRight'
    [void]$icons.Children.Add((New-ThemeIcon $Mode))
    [void]$icons.Children.Add((New-ThemeIcon 'chevron' 14))
    $view.Theme.Content = $icons
    foreach ($choice in $themeButtons.Keys) {
        $active = $choice -eq $Mode
        $background = if ($active) { 'Selection' } else { 'Control' }
        $border = if ($active) { 'Accent' } else { 'Line' }
        $themeButtons[$choice].SetResourceReference([Windows.Controls.Control]::BackgroundProperty, $background)
        $themeButtons[$choice].SetResourceReference([Windows.Controls.Control]::BorderBrushProperty, $border)
    }
    Update-ThemeLabel
}

function New-ErrorDetailsWindow {
    param($Row)

    $dialog = New-Object Windows.Window
    $dialog.Title = $script:locale.errorDetails
    $dialog.Width = 580
    $dialog.Height = 295
    $dialog.MinWidth = 400
    $dialog.MinHeight = 225
    $dialog.ShowInTaskbar = $false
    $dialog.WindowStartupLocation = 'CenterOwner'
    $dialog.FlowDirection = $window.Content.FlowDirection
    $dialog.Language = $window.Content.Language
    $dialog.Background = $window.Resources['Canvas']
    $dialog.Foreground = $window.Resources['Ink']
    $dialog.Resources['Focus'] = $window.Resources['Focus']
    $dialog.FontFamily = $window.FontFamily
    $dialog.FontSize = $window.FontSize
    $layout = New-Object Windows.Controls.DockPanel
    $layout.Margin = [Windows.Thickness]::new(20)
    $heading = New-Object Windows.Controls.TextBlock
    $heading.Text = $Row['Name']
    $heading.FlowDirection = 'LeftToRight'
    $heading.FontWeight = [Windows.FontWeights]::SemiBold
    $heading.TextWrapping = 'Wrap'
    $heading.Margin = [Windows.Thickness]::new(0, 0, 0, 5)
    [Windows.Controls.DockPanel]::SetDock($heading, 'Top')
    [void]$layout.Children.Add($heading)
    $summary = New-Object Windows.Controls.TextBlock
    $summary.Text = $Row['Detail']
    $summary.TextWrapping = 'Wrap'
    $summary.Margin = [Windows.Thickness]::new(0, 0, 0, 12)
    [Windows.Controls.DockPanel]::SetDock($summary, 'Top')
    [void]$layout.Children.Add($summary)
    $close = New-Object Windows.Controls.Button
    $close.Content = $script:locale.close
    $close.IsCancel = $true
    $close.Style = $window.Resources['Action']
    $close.Background = $window.Resources['Control']
    $close.Foreground = $window.Resources['Ink']
    $close.BorderBrush = $window.Resources['Line']
    $close.HorizontalAlignment = 'Right'
    $close.Margin = [Windows.Thickness]::new(0, 12, 0, 0)
    [Windows.Controls.DockPanel]::SetDock($close, 'Bottom')
    [void]$layout.Children.Add($close)
    $diagnostic = New-Object Windows.Controls.TextBox
    $diagnostic.Text = $Row['Diagnostic']
    [Windows.Automation.AutomationProperties]::SetName($diagnostic, $script:locale.errorDetails)
    $diagnostic.FlowDirection = 'LeftToRight'
    $diagnostic.IsReadOnly = $true
    $diagnostic.TextWrapping = 'Wrap'
    $diagnostic.VerticalScrollBarVisibility = 'Auto'
    $diagnostic.Background = $window.Resources['Panel']
    $diagnostic.Foreground = $window.Resources['Ink']
    $diagnostic.BorderBrush = $window.Resources['Line']
    $diagnostic.Padding = [Windows.Thickness]::new(10)
    [void]$layout.Children.Add($diagnostic)
    if (-not $heading.Text) { $heading.Visibility = 'Collapsed' }
    if (-not $diagnostic.Text) {
        $diagnostic.Visibility = 'Collapsed'
        $dialog.MinHeight = 0
        $dialog.SizeToContent = 'Height'
    }
    $dialog.Content = $layout
    return $dialog
}

function Show-ConverterMessage {
    param([string]$Message, [string]$Diagnostic = '')

    $dialog = New-ErrorDetailsWindow @{ Name = ''; Detail = $Message; Diagnostic = $Diagnostic }
    $dialog.Owner = $window
    [void]$dialog.ShowDialog()
}

function New-OutputConflictWindow {
    param([string]$Target)

    $reader = New-Object System.Xml.XmlNodeReader $conflictDesign
    try { $dialog = [Windows.Markup.XamlReader]::Load($reader) } finally { $reader.Close() }
    foreach ($key in $window.Resources.Keys) { $dialog.Resources[$key] = $window.Resources[$key] }
    $dialog.Title = $script:locale.conflictTitle
    $dialog.FlowDirection = $window.Content.FlowDirection
    $dialog.Language = $window.Content.Language
    $dialog.Tag = 'skip'
    $dialog.FindName('Prompt').Text = $script:locale.conflictPrompt
    $targetLabel = $dialog.FindName('TargetName')
    $targetLabel.Text = [IO.Path]::GetFileName($Target)
    $targetLabel.ToolTip = $Target
    foreach ($choice in @('Overwrite', 'Numbered', 'Skip')) {
        $button = $dialog.FindName($choice)
        $button.Content = $script:locale.$choice
        $button.Tag = $choice.ToLowerInvariant()
        $button.Add_Click({
            param($sender)
            $parent = [Windows.Window]::GetWindow($sender)
            $parent.Tag = $sender.Tag
            $parent.Close()
        })
    }
    $dialog.FindName('Overwrite').IsEnabled = [IO.File]::Exists($Target)
    return $dialog
}

function Resolve-OutputConflict {
    param([string]$Target)

    $dialog = New-OutputConflictWindow $Target
    $dialog.Owner = $window
    [void]$dialog.ShowDialog()
    return [string]$dialog.Tag
}

function Set-RowResult {
    param([Data.DataRow]$Row, [string]$Code)

    $Row['Code'] = $Code
    $Row['IsError'] = $Code -in @('read', 'invalidPack', 'write', 'worker')
    $Row['Detail'] = ''
    $language = $script:locale
    if ($Row['IsError']) {
        $Row['Status'] = $language.failed
        $Row['Detail'] = $language.$Code
    } elseif ($Code -in @('converted', 'warning')) {
        $Row['Status'] = if ($Code -eq 'warning') { $language.warning } else { $language.success }
        $description = $language.itemSummary -f $Row['PackTitle'], $Row['Count']
        if ($Code -eq 'warning') { $description += '  ' + ($language.warningDetail -f $Row['Warnings']) }
        $extension = if ([IO.Path]::GetExtension($Row['Name']) -ieq '.cpi') { '.ppi' } else { '.ppf' }
        $originalName = [IO.Path]::GetFileNameWithoutExtension($Row['Name']) + $extension
        if ($Row['OutputName'] -cne $originalName) { $description += '  |  ' + $Row['OutputName'] }
        $Row['Detail'] = $description
    } elseif ($Code -eq 'skippedCurrent') {
        $Row['Status'] = $language.skipped
    } else {
        $Row['Status'] = $language.$Code
        if ($Code -eq 'skipped') { $Row['Detail'] = $language.exists }
    }
}

function Update-BatchStatus {
    $language = $script:locale
    $view.Progress.Visibility = if ($null -eq $script:run) { 'Collapsed' } else { 'Visible' }
    $view.BatchStatus.Text = ''
    if (-not $node) {
        $view.BatchStatus.Text = $language.noRuntime
    } elseif ($null -ne $script:run) {
        $view.Progress.Maximum = $script:run.Rows.Count
        $view.Progress.Value = $script:run.Index
        $view.BatchStatus.Text = $language.progress -f ($script:run.Index + 1), $script:run.Rows.Count
    } elseif ($null -ne $script:lastBatch) {
        $summary = if ($script:lastBatch.Cancelled) { $language.cancelledSummary } else { $language.finished }
        $view.BatchStatus.Text = $summary -f $script:lastBatch.Success, $script:lastBatch.Total
    }
}

function Set-Language {
    param([int]$Index)

    if ($Index -lt 0) { return }
    $script:locale = $locales[$Index]
    $language = $script:locale
    $window.Title = "$productTitle $version - " + ($language.credit -f 'KuroTan')
    $window.Content.FlowDirection = if ($language.id -in @('ar', 'fa')) { 'RightToLeft' } else { 'LeftToRight' }
    $window.Content.Language = [Windows.Markup.XmlLanguage]::GetLanguage($language.id)
    $font = switch ($language.id) {
        'hi' { 'Nirmala UI, Segoe UI' }
        'th' { 'Leelawadee UI, Segoe UI' }
        default { 'Segoe UI' }
    }
    $window.FontFamily = [Windows.Media.FontFamily]::new($font)
    [Windows.Automation.AutomationProperties]::SetName($view.Language, $language.language)
    $view.Add.Content = $language.add
    $view.Remove.Content = $language.remove
    $view.ClearList.Content = $language.clearList
    $view.OutputLabel.Content = $language.output
    $view.Browse.Content = $language.browse
    $view.Retry.Content = $language.retry
    $view.Files.Columns[0].Header = $language.files
    $view.Files.Columns[1].Header = $language.status
    $view.Files.Columns[2].Header = $language.detail
    foreach ($row in $table.Rows) { Set-RowResult $row $row['Code'] }
    Update-ThemeLabel
    Update-BatchStatus
    Update-Controls
}

function Add-PackFiles {
    param([string[]]$Paths, [switch]$Restore)

    $previousCount = $table.Rows.Count
    foreach ($path in $Paths) {
        if ([IO.Path]::GetExtension($path) -notin @('.cpf', '.cpi') -or $table.Rows.Where({ $_['Path'] -ieq $path }).Count -gt 0) { continue }
        $row = $table.NewRow()
        $row['Name'] = [IO.Path]::GetFileName($path)
        $row['Path'] = $path
        $row['Diagnostic'] = ''
        Set-RowResult $row 'queued'
        $table.Rows.Add($row)
    }
    if (-not $Restore -and $table.Rows.Count -ne $previousCount) { Save-CurrentSettings }
    $script:lastBatch = $null
    Update-BatchStatus
    Update-Controls
}

function Set-PackResult {
    param($Result)

    $row = $script:run.Rows[$script:run.Index]
    $code = $Result.Code
    if ($code -eq 'converted') {
        $script:run.Success++
        $row['PackTitle'] = $Result.Summary.title
        $row['Count'] = $Result.Summary.items
        $row['Warnings'] = $Result.Summary.warnings
        $row['OutputName'] = [IO.Path]::GetFileName($Result.Detail)
        if ($Result.Summary.warnings -gt 0) { $code = 'warning' }
    } else {
        $row['Diagnostic'] = $Result.Detail
    }
    Set-RowResult $row $code
    $script:run.Index++
    Update-Controls
}

function Request-BatchInterruption {
    param([ValidateSet('skip','cancel','exit')][string]$Mode)

    $job = $script:run.Job
    if ($null -ne $job -and -not $script:run.Interruption -and -not $job.Process.HasExited) {
        try {
            $job.Process.Kill()
        } catch {
            if (-not $job.Process.HasExited) {
                Show-ConverterMessage $script:locale.waitClose $_.Exception.Message
                return
            }
        }
    }
    $script:run.Interruption = $Mode
    Update-Controls
}

function Finish-Batch {
    param([bool]$Cancelled)

    $timer.Stop()
    $script:lastBatch = @{ Success = $script:run.Success; Total = $script:run.Rows.Count; Cancelled = $Cancelled }
    $script:run = $null
    Save-CurrentSettings
    Update-BatchStatus
    Update-Controls
}

function Invoke-BatchStep {
    $job = $script:run.Job
    if ($null -ne $job -and -not $job.Process.HasExited) { return }

    if ($script:run.Interruption -eq 'exit') {
        if ($null -ne $job) { Close-PackConversion $job }
        Finish-Batch $false
        $window.Close()
        return
    }
    if ($script:run.Interruption -eq 'cancel') {
        if ($null -ne $job) { Close-PackConversion $job }
        for ($index = $script:run.Index; $index -lt $script:run.Rows.Count; $index++) {
            Set-RowResult $script:run.Rows[$index] 'cancelled'
        }
        $closeRequested = $script:run.CloseRequested
        Finish-Batch $true
        if ($closeRequested) { $window.Close() }
        return
    }
    if ($null -ne $job) {
        if ($script:run.Interruption -eq 'skip') {
            Close-PackConversion $job
            $result = New-ConversionResult 'skippedCurrent'
        } else {
            $result = Complete-PackConversion $job ${function:Resolve-OutputConflict}
        }
        $script:run.Job = $null
        $script:run.Interruption = $null
        Set-PackResult $result
    }
    if ($script:run.Index -ge $script:run.Rows.Count) {
        Finish-Batch $false
        return
    }
    $row = $script:run.Rows[$script:run.Index]
    Set-RowResult $row 'converting'
    Save-CurrentSettings
    Update-BatchStatus
    $job = Start-PackConversion $node $worker $row['Path'] $script:run.Destination
    if ($null -ne $job.Result) {
        Set-PackResult $job.Result
    } else {
        $script:run.Job = $job
        Update-Controls
    }
}

function Start-Batch {
    param([switch]$Retry)

    if ($null -ne $script:run -or -not $view.Convert.IsEnabled) { return }
    $rows = @(foreach ($row in $table.Rows) {
        if (-not $Retry -or $row['IsError'] -eq $true) { $row }
    })
    if (-not $rows.Count) { return }
    $script:run = @{
        Rows = $rows
        Destination = $view.Destination.Text
        Index = 0
        Success = 0
        Job = $null
        Interruption = $null
        CloseRequested = $false
    }
    foreach ($row in $script:run.Rows) {
        $row['Diagnostic'] = ''
        Set-RowResult $row 'queued'
    }
    Update-Controls
    Invoke-BatchStep
    $timer.Start()
}

function Move-PackRows {
    param([Data.DataRow[]]$Rows, [Data.DataRow]$Target, [bool]$After)

    if ($script:run -or -not $Rows.Count -or $Rows -contains $Target) { return $false }
    $moving = @($table.Rows | Where-Object { $Rows -contains $_ })
    $targetIndex = $table.Rows.IndexOf($Target)
    if (-not $moving.Count -or $targetIndex -lt 0) { return $false }
    $destination = $targetIndex + [int]$After
    foreach ($row in $moving) {
        if ($table.Rows.IndexOf($row) -lt $targetIndex) { $destination-- }
    }
    $changed = $false
    for ($index = 0; $index -lt $moving.Count; $index++) {
        if ($table.Rows.IndexOf($moving[$index]) -ne $destination + $index) { $changed = $true; break }
    }
    if (-not $changed) { return $false }

    $copies = @(foreach ($row in $moving) {
        $copy = $table.NewRow()
        $copy.ItemArray = $row.ItemArray
        $copy
    })
    foreach ($row in $moving) { $table.Rows.Remove($row) }
    $view.Files.SelectedItems.Clear()
    foreach ($copy in $copies) {
        $table.Rows.InsertAt($copy, $destination)
        [void]$view.Files.SelectedItems.Add($table.DefaultView[$destination])
        $destination++
    }
    Save-CurrentSettings -ReportFailure
    return $true
}

function Find-PackRow {
    param($Source)
    while ($Source -is [Windows.Media.Visual]) {
        if ($Source -is [Windows.Controls.DataGridRow]) { return $Source }
        if ($Source -eq $view.Files) { break }
        $Source = [Windows.Media.VisualTreeHelper]::GetParent($Source)
    }
}

function Clear-RowInsertion {
    if ($script:rowInsertion) {
        $script:rowInsertion.Tag = $null
        $script:rowInsertion = $null
    }
}

$rowDragFormat = 'CPFToPPF.QueueRows'
$script:rowPress = $null
$script:draggedRows = $null
$script:rowInsertion = $null
$script:lastRowScroll = [DateTime]::MinValue

$view.Add.Add_Click({
    $dialog = New-Object Microsoft.Win32.OpenFileDialog
    $dialog.Title = $script:locale.add
    $dialog.Filter = $script:locale.chooseFiles + ' (*.cpf;*.cpi)|*.cpf;*.cpi'
    $dialog.Multiselect = $true
    $dialog.CheckFileExists = $true
    if ($dialog.ShowDialog($window)) { Add-PackFiles $dialog.FileNames }
})
$view.Files.Add_PreviewDragOver({
    param($sender, $eventArgs)
    $data = $eventArgs.Data
    if ($script:draggedRows -and $data.GetDataPresent($rowDragFormat, $false)) {
        Clear-RowInsertion
        $row = Find-PackRow $eventArgs.OriginalSource
        $eventArgs.Effects = 'None'
        if ($row -and -not $script:run -and $script:draggedRows -notcontains $row.Item.Row) {
            $row.Tag = if ($eventArgs.GetPosition($row).Y -ge $row.ActualHeight / 2) { 'After' } else { 'Before' }
            $script:rowInsertion = $row
            $eventArgs.Effects = 'Move'
        }
        if ($row -and ([DateTime]::UtcNow - $script:lastRowScroll).TotalMilliseconds -ge 120) {
            $edge = $eventArgs.GetPosition($sender).Y
            $index = $row.GetIndex()
            if ($edge -lt 54 -and $index -gt 0) {
                $sender.ScrollIntoView($sender.Items[$index - 1])
                $script:lastRowScroll = [DateTime]::UtcNow
            } elseif ($edge -gt $sender.ActualHeight - 26 -and $index + 1 -lt $sender.Items.Count) {
                $sender.ScrollIntoView($sender.Items[$index + 1])
                $script:lastRowScroll = [DateTime]::UtcNow
            }
        }
        $eventArgs.Handled = $true
        return
    }
    $eventArgs.Effects = if ($null -eq $script:run -and (
        $data.GetDataPresent([Windows.DataFormats]::FileDrop, $false) -or
        $data.GetDataPresent('FileGroupDescriptorW', $false) -or $data.GetDataPresent('FileGroupDescriptor', $false))) { 'Copy' } else { 'None' }
    $eventArgs.Handled = $true
})
$view.Files.Add_PreviewDrop({
    param($sender, $eventArgs)
    $eventArgs.Handled = $true
    $eventArgs.Effects = 'None'
    if ($null -ne $script:run) { return }
    $data = $eventArgs.Data
    if ($script:draggedRows -and $data.GetDataPresent($rowDragFormat, $false)) {
        Clear-RowInsertion
        $row = Find-PackRow $eventArgs.OriginalSource
        if ($row -and (Move-PackRows $script:draggedRows $row.Item.Row ($eventArgs.GetPosition($row).Y -ge $row.ActualHeight / 2))) {
            $eventArgs.Effects = 'Move'
        }
        return
    }
    $wideDescriptor = $data.GetDataPresent('FileGroupDescriptorW', $false)
    $virtualFiles = $wideDescriptor -or $data.GetDataPresent('FileGroupDescriptor', $false)
    $temporary = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') + '\'
    $paths = New-Object 'System.Collections.Generic.List[string]'
    $failed = $false
    if ($data.GetDataPresent([Windows.DataFormats]::FileDrop, $false)) {
        try {
            foreach ($source in @($data.GetData([Windows.DataFormats]::FileDrop, $false))) {
                if ($source -isnot [string] -or [IO.Path]::GetExtension($source) -notin @('.cpf', '.cpi') -or -not [IO.File]::Exists($source)) { continue }
                $source = [IO.Path]::GetFullPath($source)
                if ($source.StartsWith($temporary, [StringComparison]::OrdinalIgnoreCase)) {
                    $folder = Join-Path $importFolder ([guid]::NewGuid().ToString('N'))
                    [void][IO.Directory]::CreateDirectory($folder)
                    $target = Join-Path $folder ([IO.Path]::GetFileName($source))
                    try { [IO.File]::Copy($source, $target); $paths.Add($target) }
                    catch {
                        [IO.File]::Delete($target)
                        [IO.Directory]::Delete($folder)
                        throw
                    }
                } else {
                    $paths.Add($source)
                }
            }
        } catch { $failed = $true; Write-Verbose $_.Exception.Message }
    }
    if ($paths.Count -eq 0 -and $virtualFiles) {
        try {
            if (-not ('DroppedCpfFiles' -as [type])) { Add-Type -Path $dropSource }
            $paths.AddRange([DroppedCpfFiles]::Extract($data, $importFolder, $wideDescriptor))
            $failed = $false
        } catch { $failed = $true; Write-Verbose $_.Exception.Message }
    }
    if ($paths.Count -gt 0) {
        Add-PackFiles $paths.ToArray()
        $eventArgs.Effects = 'Copy'
    }
    if ($failed) { Show-ConverterMessage $script:locale.read }
})
$view.Remove.Add_Click({
    $discarded = @($view.Files.SelectedItems | ForEach-Object { $_.Row['Path'] })
    foreach ($selected in @($view.Files.SelectedItems)) { $table.Rows.Remove($selected.Row) }
    Save-CurrentSettings -DiscardedFiles $discarded
    $script:lastBatch = $null
    Update-BatchStatus
    Update-Controls
})
$view.ClearList.Add_Click({
    $discarded = @($table.Rows | ForEach-Object { $_['Path'] })
    $table.Clear()
    Save-CurrentSettings -DiscardedFiles $discarded
    $script:lastBatch = $null
    Update-BatchStatus
    Update-Controls
})
$view.Browse.Add_Click({
    $dialog = New-Object Windows.Forms.FolderBrowserDialog
    try {
        $dialog.Description = $script:locale.chooseOutput
        $dialog.SelectedPath = $view.Destination.Text
        if ($dialog.ShowDialog() -eq 'OK') { Set-DestinationFolder $dialog.SelectedPath }
    } finally { $dialog.Dispose() }
})
$view.Destination.Add_TextChanged({ Update-Controls })
$view.Files.Add_PreviewMouseLeftButtonDown({
    param($sender, $eventArgs)
    $script:rowPress = $null
    if ($script:run -or [Windows.Input.Keyboard]::Modifiers -ne [Windows.Input.ModifierKeys]::None) { return }

    $hit = $eventArgs.OriginalSource
    $cell = $null
    $overText = $false
    while ($hit -is [Windows.Media.Visual] -and $hit -ne $sender) {
        if ($hit -is [Windows.Controls.TextBlock]) { $overText = $true }
        if ($hit -is [Windows.Controls.DataGridCell]) { $cell = $hit }
        if ($hit -is [Windows.Controls.DataGridRow]) {
            if ($hit.IsSelected) {
                $script:rowPress = @{ Item = $hit.Item; Position = $eventArgs.GetPosition($sender); OverText = $overText }
                if ($cell) { [void]$cell.Focus() }
                $eventArgs.Handled = $true
            } elseif (-not $overText) {
                if ($cell) { [void]$cell.Focus() }
                $hit.IsSelected = $true
                $eventArgs.Handled = $true
            }
            return
        }
        $hit = [Windows.Media.VisualTreeHelper]::GetParent($hit)
    }
})
$view.Files.Add_PreviewMouseLeftButtonUp({
    param($sender, $eventArgs)
    $press = $script:rowPress
    $script:rowPress = $null
    if (-not $press) { return }
    $row = Find-PackRow $eventArgs.OriginalSource
    if (-not $row -or $row.Item -ne $press.Item) { return }
    if ($press.OverText) { $sender.SelectedItem = $press.Item }
    else { $row.IsSelected = $false }
    $eventArgs.Handled = $true
})
$view.Files.Add_PreviewMouseMove({
    param($sender, $eventArgs)
    if ($eventArgs.LeftButton -ne [Windows.Input.MouseButtonState]::Pressed) { $script:rowPress = $null }
    if (-not $script:rowPress -or $script:run) { return }
    $delta = $eventArgs.GetPosition($sender) - $script:rowPress.Position
    if ([Math]::Abs($delta.X) -lt [Windows.SystemParameters]::MinimumHorizontalDragDistance -and
        [Math]::Abs($delta.Y) -lt [Windows.SystemParameters]::MinimumVerticalDragDistance) { return }
    $script:rowPress = $null
    $script:draggedRows = @($sender.SelectedItems | ForEach-Object { $_.Row })
    $eventArgs.Handled = $true
    if (-not $script:draggedRows.Count) { return }
    try {
        $drag = New-Object Windows.DataObject
        $drag.SetData($rowDragFormat, 'move')
        [void][Windows.DragDrop]::DoDragDrop($sender, $drag, [Windows.DragDropEffects]::Move)
    } finally {
        $script:draggedRows = $null
        Clear-RowInsertion
    }
})
$view.Files.Add_PreviewDragLeave({
    if ($script:draggedRows) { Clear-RowInsertion }
})
$view.Files.Add_SelectionChanged({ Update-Controls })
foreach ($mode in @('system', 'light', 'dark')) {
    $button = New-Object Windows.Controls.Button
    $button.Style = $window.Resources['Action']
    $button.Padding = [Windows.Thickness]::new(0)
    $button.Width = 38
    $button.Margin = [Windows.Thickness]::new(2, 0, 2, 0)
    $button.Tag = $mode
    $button.Content = New-ThemeIcon $mode
    [Windows.Controls.ToolTipService]::SetInitialShowDelay($button, 350)
    $button.Add_Click({
        param($sender)
        Set-Theme $sender.Tag
        $view.ThemeMenu.IsOpen = $false
        [void]$view.Theme.Focus()
        Save-CurrentSettings -ReportFailure
    })
    [void]$view.ThemeChoices.Children.Add($button)
    $themeButtons[$mode] = $button
}
$view.Theme.Add_Click({
    $view.ThemeMenu.IsOpen = -not $view.ThemeMenu.IsOpen
})
$view.ThemeMenu.Add_Opened({ [void]$themeButtons[$script:theme].Focus() })
$view.ThemeChoices.Add_PreviewKeyDown({
    param($sender, $eventArgs)
    if ($eventArgs.Key -eq 'Escape') {
        $eventArgs.Handled = $true
        $view.ThemeMenu.IsOpen = $false
        [void]$view.Theme.Focus()
    }
})
$themeTimer.Add_Tick({ Update-ThemeColors })
$window.Add_Closed({ $themeTimer.Stop() })
$view.ErrorDetails.Add_Click({
    if ($null -ne $script:run) {
        if ($view.ErrorDetails.IsEnabled) { Request-BatchInterruption 'skip' }
        return
    }
    $dialog = New-ErrorDetailsWindow $view.Files.SelectedItem.Row
    $dialog.Owner = $window
    [void]$dialog.ShowDialog()
})
$view.Retry.Add_Click({ Start-Batch -Retry })
$view.Convert.Add_Click({
    if ($null -ne $script:run) {
        if ($view.Convert.IsEnabled) { Request-BatchInterruption 'cancel' }
    } else {
        Start-Batch
    }
})
$timer.Add_Tick({
    # A modal conflict prompt pumps the dispatcher, so pause ticks while publishing a result.
    $timer.Stop()
    try { Invoke-BatchStep } finally {
        if ($null -ne $script:run) { $timer.Start() }
    }
})
$window.Add_Closing({
    param($sender, $eventArgs)
    if ($null -ne $script:run) {
        $eventArgs.Cancel = $true
        if ($script:run.Interruption -eq 'cancel') {
            $script:run.CloseRequested = $true
        } else {
            Request-BatchInterruption 'exit'
        }
    } else {
        $discarded = @(foreach ($row in $table.Rows) {
            if ($row['Code'] -ne 'queued' -and $row['Path'].StartsWith($importFolder + '\', [StringComparison]::OrdinalIgnoreCase)) {
                $row['Path']
            }
        })
        if ($discarded.Count -gt 0) { Save-CurrentSettings -DiscardedFiles $discarded }
    }
})

foreach ($locale in $locales) { [void]$view.Language.Items.Add($locale.name) }
$savedSettings = Read-ConverterSettings $settingsPath
$supportedLanguages = @($locales.id)
$script:preferredLanguage = if ($savedSettings.Language -cin $supportedLanguages) { $savedSettings.Language } else { '' }
$languageId = Select-ConverterLanguage $supportedLanguages $script:preferredLanguage ([Globalization.CultureInfo]::CurrentUICulture.Name)
$view.Language.SelectedIndex = [Array]::IndexOf($supportedLanguages, $languageId)
Set-Language $view.Language.SelectedIndex
Set-Theme $savedSettings.Theme
$view.Destination.Text = $savedSettings.Destination
Add-PackFiles $savedSettings.QueuedFiles -Restore
$view.Language.Add_SelectionChanged({
    if ($view.Language.SelectedIndex -lt 0) { return }
    Set-Language $view.Language.SelectedIndex
    $script:preferredLanguage = $script:locale.id
    Save-CurrentSettings -ReportFailure
})
if (-not $LoadOnly) { [void]$window.ShowDialog() }
