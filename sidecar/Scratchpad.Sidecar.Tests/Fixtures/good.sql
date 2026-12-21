-- Clean script: no findings expected.
CREATE OR ALTER PROCEDURE dbo.usp_GetClaims
    @ClaimId INT
AS
BEGIN
    SET NOCOUNT ON;
    SELECT c.ClaimId, c.Ndc, COUNT(*) AS Lines
    FROM dbo.Claims AS c
    WHERE c.ClaimId = @ClaimId
      AND EXISTS (SELECT * FROM dbo.Pharmacies AS p WHERE p.PharmacyId = c.PharmacyId)
      AND c.DeletedAt IS NULL
    GROUP BY c.ClaimId, c.Ndc;
END
GO
DECLARE @Note NVARCHAR(100) = N'GO is not a separator inside a string';
UPDATE dbo.Claims SET Note = NULL WHERE ClaimId = 1;
SET @Note = NULL;
SELECT @Note;
