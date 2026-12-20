import { describe, expect, it } from "vitest";
import { lintPowerShell } from "../src/powershell";

const rules = (s: string) => lintPowerShell(s).map((d) => d.ruleId);

describe("PowerShell web linter", () => {
  it("flags aliases in command position only", () => {
    expect(rules("gci C:\\ | % { $_.Name } | ? { $_ }")).toEqual(["PSAvoidUsingCmdletAliases", "PSAvoidUsingCmdletAliases", "PSAvoidUsingCmdletAliases"]);
    expect(rules("foreach ($x in $list) { $x }")).toEqual([]);
    expect(rules("$list | foreach { $_ }")).toEqual(["PSAvoidUsingCmdletAliases"]);
    expect(rules("$h = @{ type = 'a'; sort = 1 }")).toEqual([]);
    expect(rules("Get-ChildItem | Sort-Object Name")).toEqual([]);
    expect(rules("# gci in a comment\n'ls in a string'")).toEqual([]);
  });

  it("flags Write-Host and Invoke-Expression", () => {
    expect(rules("Write-Host 'hi'")).toEqual(["PSAvoidUsingWriteHost"]);
    expect(rules("Invoke-Expression $cmd")).toEqual(["PSAvoidUsingInvokeExpression"]);
    expect(rules("iex $cmd")).toEqual(["PSAvoidUsingCmdletAliases"]);
  });

  it("flags hard-coded credentials", () => {
    expect(rules("$Password = 'hunter22'")).toEqual(["PSAvoidHardcodedCredentials"]);
    expect(rules("$pat = $env:AZDO_PAT")).toEqual([]);
    expect(rules("$s = ConvertTo-SecureString 'p@ss' -AsPlainText -Force")).toEqual(["PSAvoidUsingConvertToSecureStringWithPlainText"]);
    expect(rules("Connect-Thing -Password 'abc123'")).toEqual(["PSAvoidUsingPlainTextForPassword"]);
  });

  it("detects syntax errors", () => {
    expect(rules("function f { 'x'")).toEqual(["PSParseError"]);
    expect(rules("'unterminated")).toEqual(["PSParseError"]);
    expect(rules("<# never closed")).toEqual(["PSParseError"]);
    expect(rules("@'\nhere\n'@\n$x = \"$(Get-Date)\"")).toEqual([]);
    expect(rules("@\"\nnot closed")).toEqual(["PSParseError"]);
    expect(rules("$a = (1 + 2]")).toContain("PSParseError");
    expect(rules("\"a `\" b\"")).toEqual([]);
  });
});
