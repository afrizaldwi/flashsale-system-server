param([Parameter(Mandatory)][string]$Directory)
$ErrorActionPreference = 'Stop'
$resultRoot = (Resolve-Path 'results/p3-write-scaling').Path
$directoryPath = (Resolve-Path -LiteralPath $Directory).Path
if (!$directoryPath.StartsWith($resultRoot + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'Use an existing write experiment result directory'
}
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Windows.Forms.DataVisualization
$rows = (Get-Content -LiteralPath (Join-Path $directoryPath 'comparisons.json') -Raw | ConvertFrom-Json).trials

function Save-ExperimentChart([string]$File, [string]$Title, [string]$Field, [string]$Unit, [bool]$ErrorGate) {
    $chart = New-Object System.Windows.Forms.DataVisualization.Charting.Chart
    try {
        $chart.Width = 1400
        $chart.Height = 780
        $chart.BackColor = [Drawing.Color]::White
        $area = $chart.ChartAreas.Add('measured')
        $area.AxisX.Interval = 1
        $area.AxisX.LabelStyle.Angle = -30
        $area.AxisX.MajorGrid.Enabled = $false
        $area.AxisY.Title = $Unit
        $area.AxisY.Minimum = 0
        $area.AxisY.MajorGrid.LineColor = [Drawing.Color]::LightGray
        $chart.Titles.Add($Title).Font = [Drawing.Font]::new('Segoe UI', [single]18, [Drawing.FontStyle]::Bold)
        $chart.Legends.Add('comparison').Docking = 'Bottom'
        $before = $chart.Series.Add('Stage A single writer')
        $after = $chart.Series.Add('Stage C two inventory writers')
        $before.Color = [Drawing.Color]::FromArgb(22,82,132)
        $after.Color = [Drawing.Color]::FromArgb(166,71,22)
        if ($ErrorGate) {
            $area.AxisY.Maximum = 100
            $gate = $chart.Series.Add('5% technical error threshold')
            $gate.ChartType = 'Line'
            $gate.BorderWidth = 2
            $gate.BorderDashStyle = 'Dash'
            $gate.Color = [Drawing.Color]::DarkSlateGray
        }
        $position = 0.0
        foreach ($measurement in $rows) {
            $label = $measurement.workload.name
            $position += 1.0
            $beforeIndex = $before.Points.AddXY($position, [double]$measurement.A.$Field)
            $afterIndex = $after.Points.AddXY($position, [double]$measurement.C.$Field)
            $before.Points[$beforeIndex].AxisLabel = $label
            $after.Points[$afterIndex].AxisLabel = $label
            if ($ErrorGate) { [void]$gate.Points.AddXY($position, 5.0) }
        }
        $chart.SaveImage((Join-Path $directoryPath $File), 'Png')
    } finally { $chart.Dispose() }
}

Save-ExperimentChart 'write-throughput.png' 'Committed checkout orders per second' 'rate' 'orders/s' $false
Save-ExperimentChart 'write-errors.png' 'Technical error rates by matched scenario' 'technicalPercent' '%' $true
