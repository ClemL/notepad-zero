<#
.SYNOPSIS
    Scratchpad PowerShell worker: line-delimited JSON-RPC 2.0 over stdin/stdout.

.DESCRIPTION
    Started once by the desktop app and kept warm, so PSScriptAnalyzer loads only once (spec §4.3).
    Methods:
      ping                                  -> "pong"
      ps.lint       { text, settingsPath? } -> { diagnostics: [...], analyzer: bool }
      ps.format     { text, settingsPath? } -> { text }
      ps.parameters { text }                -> { parameters: [...] }
    Parse errors always come from the PowerShell AST; analyzer rules are added when the PSScriptAnalyzer
    module is installed (Install-Module PSScriptAnalyzer -Scope CurrentUser).
    The script text arrives in memory; nothing is written to disk and nothing is logged.
#>
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
$utf8 = New-Object System.Text.UTF8Encoding($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8

$script:Analyzer = $null
function Get-Analyzer {
    if ($null -eq $script:Analyzer) {
        $script:Analyzer = [bool](Get-Module -ListAvailable -Name PSScriptAnalyzer)
        if ($script:Analyzer) { Import-Module PSScriptAnalyzer -ErrorAction SilentlyContinue | Out-Null }
    }
    return $script:Analyzer
}

function ConvertTo-Severity([string]$s) {
    switch ($s) {
        'Error' { 'error' }
        'ParseError' { 'error' }
        'Warning' { 'warning' }
        default { 'info' }
    }
}

function Invoke-Lint($p) {
    $tokens = $null; $errors = $null
    [void][System.Management.Automation.Language.Parser]::ParseInput([string]$p.text, [ref]$tokens, [ref]$errors)
    $diags = New-Object System.Collections.Generic.List[object]
    foreach ($e in $errors) {
        $diags.Add(@{
            line = $e.Extent.StartLineNumber; col = $e.Extent.StartColumnNumber
            endLine = $e.Extent.EndLineNumber; endCol = [Math]::Max($e.Extent.EndColumnNumber, $e.Extent.StartColumnNumber + 1)
            severity = 'error'; ruleId = 'PSParseError'; message = $e.Message; source = 'PowerShell'
        })
    }
    $hasAnalyzer = Get-Analyzer
    if ($hasAnalyzer -and $errors.Count -eq 0 -and ([string]$p.text).Trim().Length -gt 0) {
        $saArgs = @{ ScriptDefinition = [string]$p.text }
        if ($p.settingsPath -and (Test-Path -LiteralPath $p.settingsPath)) { $saArgs.Settings = [string]$p.settingsPath }
        foreach ($r in @(Invoke-ScriptAnalyzer @saArgs 2>$null)) {
            $ext = $r.Extent
            $diags.Add(@{
                line = $r.Line; col = [Math]::Max(1, [int]$r.Column)
                endLine = if ($ext) { $ext.EndLineNumber } else { $r.Line }
                endCol = if ($ext) { $ext.EndColumnNumber } else { [int]$r.Column + 1 }
                severity = ConvertTo-Severity ([string]$r.Severity); ruleId = [string]$r.RuleName; message = [string]$r.Message; source = 'PSScriptAnalyzer'
            })
        }
    }
    return @{ diagnostics = @($diags.ToArray()); analyzer = $hasAnalyzer }
}

function Invoke-Format($p) {
    if (-not (Get-Analyzer)) { throw 'Formatting requires the PSScriptAnalyzer module (Install-Module PSScriptAnalyzer -Scope CurrentUser).' }
    $saArgs = @{ ScriptDefinition = [string]$p.text }
    if ($p.settingsPath -and (Test-Path -LiteralPath $p.settingsPath)) { $saArgs.Settings = [string]$p.settingsPath }
    return @{ text = (Invoke-Formatter @saArgs) }
}

function Get-Parameters($p) {
    $tokens = $null; $errors = $null
    $ast = [System.Management.Automation.Language.Parser]::ParseInput([string]$p.text, [ref]$tokens, [ref]$errors)
    $out = New-Object System.Collections.Generic.List[object]
    if ($ast.ParamBlock) {
        foreach ($param in $ast.ParamBlock.Parameters) {
            $mandatory = $false
            foreach ($a in $param.Attributes) {
                if ($a -is [System.Management.Automation.Language.AttributeAst] -and $a.TypeName.Name -in 'Parameter', 'System.Management.Automation.ParameterAttribute') {
                    foreach ($na in $a.NamedArguments) {
                        if ($na.ArgumentName -eq 'Mandatory') {
                            $mandatory = $na.ExpressionOmitted -or ($na.Argument.Extent.Text -match '^\$true$|^1$')
                        }
                    }
                }
            }
            $type = $param.StaticType
            $out.Add(@{
                name = $param.Name.VariablePath.UserPath
                type = if ($type) { $type.Name } else { 'Object' }
                mandatory = [bool]$mandatory
                defaultValue = if ($param.DefaultValue) { ($param.DefaultValue.Extent.Text -replace "^['""]|['""]$", '') } else { $null }
                isSwitch = ($type -eq [System.Management.Automation.SwitchParameter])
            })
        }
    }
    return @{ parameters = @($out.ToArray()) }
}

while ($true) {
    $line = [Console]::In.ReadLine()
    if ($null -eq $line) { break }
    if ($line.Trim().Length -eq 0) { continue }
    $id = $null
    try {
        $req = $line | ConvertFrom-Json
        $id = $req.id
        $result = switch ($req.method) {
            'ping' { 'pong' }
            'ps.lint' { Invoke-Lint $req.params }
            'ps.format' { Invoke-Format $req.params }
            'ps.parameters' { Get-Parameters $req.params }
            default { throw "Unknown method '$($req.method)'." }
        }
        $resp = @{ jsonrpc = '2.0'; id = $id; result = $result }
    } catch {
        $resp = @{ jsonrpc = '2.0'; id = $id; error = @{ code = -32000; message = $_.Exception.Message } }
    }
    [Console]::Out.WriteLine((ConvertTo-Json -InputObject $resp -Depth 8 -Compress))
    [Console]::Out.Flush()
}
