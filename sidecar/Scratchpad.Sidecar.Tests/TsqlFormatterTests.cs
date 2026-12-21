using Scratchpad.Sidecar.Tsql;
using FormatException = Scratchpad.Sidecar.Tsql.FormatException;

namespace Scratchpad.Sidecar.Tests;

[TestClass]
public sealed class TsqlFormatterTests
{
    [TestMethod]
    public void UppercasesKeywordsAndKeepsBatches()
    {
        var output = TsqlFormatter.Format("select a, b from dbo.t where a = 1\ngo\nselect 2 as two");
        StringAssert.Contains(output, "SELECT a,");
        StringAssert.Contains(output, "FROM dbo.t");
        StringAssert.Contains(output, "WHERE a = 1;");
        StringAssert.Contains(output, "\nGO\n");
        StringAssert.Contains(output, "SELECT 2 AS two;");
    }

    [TestMethod]
    public void FormattingIsIdempotent()
    {
        var once = TsqlFormatter.Format("select a from dbo.t where a in (1,2) order by a desc");
        Assert.AreEqual(once, TsqlFormatter.Format(once));
    }

    [TestMethod]
    public void RefusesScriptsWithComments()
    {
        var e = Assert.Throws<FormatException>(() => TsqlFormatter.Format("-- keep me\nselect 1"));
        StringAssert.Contains(e.Message, "comments");
    }

    [TestMethod]
    public void RefusesScriptsWithSyntaxErrors()
    {
        var e = Assert.Throws<FormatException>(() => TsqlFormatter.Format("select from where"));
        StringAssert.Contains(e.Message, "line 1");
    }
}
