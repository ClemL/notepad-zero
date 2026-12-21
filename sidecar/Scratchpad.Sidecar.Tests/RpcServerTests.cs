using System.Text.Json.Nodes;
using Scratchpad.Sidecar.Rpc;

namespace Scratchpad.Sidecar.Tests;

[TestClass]
public sealed class RpcServerTests
{
    private static async Task<JsonObject> Call(string line) => (JsonObject)JsonNode.Parse(await RpcServer.CreateDefault().HandleAsync(line, CancellationToken.None))!;

    [TestMethod]
    public async Task Ping()
    {
        var r = await Call("""{"jsonrpc":"2.0","id":7,"method":"ping","params":{}}""");
        Assert.AreEqual(7, r["id"]!.GetValue<int>());
        Assert.AreEqual("pong", r["result"]!.GetValue<string>());
    }

    [TestMethod]
    public async Task LintReturnsCamelCaseDiagnostics()
    {
        var r = await Call("""{"jsonrpc":"2.0","id":1,"method":"tsql.lint","params":{"text":"SELECT * FROM dbo.t;"}}""");
        var d = r["result"]!["diagnostics"]!.AsArray().Single()!;
        Assert.AreEqual("SP001", d["ruleId"]!.GetValue<string>());
        Assert.AreEqual(1, d["line"]!.GetValue<int>());
        Assert.AreEqual(8, d["col"]!.GetValue<int>());
        Assert.AreEqual(9, d["endCol"]!.GetValue<int>());
    }

    [TestMethod]
    public async Task FormatErrorsAreRpcErrors()
    {
        var r = await Call("""{"jsonrpc":"2.0","id":2,"method":"tsql.format","params":{"text":"-- c\nselect 1"}}""");
        Assert.AreEqual(-32000, r["error"]!["code"]!.GetValue<int>());
    }

    [TestMethod]
    public async Task UnknownMethodAndBadJson()
    {
        Assert.AreEqual(-32601, (await Call("""{"jsonrpc":"2.0","id":3,"method":"rm -rf","params":{}}"""))["error"]!["code"]!.GetValue<int>());
        Assert.AreEqual(-32700, (await Call("{not json"))["error"]!["code"]!.GetValue<int>());
        Assert.AreEqual(-32000, (await Call("""{"jsonrpc":"2.0","id":4,"method":"tsql.lint","params":{}}"""))["error"]!["code"]!.GetValue<int>());
    }
}
