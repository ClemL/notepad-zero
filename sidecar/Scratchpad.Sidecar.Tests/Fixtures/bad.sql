DECLARE @Cutoff DATE = '2026-01-01';
SELECT * FROM dbo.Claims WITH (NOLOCK) WHERE DeletedAt = NULL;
GO
DELETE FROM dbo.Staging;
SELECT ClaimId FROM dbo.Claims WHERE FillDate < @Cutoff;
UPDATE c SET c.Flag = 1 FROM dbo.Claims AS c INNER JOIN dbo.Flags AS f ON f.ClaimId = c.ClaimId;
SET TRANSACTION ISOLATION LEVEL READ UNCOMMITTED;
SELECT 1 AS One;
CREATE VIEW dbo.v_Claims AS SELECT ClaimId FROM dbo.Claims;
