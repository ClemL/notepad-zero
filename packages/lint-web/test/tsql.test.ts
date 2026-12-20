import { describe, expect, it } from "vitest";
import { lintTsql } from "../src/tsql";

const rules = (sql: string) => lintTsql(sql).map((d) => d.ruleId);

describe("T-SQL web linter", () => {
  it("flags SELECT * but not COUNT(*) or EXISTS (SELECT *)", () => {
    expect(rules("SELECT * FROM dbo.Claims")).toEqual(["SP001"]);
    expect(rules("SELECT TOP (10) * FROM dbo.Claims")).toEqual(["SP001"]);
    expect(rules("SELECT DISTINCT c.* FROM dbo.Claims c")).toEqual(["SP001"]);
    expect(rules("SELECT COUNT(*) FROM dbo.Claims")).toEqual([]);
    expect(rules("IF EXISTS (SELECT * FROM dbo.Claims) PRINT 'x'")).toEqual([]);
    expect(rules("SELECT a * 2 FROM t")).toEqual([]);
  });

  it("flags UPDATE/DELETE without WHERE", () => {
    expect(rules("UPDATE dbo.Claims SET Paid = 1")).toEqual(["SP002"]);
    expect(rules("DELETE FROM dbo.Claims")).toEqual(["SP002"]);
    expect(rules("DELETE FROM dbo.Claims WHERE Id = 1")).toEqual([]);
    expect(rules("UPDATE c SET Paid = 1 FROM dbo.Claims c WHERE c.Id = 1")).toEqual([]);
    expect(rules("UPDATE c SET x = (SELECT 1 WHERE 1=1) FROM t c")).toEqual(["SP002"]);
    expect(rules("DELETE FROM a\nSELECT 1 FROM b WHERE x = 1")).toEqual(["SP002"]);
  });

  it("does not flag trigger/FK/permission uses of UPDATE/DELETE", () => {
    expect(rules("CREATE TRIGGER trg ON dbo.T AFTER UPDATE, DELETE AS BEGIN IF UPDATE(Col) PRINT 1 END")).toEqual([]);
    expect(rules("ALTER TABLE a ADD CONSTRAINT fk FOREIGN KEY (b) REFERENCES c(d) ON DELETE CASCADE ON UPDATE NO ACTION")).toEqual([]);
    expect(rules("GRANT SELECT, UPDATE ON dbo.T TO r")).toEqual([]);
    expect(rules("UPDATE STATISTICS dbo.T")).toEqual([]);
  });

  it("downgrades UPDATE ... JOIN without WHERE to info", () => {
    const d = lintTsql("UPDATE c SET Paid = 1 FROM dbo.Claims c JOIN dbo.Batch b ON b.Id = c.BatchId");
    expect(d.map((x) => [x.ruleId, x.severity])).toEqual([["SP002", "info"]]);
  });

  it("flags NOLOCK hints", () => {
    expect(rules("SELECT a FROM t WITH (NOLOCK) WHERE x = 1")).toEqual(["SP003"]);
    expect(rules("SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED")).toEqual(["SP003"]);
  });

  it("checks BEGIN/END balance, including CASE and TRY/CATCH", () => {
    expect(rules("BEGIN SELECT 1 FROM t WHERE x = 1")).toEqual(["SP004"]);
    expect(rules("SELECT 1 FROM t WHERE x = 1 END")).toEqual(["SP004"]);
    expect(rules("BEGIN TRY SELECT CASE WHEN a = 1 THEN 2 END FROM t WHERE x = 1 END TRY BEGIN CATCH THROW; END CATCH")).toEqual([]);
    expect(rules("BEGIN TRAN; UPDATE t SET a = 1 WHERE b = 2; COMMIT")).toEqual([]);
    expect(rules("BEGIN TRY SELECT 1 END CATCH")).toEqual(["SP004"]);
  });

  it("checks GO batch rules", () => {
    expect(rules("SET NOCOUNT ON;\nCREATE PROCEDURE dbo.p AS SELECT 1")).toEqual(["SP005"]);
    expect(rules("SET NOCOUNT ON;\nGO\nCREATE OR ALTER PROCEDURE dbo.p AS SELECT 1")).toEqual([]);
    expect(rules("DECLARE @x int = 1;\nGO\nSELECT @x;")).toEqual(["SP006"]);
    expect(rules("DECLARE @x int = 1;\nGO\nDECLARE @x int = 2;\nSELECT @x;")).toEqual([]);
    expect(rules("DECLARE @x int;\nGO\nCREATE PROCEDURE p @x int AS SELECT @x")).toEqual([]);
  });

  it("reports unterminated tokens and parentheses", () => {
    expect(rules("SELECT 'abc FROM t")).toContain("SP000");
    expect(rules("SELECT (1 FROM t")).toContain("SP000");
    expect(rules("/* outer /* inner */ still comment */ SELECT 1 FROM t WHERE a = 1")).toEqual([]);
    expect(rules("/* never closed")).toEqual(["SP000"]);
  });

  it("flags comparisons with NULL in conditions only", () => {
    expect(rules("SELECT a FROM t WHERE b = NULL")).toEqual(["SP008"]);
    expect(rules("SELECT a FROM t WHERE b <> NULL")).toEqual(["SP008"]);
    expect(rules("UPDATE t SET b = NULL WHERE a = 1")).toEqual([]);
    expect(rules("DECLARE @a int = NULL; SET @a = NULL;")).toEqual([]);
  });

  it("treats GO only when alone on a line", () => {
    expect(rules("SELECT 1 AS go FROM t WHERE x = 1")).toEqual([]);
    expect(rules("DECLARE @x int;\n  GO 2 -- repeat\nSELECT @x")).toEqual(["SP006"]);
  });

  it("returns 1-based positions", () => {
    const [d] = lintTsql("\n  SELECT * FROM t");
    expect([d.line, d.col]).toEqual([2, 10]);
  });
});
