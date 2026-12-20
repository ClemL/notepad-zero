using Scratchpad.Sidecar.Tsql;

namespace Scratchpad.Sidecar.Tests;

[TestClass]
public sealed class TsqlLinterTests
{
    private static string Fixture(string name) => File.ReadAllText(Path.Combine(AppContext.BaseDirectory, "Fixtures", name));

    private static List<string> Rules(string sql) => TsqlLinter.Lint(sql).Select(d => d.RuleId).ToList();

    [TestMethod]
    public void GoodFixtureHasNoFindings()
    {
        var diags = TsqlLinter.Lint(Fixture("good.sql"));
        Assert.IsEmpty(diags, string.Join("; ", diags.Select(d => $"{d.RuleId}@{d.Line}:{d.Col} {d.Message}")));
    }

    [TestMethod]
    public void BadFixtureReportsEveryRuleAtTheRightLine()
    {
        var diags = TsqlLinter.Lint(Fixture("bad.sql"));
        var found = diags.Select(d => (d.RuleId, d.Line, d.Severity)).ToHashSet();
        (string, int, string)[] expected =
        [
            ("SP001", 2, "warning"),
            ("SP003", 2, "warning"),
            ("SP008", 2, "warning"),
            ("SP002", 4, "warning"),
            ("SP006", 5, "error"),
            ("SP002", 6, "info"),
            ("SP003", 7, "warning"),
            ("SP005", 9, "error"),
        ];
        foreach (var e in expected)
        {
            Assert.Contains(e, found, $"missing {e}; got {string.Join(", ", found)}");
        }
        Assert.HasCount(expected.Length, diags);
    }

    [TestMethod]
    public void SyntaxErrorsAreSp000WithPosition()
    {
        var d = TsqlLinter.Lint("SELECT a,\nFROM dbo.t;").Single(x => x.RuleId == "SP000");
        Assert.AreEqual("error", d.Severity);
        Assert.AreEqual(2, d.Line);
        Assert.AreEqual(1, d.Col);
    }

    [TestMethod]
    public void UnbalancedBeginEndIsASyntaxError()
    {
        CollectionAssert.Contains(Rules("IF 1 = 1\nBEGIN\n  SELECT 1;\n"), "SP000");
    }

    [TestMethod]
    public void SelectStarRules()
    {
        CollectionAssert.Contains(Rules("SELECT t.* FROM dbo.t AS t;"), "SP001");
        CollectionAssert.DoesNotContain(Rules("SELECT COUNT(*) FROM dbo.t;"), "SP001");
        CollectionAssert.DoesNotContain(Rules("IF EXISTS (SELECT * FROM dbo.t) PRINT 'x';"), "SP001");
    }

    [TestMethod]
    public void NullComparisons()
    {
        CollectionAssert.Contains(Rules("SELECT a FROM dbo.t WHERE b <> NULL;"), "SP008");
        CollectionAssert.Contains(Rules("SELECT a FROM dbo.t WHERE NULL = b;"), "SP008");
        CollectionAssert.DoesNotContain(Rules("DECLARE @x INT; SET @x = NULL; UPDATE dbo.t SET c = NULL WHERE id = 1;"), "SP008");
    }

    [TestMethod]
    public void ProcedureParametersCountAsDeclared()
    {
        var sql = "DECLARE @Id INT = 1;\nGO\nCREATE PROCEDURE dbo.p @Id INT AS SELECT @Id AS Id;";
        CollectionAssert.DoesNotContain(Rules(sql), "SP006");
    }

    [TestMethod]
    public void ErrorsInOneBatchDoNotHideFindingsInOthers()
    {
        var diags = TsqlLinter.Lint("SELECT a,\nFROM dbo.t;\nGO\nSELECT * FROM dbo.u;");
        CollectionAssert.AreEquivalent(new[] { ("SP000", 2), ("SP001", 4) }, diags.Select(d => (d.RuleId, d.Line)).ToArray());
    }

    [TestMethod]
    public void HeadWordsDescribeTheStatement()
    {
        var d = TsqlLinter.Lint("SELECT 1 AS a;\nCREATE OR ALTER FUNCTION dbo.f() RETURNS INT AS BEGIN RETURN 1; END").Single(x => x.RuleId == "SP005");
        StringAssert.StartsWith(d.Message, "CREATE OR ALTER FUNCTION must be the first statement");
    }
}
