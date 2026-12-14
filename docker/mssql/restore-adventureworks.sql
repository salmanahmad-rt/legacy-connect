-- Restores AdventureWorksLT from /samples once. Safe to run again.
SET NOCOUNT ON;
IF DB_ID(N'AdventureWorksLT') IS NOT NULL
BEGIN
  PRINT 'AdventureWorksLT is already restored.';
  RETURN;
END;

RESTORE DATABASE AdventureWorksLT
  FROM DISK = N'/samples/AdventureWorksLT2022.bak'
  WITH
    MOVE N'AdventureWorksLT2022_Data' TO N'/var/opt/mssql/data/AdventureWorksLT.mdf',
    MOVE N'AdventureWorksLT2022_Log' TO N'/var/opt/mssql/data/AdventureWorksLT_log.ldf',
    RECOVERY;
PRINT 'AdventureWorksLT restored.';
