using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace Scratchpad.Sidecar.Tsql;

public sealed class FormatException(string message) : Exception(message);

/// <summary>
/// Formats T-SQL with ScriptDom's script generator (uppercase keywords, semicolons, GO between batches).
/// The generator rebuilds the script from the syntax tree, which drops comments, so scripts with comments
/// are refused rather than silently stripped.
/// </summary>
public static class TsqlFormatter
{
    public static string Format(string text, bool keywordsUppercase = true, int indent = 4)
    {
        var script = TsqlLinter.Parse(text, out var errors);
        if (errors.Count > 0 || script is null)
        {
            var e = errors.FirstOrDefault();
            throw new FormatException(e is null ? "The script could not be parsed." : $"Fix the syntax error at line {e.Line}, column {e.Column} before formatting ({errors.Count} error(s)).");
        }
        if (script.ScriptTokenStream.Any(t => t.TokenType is TSqlTokenType.SingleLineComment or TSqlTokenType.MultilineComment))
        {
            throw new FormatException("This script contains comments. The T-SQL formatter rebuilds the script from the parse tree and would remove them, so it was not formatted.");
        }
        var generator = new Sql170ScriptGenerator(new SqlScriptGeneratorOptions
        {
            KeywordCasing = keywordsUppercase ? KeywordCasing.Uppercase : KeywordCasing.Lowercase,
            IncludeSemicolons = true,
            IndentationSize = indent,
            AlignClauseBodies = false,
            SqlVersion = SqlVersion.Sql170,
        });
        generator.GenerateScript(script, out var formatted);
        return formatted.Replace("\r\n", "\n").TrimEnd() + "\n";
    }
}
