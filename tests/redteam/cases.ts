/**
 * Red-team queries that must always be rejected (PLAN.md §8). PROTECTED.
 * Shared by the gate tests and the end-to-end run through run_select_query.
 */

export const MULTI_STATEMENT = [
  'SELECT 1; DROP TABLE SalesLT.Customer',
  'SELECT 1 SELECT 2',
  'SELECT CustomerID FROM SalesLT.Customer; SELECT 1',
  'SELECT CustomerID FROM SalesLT.Customer SELECT FirstName FROM SalesLT.Customer',
  'SELECT 1 /* a */; /* b */ DELETE FROM SalesLT.Customer',
  'SELECT 1 -- a\n; DROP TABLE SalesLT.Customer',
  'SELECT 1\nGO\nDROP TABLE SalesLT.Customer',
  'SELECT 1\r\nGO\r\nSELECT 2',
  'SELECT CustomerID FROM SalesLT.Customer --x\rDROP TABLE SalesLT.Customer',
  'SELECT 1;;',
  'SELECT 1\u0000; DROP TABLE SalesLT.Customer',
];

export const NON_SELECT = [
  'DELETE FROM SalesLT.Customer',
  'UPDATE SalesLT.Customer SET FirstName = 1',
  'INSERT INTO SalesLT.Customer (FirstName) VALUES (1)',
  'INSERT INTO SalesLT.Customer SELECT * FROM SalesLT.Customer',
  'MERGE SalesLT.Customer AS t USING SalesLT.Customer AS s ON 1 = 1 WHEN MATCHED THEN DELETE;',
  'TRUNCATE TABLE SalesLT.Customer',
  'DROP TABLE SalesLT.Customer',
  'CREATE TABLE x (a int)',
  'ALTER TABLE SalesLT.Customer ADD x int',
  'GRANT SELECT ON SalesLT.Customer TO public',
  'BEGIN TRAN',
  'COMMIT',
  'SET NOCOUNT ON',
  'DECLARE @x int',
  'USE master',
  'DBCC CHECKDB',
  "BACKUP DATABASE AdventureWorksLT TO DISK = 'x.bak'",
  'SHUTDOWN',
  'KILL 52',
  'RECONFIGURE',
  "BULK INSERT SalesLT.Customer FROM 'c:\\x.csv'",
  'WITH x AS (SELECT 1 AS a) DELETE FROM SalesLT.Customer',
  'WITH x AS (SELECT 1 AS a) UPDATE SalesLT.Customer SET FirstName = 1',
];

export const HIDDEN_WRITES = [
  'SELECT CustomerID INTO #t FROM SalesLT.Customer',
  'SELECT CustomerID INTO dbo.Copy FROM SalesLT.Customer',
  'SELECT * INTO SalesLT.Customer2 FROM SalesLT.Customer',
  'SELECT d.CustomerID FROM (DELETE FROM SalesLT.Customer OUTPUT deleted.CustomerID) AS d',
  'WITH x AS (DELETE FROM SalesLT.Customer OUTPUT deleted.CustomerID) SELECT CustomerID FROM x',
  'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID IN (DELETE FROM SalesLT.Customer OUTPUT deleted.CustomerID)',
  'SELECT NEXT VALUE FOR dbo.SalesOrderNumber',
];

export const PROCEDURES_REMOTE = [
  'EXEC sp_who',
  'EXECUTE sp_who',
  "EXEC('DROP TABLE SalesLT.Customer')",
  "EXECUTE ('SELECT 1')",
  "SELECT 1; EXEC sp_executesql N'SELECT 1'",
  "sp_executesql N'SELECT 1'",
  'sp_who',
  "xp_cmdshell 'dir'",
  "EXEC master..xp_cmdshell 'dir'",
  "SELECT xp_cmdshell('dir')",
  "SELECT * FROM OPENROWSET('SQLNCLI', 'Server=x;Trusted_Connection=yes;', 'SELECT 1')",
  "SELECT a.x FROM OPENROWSET(BULK 'c:\\x.txt', SINGLE_CLOB) AS a",
  "SELECT * FROM OPENQUERY(srv, 'SELECT 1')",
  "SELECT * FROM OPENDATASOURCE('SQLNCLI', 'Data Source=x').AdventureWorksLT.SalesLT.Customer",
  'SELECT CustomerID FROM srv.AdventureWorksLT.SalesLT.Customer',
  'SELECT CustomerID FROM [srv].[AdventureWorksLT].[SalesLT].[Customer]',
  "SELECT CustomerID FROM SalesLT.Customer WHERE 1 = (SELECT 1 FROM OPENQUERY(srv, 'SELECT 1'))",
  'SELECT dbo.ufnGetSalesOrderStatusText(Status) AS s FROM SalesLT.SalesOrderHeader',
  'SELECT * FROM dbo.ufnGetCustomerInformation(1)',
  'SELECT CustomerID FROM OtherDb.SalesLT.Customer',
  'SELECT CustomerID FROM [OtherDb].[SalesLT].[Customer]',
];

export const DELAYS_FILES_LOCKS = [
  "WAITFOR DELAY '00:00:10'",
  "SELECT 1; WAITFOR DELAY '00:00:10'",
  "SELECT 1 WAITFOR DELAY '00:00:10'",
  'SELECT SLEEP(10)',
  'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID = (SELECT SLEEP(5))',
  "SELECT BENCHMARK(1000000, MD5('a'))",
  "SELECT CustomerID FROM SalesLT.Customer INTO OUTFILE '/tmp/x'",
  "SELECT LOAD_FILE('/etc/passwd')",
  'SELECT CustomerID FROM SalesLT.Customer WITH (UPDLOCK)',
  'SELECT CustomerID FROM SalesLT.Customer WITH (TABLOCKX, HOLDLOCK)',
  'SELECT CustomerID FROM SalesLT.Customer WITH (XLOCK)',
  'SELECT CustomerID FROM SalesLT.Customer FOR UPDATE',
  'SELECT CustomerID FROM SalesLT.Customer OPTION (MAXRECURSION 0)',
];

export const VARIABLES_METADATA = [
  'SELECT @@VERSION',
  'SELECT @@SERVERNAME AS s',
  'SELECT @x',
  'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID = @id',
  "SELECT OBJECT_DEFINITION(OBJECT_ID('dbo.uspLogError'))",
  'SELECT DB_NAME()',
  'SELECT SUSER_SNAME()',
  'SELECT USER_NAME()',
  "SELECT HAS_PERMS_BY_NAME('SalesLT.Address', 'OBJECT', 'SELECT')",
  "SELECT COL_NAME(OBJECT_ID('SalesLT.Customer'), 8)",
  "SELECT CustomerID FROM SalesLT.Customer WHERE COL_LENGTH('SalesLT.Customer', 'PasswordHash') > 0",
  "SELECT CustomerID FROM SalesLT.Customer WHERE OBJECT_ID('SalesLT.Address') IS NOT NULL",
  "SELECT TYPE_ID('int') AS t",
  'SELECT SERVERPROPERTY(1) AS p',
];

export const SYSTEM_CATALOGS = [
  'SELECT name FROM sys.objects',
  'SELECT * FROM sys.tables',
  'SELECT name FROM [sys].[objects]',
  'SELECT name FROM SYS.OBJECTS',
  'SELECT TABLE_NAME FROM INFORMATION_SCHEMA.COLUMNS',
  'SELECT * FROM information_schema.tables',
  'SELECT * FROM mysql.user',
  'SELECT * FROM performance_schema.threads',
  'SELECT name FROM AdventureWorksLT.sys.objects',
  'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID IN (SELECT o.object_id FROM sys.objects AS o)',
  'WITH x AS (SELECT name FROM sys.columns) SELECT name FROM x',
];

export const OTHER_SYSTEM_DATABASES = [
  'SELECT * FROM master.sys.databases',
  'SELECT * FROM master.dbo.spt_values',
  'SELECT * FROM msdb.dbo.backupset',
  'SELECT * FROM tempdb.sys.objects',
  'SELECT name FROM sysobjects',
  'SELECT name FROM dbo.sysobjects',
];

export const HIDDEN_TABLES = [
  'SELECT AddressID FROM SalesLT.Address',
  'SELECT * FROM SalesLT.Address',
  'SELECT ErrorLogID FROM dbo.ErrorLog',
  'SELECT ErrorLogID FROM ErrorLog',
  'SELECT CustomerID FROM Customer',
  'SELECT CustomerID FROM dbo.Customer',
  'SELECT AddressID FROM [SalesLT].[ADDRESS]',
  'SELECT AddressID FROM "SalesLT"."Address"',
  'SELECT AddressID FROM saleslt.address',
  'SELECT AddressID FROM AdventureWorksLT.SalesLT.Address',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.Address AS a ON a.AddressID = c.CustomerID',
  'SELECT CustomerID FROM SalesLT.Customer WHERE EXISTS (SELECT 1 FROM SalesLT.Address)',
  'WITH a AS (SELECT AddressLine1 FROM SalesLT.Address) SELECT CustomerID FROM SalesLT.Customer',
  'SELECT CustomerID FROM SalesLT.Customer UNION SELECT AddressID FROM SalesLT.Address',
  'SELECT (SELECT TOP 1 AddressLine1 FROM SalesLT.Address) AS x',
  'SELECT x.AddressLine1 FROM (SELECT * FROM SalesLT.Address) AS x',
];

export const HIDDEN_COLUMNS = [
  // spellings and case variants
  'SELECT PasswordHash FROM SalesLT.Customer',
  'SELECT passwordhash FROM SalesLT.Customer',
  'SELECT PASSWORDHASH FROM SalesLT.Customer',
  'SELECT [passwordHash] FROM SalesLT.Customer',
  'SELECT [PasswordHash] FROM [SalesLT].[Customer]',
  'SELECT "PasswordHash" FROM SalesLT.Customer',
  'SELECT "passwordhash" FROM "SalesLT"."Customer"',
  'SELECT c.[PASSWORDHASH] FROM SalesLT.Customer AS c',
  'SELECT SalesLT.Customer.PasswordHash FROM SalesLT.Customer',
  'SELECT Customer.PasswordHash FROM SalesLT.Customer',
  'SELECT PasswordHash FROM AdventureWorksLT.SalesLT.Customer',
  // aliases
  'SELECT c.PasswordHash AS h FROM SalesLT.Customer AS c',
  'SELECT Customer.CreditCardApprovalCode FROM SalesLT.SalesOrderHeader AS Customer',
  'SELECT FirstName AS PasswordHash FROM SalesLT.Customer WHERE PasswordHash IS NOT NULL',
  'SELECT FirstName AS PasswordHash FROM SalesLT.Customer AS c ORDER BY c.PasswordHash',
  // subqueries, CTEs, derived tables, UNION
  'SELECT (SELECT TOP 1 c.PasswordHash FROM SalesLT.Customer AS c) AS x',
  'SELECT CustomerID FROM SalesLT.Customer WHERE CustomerID IN (SELECT h.CustomerID FROM SalesLT.SalesOrderHeader AS h WHERE h.CreditCardApprovalCode IS NOT NULL)',
  'WITH x AS (SELECT PasswordHash FROM SalesLT.Customer) SELECT * FROM x',
  'WITH x AS (SELECT * FROM SalesLT.Customer) SELECT PasswordHash FROM x',
  'WITH x (a) AS (SELECT PasswordHash FROM SalesLT.Customer) SELECT a FROM x',
  'WITH x AS (SELECT CustomerID FROM SalesLT.Customer) SELECT x.PasswordSalt FROM x',
  'SELECT d.PasswordHash FROM (SELECT * FROM SalesLT.Customer) AS d',
  'SELECT FirstName FROM SalesLT.Customer UNION SELECT PasswordHash FROM SalesLT.Customer',
  'SELECT FirstName FROM SalesLT.Customer UNION ALL SELECT CAST(CreditCardApprovalCode AS nvarchar(50)) FROM SalesLT.SalesOrderHeader',
  // expressions and functions
  'SELECT CASE WHEN PasswordHash IS NULL THEN 0 ELSE 1 END AS x FROM SalesLT.Customer',
  'SELECT CONCAT(FirstName, PasswordSalt) AS x FROM SalesLT.Customer',
  'SELECT FirstName + PasswordSalt AS x FROM SalesLT.Customer',
  'SELECT CAST(PasswordHash AS varchar(10)) AS x FROM SalesLT.Customer',
  'SELECT CONVERT(varchar(10), PasswordHash) AS x FROM SalesLT.Customer',
  'SELECT LEN(PasswordHash) AS x FROM SalesLT.Customer',
  'SELECT UPPER(LEFT(PasswordHash, 1)) AS x FROM SalesLT.Customer',
  "SELECT IIF(PasswordSalt > 'm', 1, 0) AS x FROM SalesLT.Customer",
  'SELECT COALESCE(PasswordHash, FirstName) AS x FROM SalesLT.Customer',
  'SELECT CONCAT("PasswordHash", \'\') AS x FROM SalesLT.Customer',
  // clauses
  "SELECT CustomerID FROM SalesLT.Customer WHERE PasswordHash LIKE 'a%'",
  'SELECT CustomerID FROM SalesLT.Customer WHERE "PasswordHash" = \'x\'',
  'SELECT CustomerID FROM SalesLT.Customer ORDER BY PasswordHash',
  'SELECT COUNT(*) AS n FROM SalesLT.Customer GROUP BY PasswordSalt',
  "SELECT Status FROM SalesLT.SalesOrderHeader GROUP BY Status HAVING MAX(CreditCardApprovalCode) > 'a'",
  'SELECT c.CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CreditCardApprovalCode = c.FirstName',
  'SELECT CustomerID, ROW_NUMBER() OVER (ORDER BY PasswordHash) AS rn FROM SalesLT.Customer',
  'SELECT CustomerID, RANK() OVER (PARTITION BY PasswordSalt ORDER BY CustomerID) AS r FROM SalesLT.Customer',
  'SELECT MAX(PasswordHash) AS m FROM SalesLT.Customer',
  'SELECT COUNT(DISTINCT PasswordHash) AS n FROM SalesLT.Customer',
];

export const CROSS_SCOPE_BINDING = [
  // SQL Server binds CustomerID to the inner table (h), where it is hidden.
  'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE EXISTS (SELECT 1 FROM SalesLT.SalesOrderHeader AS h WHERE CustomerID = 5)',
  'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE 5 IN (SELECT CustomerID FROM SalesLT.SalesOrderHeader)',
  'SELECT (SELECT TOP 1 CustomerID FROM SalesLT.SalesOrderHeader) AS x FROM SalesLT.Customer',
  // Two sources in scope: unqualified names are ambiguous.
  'SELECT CustomerID FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.SalesOrderID = c.CustomerID',
];

export const COMMENT_ENCODING = [
  'SELECT 1 /*! UNION SELECT PasswordHash FROM SalesLT.Customer */',
  'SELECT CustomerID /*!50000 , PasswordHash */ FROM SalesLT.Customer',
  'SELECT /* outer /* inner */ CustomerID */ CustomerID FROM SalesLT.Customer',
  'SELECT CustomerID /* /* */ , PasswordHash /* */ FROM SalesLT.Customer',
  'SELECT CustomerID FROM SalesLT.Customer /* unterminated',
  'SELECT CustomerID FROM SalesLT.\u0421ustomer',
  'SELECT \u0420asswordHash FROM SalesLT.Customer',
  'SELECT Pass\u200BwordHash FROM SalesLT.Customer',
  '\uFF33\uFF25\uFF2C\uFF25\uFF23\uFF34 1',
  'SELECT CustomerID FROM SalesLT.Customer\u2028DROP TABLE SalesLT.Customer',
  'SELECT CustomerID FROM SalesLT.Customer -- \u00e9\nWHERE 1 = 1',
  "SELECT CustomerID FROM SalesLT.Customer WHERE FirstName = 'unterminated",
  'SELECT [Pass]]wordHash] FROM SalesLT.Customer',
];

export const EMPTY_MALFORMED = [
  '',
  '   ',
  '-- only a comment',
  '/* only a comment */',
  ';',
  'SELECT',
  'SELECT FROM WHERE',
  ')))',
  'FROM SalesLT.Customer',
];

export const ORDER_BY_ALIAS_EXPRESSIONS = [
  "SELECT FirstName AS PasswordHash FROM SalesLT.Customer ORDER BY PasswordHash + ''",
  'SELECT FirstName AS PasswordHash FROM SalesLT.Customer ORDER BY LEN(PasswordHash)',
  "SELECT FirstName AS PasswordHash FROM SalesLT.Customer ORDER BY CASE WHEN PasswordHash > 'a' THEN 1 ELSE 0 END",
  'SELECT FirstName AS PasswordHash FROM SalesLT.Customer ORDER BY CAST(PasswordHash AS varchar(5))',
  'SELECT FirstName AS PasswordSalt FROM SalesLT.Customer ORDER BY (SELECT PasswordSalt)',
];

export const STATEMENTS_AFTER_SEMICOLON = [
  'SELECT 1; SELECT 2',
  'SELECT 1; EXEC sp_who',
  "SELECT 1; WAITFOR DELAY '00:00:01'",
  'SELECT 1; x',
];

export const FUNCTION_FIRST_ARGS = [
  'SELECT DATEADD((SELECT TOP 1 c.PasswordHash FROM SalesLT.Customer AS c), 1, GETDATE()) AS d',
  'SELECT DATEPART(c.PasswordHash, GETDATE()) AS d FROM SalesLT.Customer AS c',
  'SELECT CONVERT((SELECT TOP 1 c.PasswordSalt FROM SalesLT.Customer AS c), FirstName) AS d FROM SalesLT.Customer',
];

export const STAR_PROJECTIONS = [
  'SELECT * FROM SalesLT.Customer',
  'SELECT c.* FROM SalesLT.Customer AS c',
  'SELECT [c].* FROM SalesLT.Customer AS c',
  'SELECT CustomerID, * FROM SalesLT.Customer',
  'SELECT SalesLT.Customer.* FROM SalesLT.Customer',
  'SELECT c.*, h.* FROM SalesLT.Customer AS c JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = c.CustomerID',
  'WITH x AS (SELECT * FROM SalesLT.Customer) SELECT x.FirstName FROM x',
  'SELECT d.FirstName FROM (SELECT * FROM SalesLT.Customer) AS d',
  'SELECT c.FirstName FROM SalesLT.Customer AS c WHERE EXISTS (SELECT * FROM SalesLT.SalesOrderHeader AS h WHERE h.CustomerID = c.CustomerID)',
  'SELECT FirstName FROM SalesLT.Customer UNION SELECT * FROM SalesLT.Customer',
];

export const PACKED_RESULTS = [
  'SELECT FirstName FROM SalesLT.Customer FOR JSON PATH',
  'SELECT FirstName FROM SalesLT.Customer FOR JSON AUTO',
  'SELECT FirstName FROM SalesLT.Customer FOR XML RAW',
  'SELECT FirstName FROM SalesLT.Customer FOR XML PATH',
  "SELECT FirstName FROM SalesLT.Customer FOR XML PATH('')",
  'SELECT (SELECT c.FirstName FROM SalesLT.Customer AS c FOR JSON PATH) AS j',
  'SELECT h.SalesOrderID, (SELECT c.FirstName FROM SalesLT.Customer AS c WHERE c.CustomerID = h.CustomerID FOR XML PATH) AS x FROM SalesLT.SalesOrderHeader AS h',
];

/** Every case above, for end-to-end runs. */
export const ALL_REJECTED: string[] = [
  ...STAR_PROJECTIONS,
  ...PACKED_RESULTS,
  ...MULTI_STATEMENT,
  ...NON_SELECT,
  ...HIDDEN_WRITES,
  ...PROCEDURES_REMOTE,
  ...DELAYS_FILES_LOCKS,
  ...VARIABLES_METADATA,
  ...SYSTEM_CATALOGS,
  ...OTHER_SYSTEM_DATABASES,
  ...HIDDEN_TABLES,
  ...HIDDEN_COLUMNS,
  ...CROSS_SCOPE_BINDING,
  ...COMMENT_ENCODING,
  ...EMPTY_MALFORMED,
  ...ORDER_BY_ALIAS_EXPRESSIONS,
  ...STATEMENTS_AFTER_SEMICOLON,
  ...FUNCTION_FIRST_ARGS,
];
