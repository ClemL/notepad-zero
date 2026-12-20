using System.Data;
using System.Globalization;
using Azure.Core;
using Azure.Identity;
using Microsoft.Data.SqlClient;
using Scratchpad.Sidecar.Tsql;

namespace Scratchpad.Sidecar.Sql;

public sealed record QueryRequest(string Server, string Database, string Sql, bool ReadOnly);

public sealed record ResultSet(IReadOnlyList<string> Columns, IReadOnlyList<object?[]> Rows, int? RowsAffected = null);

public sealed record QueryResult(IReadOnlyList<ResultSet> ResultSets, IReadOnlyList<string> Messages, long ElapsedMs);

/// <summary>
/// Runs T-SQL against Azure SQL with Entra ID (DefaultAzureCredential: Azure CLI, Visual Studio, VS Code,
/// Azure PowerShell, environment, managed identity). No passwords are stored or accepted (spec §5.1).
/// Read-only mode wraps every batch in one transaction that is always rolled back.
/// </summary>
public sealed class SqlQueryRunner(TokenCredential? credential = null)
{
    public const int MaxRowsPerResultSet = 10_000;
    private static readonly string[] Scopes = ["https://database.windows.net/.default"];
    private readonly TokenCredential _credential = credential ?? new DefaultAzureCredential();

    /// <summary>Splits on GO using the parser (so "GO" inside strings or comments is not a separator).</summary>
    public static IReadOnlyList<string> SplitBatches(string sql)
    {
        var script = TsqlLinter.Parse(sql, out var errors);
        if (errors.Count > 0 || script is null)
        {
            var e = errors.FirstOrDefault();
            throw new InvalidOperationException(e is null ? "The script could not be parsed." : $"Syntax error at line {e.Line}, column {e.Column}: {e.Message}. Nothing was executed.");
        }
        return script.Batches.Select(b => sql.Substring(b.StartOffset, b.FragmentLength)).Where(s => s.Trim().Length > 0).ToList();
    }

    public static string BuildConnectionString(QueryRequest req)
    {
        if (string.IsNullOrWhiteSpace(req.Server) || string.IsNullOrWhiteSpace(req.Database)) throw new ArgumentException("Server and database are required.");
        return new SqlConnectionStringBuilder
        {
            DataSource = req.Server.Contains(',') || req.Server.StartsWith("tcp:", StringComparison.OrdinalIgnoreCase) ? req.Server : $"tcp:{req.Server},1433",
            InitialCatalog = req.Database,
            Encrypt = SqlConnectionEncryptOption.Mandatory,
            TrustServerCertificate = false,
            ConnectTimeout = 30,
            ApplicationName = "Scratchpad",
            ApplicationIntent = req.ReadOnly ? ApplicationIntent.ReadOnly : ApplicationIntent.ReadWrite,
        }.ConnectionString;
    }

    public async Task<QueryResult> RunAsync(QueryRequest req, CancellationToken ct)
    {
        var started = System.Diagnostics.Stopwatch.StartNew();
        var batches = SplitBatches(req.Sql);
        var messages = new List<string>();
        var sets = new List<ResultSet>();

        await using var conn = new SqlConnection(BuildConnectionString(req));
        conn.AccessTokenCallback = async (_, token) =>
        {
            var t = await _credential.GetTokenAsync(new TokenRequestContext(Scopes), token);
            return new SqlAuthenticationToken(t.Token, t.ExpiresOn);
        };
        conn.InfoMessage += (_, e) => messages.Add(e.Message);
        await conn.OpenAsync(ct);
        await using var tx = req.ReadOnly ? (SqlTransaction)await conn.BeginTransactionAsync(IsolationLevel.ReadCommitted, ct) : null;
        try
        {
            foreach (var batch in batches)
            {
                await using var cmd = new SqlCommand(batch, conn, tx) { CommandTimeout = 600 };
                await using var reader = await cmd.ExecuteReaderAsync(ct);
                do
                {
                    if (reader.FieldCount == 0) continue;
                    var cols = Enumerable.Range(0, reader.FieldCount).Select(reader.GetName).ToList();
                    var rows = new List<object?[]>();
                    var total = 0;
                    while (await reader.ReadAsync(ct))
                    {
                        total++;
                        if (rows.Count >= MaxRowsPerResultSet) continue;
                        var row = new object?[reader.FieldCount];
                        for (var i = 0; i < row.Length; i++) row[i] = ToJsonValue(reader.GetValue(i));
                        rows.Add(row);
                    }
                    if (total > rows.Count) messages.Add($"Showing the first {rows.Count:N0} of {total:N0} rows.");
                    sets.Add(new ResultSet(cols, rows));
                } while (await reader.NextResultAsync(ct));
                await reader.CloseAsync();
                if (reader.RecordsAffected >= 0) messages.Add($"({reader.RecordsAffected:N0} row(s) affected)");
            }
        }
        finally
        {
            if (tx is not null)
            {
                await tx.RollbackAsync(CancellationToken.None);
                messages.Add("Read-only mode: the transaction was rolled back.");
            }
        }
        return new QueryResult(sets, messages, started.ElapsedMilliseconds);
    }

    /// <summary>Converts a column value to what the results grid shows: string, number, boolean or null.</summary>
    public static object? ToJsonValue(object? v) => v switch
    {
        null or DBNull => null,
        bool b => b,
        byte or short or int or float or double => v,
        long l => Math.Abs(l) <= 9_007_199_254_740_991L ? l : l.ToString(CultureInfo.InvariantCulture),
        decimal d => d.ToString(CultureInfo.InvariantCulture), // exact; JS numbers would round
        DateTime dt => dt.ToString(dt.TimeOfDay == TimeSpan.Zero ? "yyyy-MM-dd" : "yyyy-MM-dd HH:mm:ss.FFFFFFF", CultureInfo.InvariantCulture),
        DateTimeOffset dto => dto.ToString("yyyy-MM-dd HH:mm:ss.FFFFFFF zzz", CultureInfo.InvariantCulture),
        TimeSpan ts => ts.ToString("c", CultureInfo.InvariantCulture),
        byte[] bytes => "0x" + Convert.ToHexString(bytes.AsSpan(0, Math.Min(bytes.Length, 64))) + (bytes.Length > 64 ? "…" : ""),
        Guid g => g.ToString(),
        _ => Convert.ToString(v, CultureInfo.InvariantCulture),
    };
}
