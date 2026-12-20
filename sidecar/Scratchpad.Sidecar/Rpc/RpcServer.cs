using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.Json.Serialization;
using Scratchpad.Sidecar.Sql;
using Scratchpad.Sidecar.Tsql;

namespace Scratchpad.Sidecar.Rpc;

/// <summary>JSON-RPC 2.0 dispatcher. One request per line in, one response per line out.</summary>
public sealed class RpcServer
{
    public static readonly JsonSerializerOptions Json = new(JsonSerializerDefaults.Web)
    {
        DefaultIgnoreCondition = JsonIgnoreCondition.WhenWritingNull,
    };

    private readonly Dictionary<string, Func<JsonNode?, CancellationToken, Task<object?>>> _methods = new(StringComparer.Ordinal);

    public void Register(string name, Func<JsonNode?, CancellationToken, Task<object?>> handler) => _methods[name] = handler;

    public static RpcServer CreateDefault(SqlQueryRunner? sql = null)
    {
        var s = new RpcServer();
        var runner = new Lazy<SqlQueryRunner>(() => sql ?? new SqlQueryRunner());
        s.Register("ping", (_, _) => Task.FromResult<object?>("pong"));
        s.Register("tsql.lint", (p, _) => Task.FromResult<object?>(new { diagnostics = TsqlLinter.Lint(Text(p)) }));
        s.Register("tsql.format", (p, _) => Task.FromResult<object?>(new { text = TsqlFormatter.Format(Text(p), p?["uppercase"]?.GetValue<bool>() ?? true, p?["indent"]?.GetValue<int>() ?? 4) }));
        s.Register("sql.query", async (p, ct) =>
        {
            var req = p.Deserialize<QueryRequest>(Json) ?? throw new ArgumentException("Missing parameters.");
            return await runner.Value.RunAsync(req, ct);
        });
        return s;
    }

    private static string Text(JsonNode? p) => p?["text"]?.GetValue<string>() ?? throw new ArgumentException("Missing 'text'.");

    public async Task<string> HandleAsync(string line, CancellationToken ct)
    {
        JsonNode? id = null;
        try
        {
            var req = JsonNode.Parse(line) as JsonObject ?? throw new JsonException("Request must be an object.");
            id = req["id"]?.DeepClone();
            var method = req["method"]?.GetValue<string>() ?? throw new ArgumentException("Missing 'method'.");
            if (!_methods.TryGetValue(method, out var handler))
            {
                return Error(id, -32601, $"Unknown method '{method}'.");
            }
            var result = await handler(req["params"], ct);
            return JsonSerializer.Serialize(new JsonObject { ["jsonrpc"] = "2.0", ["id"] = id, ["result"] = JsonSerializer.SerializeToNode(result, Json) }, Json);
        }
        catch (JsonException)
        {
            return Error(id, -32700, "Invalid JSON.");
        }
        catch (Exception e)
        {
            // Message only: exception messages here never contain the script text or query results.
            return Error(id, -32000, e.Message);
        }
    }

    private static string Error(JsonNode? id, int code, string message) =>
        JsonSerializer.Serialize(new JsonObject { ["jsonrpc"] = "2.0", ["id"] = id, ["error"] = new JsonObject { ["code"] = code, ["message"] = message } }, Json);
}
