using Microsoft.Data.SqlClient;
using Scratchpad.Sidecar.Sql;

namespace Scratchpad.Sidecar.Tests;

[TestClass]
public sealed class SqlQueryRunnerTests
{
    [TestMethod]
    public void SplitsOnGoButNotInsideStringsOrComments()
    {
        var batches = SqlQueryRunner.SplitBatches("SELECT 'GO' AS a;\n/*\nGO\n*/\nGO\nSELECT 2 AS b;\nGO\n");
        Assert.HasCount(2, batches);
        StringAssert.Contains(batches[0], "'GO'");
        StringAssert.Contains(batches[1], "SELECT 2");
    }

    [TestMethod]
    public void SyntaxErrorsStopExecutionBeforeConnecting()
    {
        var e = Assert.Throws<InvalidOperationException>(() => SqlQueryRunner.SplitBatches("SELECT FROM WHERE"));
        StringAssert.Contains(e.Message, "Nothing was executed");
    }

    [TestMethod]
    public void ConnectionStringIsEncryptedAndPasswordless()
    {
        var cs = new SqlConnectionStringBuilder(SqlQueryRunner.BuildConnectionString(new QueryRequest("contoso.database.windows.net", "Claims", "", ReadOnly: true)));
        Assert.AreEqual("tcp:contoso.database.windows.net,1433", cs.DataSource);
        Assert.AreEqual("Claims", cs.InitialCatalog);
        Assert.AreEqual(SqlConnectionEncryptOption.Mandatory, cs.Encrypt);
        Assert.IsFalse(cs.TrustServerCertificate);
        Assert.AreEqual(ApplicationIntent.ReadOnly, cs.ApplicationIntent);
        Assert.AreEqual("", cs.Password);
        Assert.AreEqual("", cs.UserID);
        Assert.Throws<ArgumentException>(() => SqlQueryRunner.BuildConnectionString(new QueryRequest("", "db", "", false)));
    }

    [TestMethod]
    public void ConvertsValuesForTheGrid()
    {
        Assert.IsNull(SqlQueryRunner.ToJsonValue(DBNull.Value));
        Assert.AreEqual(42, SqlQueryRunner.ToJsonValue(42));
        Assert.AreEqual("12345678901234567.89", SqlQueryRunner.ToJsonValue(12345678901234567.89m));
        Assert.AreEqual("9007199254740993", SqlQueryRunner.ToJsonValue(9007199254740993L));
        Assert.AreEqual("2026-12-20", SqlQueryRunner.ToJsonValue(new DateTime(2026, 12, 20)));
        Assert.AreEqual("2026-12-20 13:05:00.5", SqlQueryRunner.ToJsonValue(new DateTime(2026, 12, 20, 13, 5, 0, 500)));
        Assert.AreEqual("0x00FF", SqlQueryRunner.ToJsonValue(new byte[] { 0, 255 }));
        Assert.IsTrue((bool)SqlQueryRunner.ToJsonValue(true)!);
    }
}
