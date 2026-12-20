using Microsoft.SqlServer.TransactSql.ScriptDom;

namespace Scratchpad.Sidecar.Tsql;

/// <summary>
/// T-SQL linting with the real SQL Server parser (ScriptDom). Rule ids match the browser linter
/// (packages/lint-web/src/tsql.ts) so lint configuration works the same in both builds:
/// SP000 syntax, SP001 SELECT *, SP002 UPDATE/DELETE without WHERE, SP003 NOLOCK / READ UNCOMMITTED,
/// SP005 CREATE PROC/VIEW/FUNCTION/TRIGGER not first in batch, SP006 variable from an earlier batch, SP008 = NULL.
/// SP000 reports at most one syntax error per line; ScriptDom's follow-on errors add nothing.
/// (SP004 BEGIN/END balance is a syntax error for ScriptDom and is reported as SP000.)
/// </summary>
public static class TsqlLinter
{
    public static TSqlScript? Parse(string text, out IList<ParseError> errors)
    {
        var parser = new TSql170Parser(initialQuotedIdentifiers: true);
        using var reader = new StringReader(text);
        return parser.Parse(reader, out errors) as TSqlScript;
    }

    /// <summary>
    /// Lints batch by batch (split on GO tokens), so a syntax error in one batch does not hide findings in the
    /// others. ScriptDom reports "CREATE VIEW/PROC/... not first in batch" as a generic syntax error; that case
    /// becomes SP005 and the two halves of the batch are linted separately.
    /// </summary>
    public static List<Diagnostic> Lint(string text)
    {
        var diags = new List<Diagnostic>();
        var declaredEarlier = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (var (start, end) in BatchRanges(text))
        {
            var declaredHere = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            LintPiece(text, start, end, diags, declaredEarlier, declaredHere);
            declaredEarlier.UnionWith(declaredHere);
        }
        diags.Sort((a, b) => a.Line != b.Line ? a.Line.CompareTo(b.Line) : a.Col.CompareTo(b.Col));
        return diags;
    }

    /// <summary>Offsets of each batch. A batch starts at the beginning of the line after a GO.</summary>
    internal static List<(int Start, int End)> BatchRanges(string text)
    {
        var parser = new TSql170Parser(initialQuotedIdentifiers: true);
        using var reader = new StringReader(text);
        var tokens = parser.GetTokenStream(reader, out _);
        var ranges = new List<(int, int)>();
        var start = 0;
        foreach (var t in tokens.Where(t => t.TokenType == TSqlTokenType.Go))
        {
            ranges.Add((start, t.Offset));
            var nl = text.IndexOf('\n', t.Offset);
            start = nl < 0 ? text.Length : nl + 1;
        }
        ranges.Add((start, text.Length));
        return ranges;
    }

    private static (int Line, int Col) LineCol(string text, int offset)
    {
        var line = 1;
        var lineStart = 0;
        for (var i = 0; i < offset && i < text.Length; i++)
        {
            if (text[i] == '\n') { line++; lineStart = i + 1; }
        }
        return (line, offset - lineStart + 1);
    }

    private static readonly string[] ModuleKinds = ["PROC", "PROCEDURE", "FUNCTION", "VIEW", "TRIGGER", "SCHEMA"];

    private static void LintPiece(string text, int start, int end, List<Diagnostic> diags, HashSet<string> declaredEarlier, HashSet<string> declaredHere)
    {
        var piece = text[start..end];
        if (piece.Trim().Length == 0) return;
        var (baseLine, baseCol) = LineCol(text, start);
        Diagnostic Shift(Diagnostic d) => d with
        {
            Line = d.Line + baseLine - 1,
            Col = d.Line == 1 ? d.Col + baseCol - 1 : d.Col,
            EndLine = d.EndLine + baseLine - 1,
            EndCol = d.EndLine == 1 ? d.EndCol + baseCol - 1 : d.EndCol,
        };

        var script = Parse(piece, out var errors);
        if (errors.Count > 0)
        {
            // CREATE/ALTER <module> that is not the first statement: report SP005 and lint both halves.
            var first = errors[0];
            var words = WordsAt(piece, first.Offset, 4);
            var isModule = words.Count >= 2 && words[0] is "CREATE" or "ALTER"
                && (ModuleKinds.Contains(words[1]) || (words.Count >= 4 && words[1] == "OR" && words[2] == "ALTER" && ModuleKinds.Contains(words[3])));
            if (isModule && piece[..first.Offset].Trim().Length > 0)
            {
                var head = words[1] == "OR" ? $"{words[0]} OR ALTER {Canonical(words[3])}" : $"{words[0]} {Canonical(words[1])}";
                var headLen = words[1] == "OR" ? 4 : 2;
                var span = SpanOfWords(piece, first.Offset, headLen);
                var (el, ec) = LineCol(piece, span);
                diags.Add(Shift(new Diagnostic(first.Line, first.Column, el, ec, "error", "SP005", $"{head} must be the first statement in a batch. Add GO before it.")));
                LintPiece(text, start, start + first.Offset, diags, declaredEarlier, declaredHere);
                LintPiece(text, start + first.Offset, end, diags, declaredEarlier, new HashSet<string>(StringComparer.OrdinalIgnoreCase));
                return;
            }
            var lines = new HashSet<int>();
            foreach (var e in errors)
            {
                if (!lines.Add(e.Line)) continue; // follow-on errors on the same line add nothing
                var col = Math.Max(1, e.Column);
                var len = Math.Max(1, WordsAt(piece, e.Offset, 1).FirstOrDefault()?.Length ?? 1);
                diags.Add(Shift(new Diagnostic(e.Line, col, e.Line, col + len, "error", "SP000", $"{e.Message} (ScriptDom {e.Number})")));
            }
            return;
        }
        if (script is null) return;

        var local = new List<Diagnostic>();
        script.Accept(new RuleVisitor(local));
        foreach (var batch in script.Batches)
        {
            var collector = new VariableCollector();
            batch.Accept(collector);
            foreach (var use in collector.Uses)
            {
                if (!collector.Declared.Contains(use.Name) && !declaredHere.Contains(use.Name) && declaredEarlier.Contains(use.Name))
                {
                    var (el, ec) = Positions.End(use);
                    local.Add(new Diagnostic(use.StartLine, use.StartColumn, el, ec, "error", "SP006", $"{use.Name} was declared in an earlier batch. Variables do not survive GO; redeclare it in this batch."));
                }
            }
            declaredHere.UnionWith(collector.Declared);
        }
        diags.AddRange(local.Select(Shift));
    }

    private static string Canonical(string kind) => kind == "PROC" ? "PROCEDURE" : kind;

    /// <summary>Upper-cased words starting at <paramref name="offset"/>, skipping whitespace and comments.</summary>
    private static List<string> WordsAt(string text, int offset, int count)
    {
        var words = new List<string>();
        var i = Math.Max(0, offset);
        while (i < text.Length && words.Count < count)
        {
            if (char.IsWhiteSpace(text[i])) { i++; continue; }
            if (text[i] == '-' && i + 1 < text.Length && text[i + 1] == '-') { var nl = text.IndexOf('\n', i); i = nl < 0 ? text.Length : nl + 1; continue; }
            if (text[i] == '/' && i + 1 < text.Length && text[i + 1] == '*') { var close = text.IndexOf("*/", i + 2, StringComparison.Ordinal); i = close < 0 ? text.Length : close + 2; continue; }
            var j = i;
            while (j < text.Length && (char.IsLetterOrDigit(text[j]) || text[j] is '_' or '@' or '#' or '$')) j++;
            if (j == i) j = i + 1;
            words.Add(text[i..j].ToUpperInvariant());
            i = j;
        }
        return words;
    }

    /// <summary>Offset just past the <paramref name="count"/>-th word from <paramref name="offset"/>.</summary>
    private static int SpanOfWords(string text, int offset, int count)
    {
        var i = offset;
        for (var n = 0; n < count && i < text.Length; n++)
        {
            while (i < text.Length && char.IsWhiteSpace(text[i])) i++;
            while (i < text.Length && (char.IsLetterOrDigit(text[i]) || text[i] == '_')) i++;
        }
        return i;
    }

    private sealed class VariableCollector : TSqlFragmentVisitor
    {
        public HashSet<string> Declared { get; } = new(StringComparer.OrdinalIgnoreCase);
        public List<VariableReference> Uses { get; } = [];

        public override void Visit(DeclareVariableElement node) => Declared.Add(node.VariableName.Value);
        public override void Visit(DeclareTableVariableBody node) { if (node.VariableName is not null) Declared.Add(node.VariableName.Value); }
        public override void Visit(ProcedureParameter node) => Declared.Add(node.VariableName.Value);
        public override void Visit(VariableReference node) => Uses.Add(node);
    }

    private sealed class RuleVisitor(List<Diagnostic> diags) : TSqlFragmentVisitor
    {
        private int _existsDepth;

        public override void ExplicitVisit(ExistsPredicate node)
        {
            _existsDepth++;
            base.ExplicitVisit(node);
            _existsDepth--;
        }

        public override void Visit(SelectStarExpression node)
        {
            if (_existsDepth > 0) return;
            var (el, ec) = Positions.End(node);
            diags.Add(new Diagnostic(node.StartLine, node.StartColumn, el, ec, "warning", "SP001", "Avoid SELECT *; list the columns explicitly so schema changes do not break callers."));
        }

        public override void Visit(UpdateSpecification node) => CheckWhere(node, node.WhereClause, node.FromClause, "UPDATE");
        public override void Visit(DeleteSpecification node) => CheckWhere(node, node.WhereClause, node.FromClause, "DELETE");

        private void CheckWhere(TSqlFragment node, WhereClause? where, FromClause? from, string verb)
        {
            if (where is not null) return;
            var hasJoin = from?.TableReferences.Any(t => t is JoinTableReference) ?? false;
            diags.Add(hasJoin
                ? Positions.Head(node, 2, "info", "SP002", $"{verb} has no WHERE clause; rows are limited only by the JOIN. Confirm this is intended.")
                : Positions.Head(node, 2, "warning", "SP002", $"{verb} without WHERE affects every row in the table."));
        }

        public override void Visit(TableHint node)
        {
            if (node.HintKind is not (TableHintKind.NoLock or TableHintKind.ReadUncommitted)) return;
            var name = node.HintKind == TableHintKind.NoLock ? "NOLOCK" : "READUNCOMMITTED";
            var (el, ec) = Positions.End(node);
            diags.Add(new Diagnostic(node.StartLine, node.StartColumn, el, ec, "warning", "SP003", $"{name} can return uncommitted, duplicated or missing rows. Prefer READ COMMITTED SNAPSHOT isolation."));
        }

        public override void Visit(SetTransactionIsolationLevelStatement node)
        {
            if (node.Level != IsolationLevel.ReadUncommitted) return;
            var (el, ec) = Positions.End(node);
            diags.Add(new Diagnostic(node.StartLine, node.StartColumn, el, ec, "warning", "SP003", "READ UNCOMMITTED isolation has the same risks as NOLOCK."));
        }

        public override void Visit(BooleanComparisonExpression node)
        {
            var nullSide = node.SecondExpression is NullLiteral ? node.SecondExpression : node.FirstExpression is NullLiteral ? node.FirstExpression : null;
            if (nullSide is null) return;
            var (el, ec) = Positions.End(node);
            var message = node.ComparisonType switch
            {
                BooleanComparisonType.Equals => "\"= NULL\" is never true. Use IS NULL.",
                BooleanComparisonType.NotEqualToBrackets => "\"<> NULL\" is never true. Use IS NOT NULL.",
                BooleanComparisonType.NotEqualToExclamation => "\"!= NULL\" is never true. Use IS NOT NULL.",
                _ => null,
            };
            if (message is not null) diags.Add(new Diagnostic(node.StartLine, node.StartColumn, el, ec, "warning", "SP008", message));
        }
    }
}
