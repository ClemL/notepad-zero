using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace Scratchpad.Sidecar.Tsql;

/// <summary>Same shape as the editor's Diagnostic (1-based lines and columns).</summary>
public sealed record Diagnostic(int Line, int Col, int EndLine, int EndCol, string Severity, string RuleId, string Message, string Source = "ScriptDom");

internal static class Positions
{
    /// <summary>End position (exclusive column) of a fragment, from its last token.</summary>
    public static (int Line, int Col) End(TSqlFragment f)
    {
        if (f.ScriptTokenStream is null || f.LastTokenIndex < 0) return (f.StartLine, f.StartColumn + 1);
        var t = f.ScriptTokenStream[f.LastTokenIndex];
        return EndOfToken(t);
    }

    public static (int Line, int Col) EndOfToken(TSqlParserToken t)
    {
        var text = t.Text ?? "";
        var nl = text.LastIndexOf('\n');
        if (nl < 0) return (t.Line, t.Column + Math.Max(1, text.Length));
        return (t.Line + text.Count(c => c == '\n'), text.Length - nl);
    }

    /// <summary>Diagnostic spanning the first <paramref name="tokenCount"/> non-whitespace tokens of a fragment.</summary>
    public static Diagnostic Head(TSqlFragment f, int tokenCount, string severity, string rule, string message)
    {
        var stream = f.ScriptTokenStream;
        if (stream is null) return new Diagnostic(f.StartLine, f.StartColumn, f.StartLine, f.StartColumn + 1, severity, rule, message);
        var last = f.FirstTokenIndex;
        var seen = 0;
        for (var i = f.FirstTokenIndex; i <= f.LastTokenIndex && seen < tokenCount; i++)
        {
            if (stream[i].TokenType is TSqlTokenType.WhiteSpace or TSqlTokenType.SingleLineComment or TSqlTokenType.MultilineComment) continue;
            last = i;
            seen++;
        }
        var (el, ec) = EndOfToken(stream[last]);
        return new Diagnostic(f.StartLine, f.StartColumn, el, ec, severity, rule, message);
    }
}
