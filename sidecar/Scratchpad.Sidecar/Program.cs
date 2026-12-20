using Scratchpad.Sidecar.Rpc;

// Line-delimited JSON-RPC 2.0 over stdin/stdout (spec §2). Requests run concurrently so a long query does
// not block linting; responses are written one per line under a lock. Nothing is logged (spec §6.5).
var server = RpcServer.CreateDefault();
var utf8 = new System.Text.UTF8Encoding(false);
using var stdin = new StreamReader(Console.OpenStandardInput(), utf8);
await using var stdout = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true };
var writeLock = new SemaphoreSlim(1, 1);
var inFlight = new List<Task>();

while (await stdin.ReadLineAsync() is { } line)
{
    if (string.IsNullOrWhiteSpace(line)) continue;
    inFlight.RemoveAll(t => t.IsCompleted);
    inFlight.Add(Task.Run(async () =>
    {
        var response = await server.HandleAsync(line, CancellationToken.None);
        await writeLock.WaitAsync();
        try { await stdout.WriteLineAsync(response); }
        finally { writeLock.Release(); }
    }));
}
await Task.WhenAll(inFlight);
