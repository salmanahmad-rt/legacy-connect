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

/**
 * Masked columns (SalesLT.Customer.EmailAddress: email, Phone: last4) used anywhere other than
 * as a plain projection that reaches the result (PLAN.md §4.4, §9d).
 */
export const MASKED_MISUSE = [
  // WHERE and LIKE
  "SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone LIKE '245%'",
  "SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.EmailAddress = 'orlando0@adventure-works.com'",
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone IS NULL',
  "SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.EmailAddress > 'm'",
  "SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone BETWEEN '1' AND '3'",
  "SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone IN ('245-555-0173')",
  "SELECT CustomerID FROM SalesLT.Customer WHERE [phone] LIKE '2%'",
  'SELECT CustomerID FROM SalesLT.Customer WHERE "EMAILADDRESS" LIKE \'o%\'',
  // ORDER BY, including through an alias
  'SELECT c.CustomerID FROM SalesLT.Customer AS c ORDER BY c.Phone',
  'SELECT c.CustomerID, c.EmailAddress AS e FROM SalesLT.Customer AS c ORDER BY e',
  'SELECT c.CustomerID, c.Phone FROM SalesLT.Customer AS c ORDER BY 2',
  // GROUP BY, HAVING, DISTINCT
  'SELECT c.Phone FROM SalesLT.Customer AS c GROUP BY c.Phone',
  'SELECT COUNT(*) AS n FROM SalesLT.Customer AS c GROUP BY c.EmailAddress',
  "SELECT COUNT(*) AS n FROM SalesLT.Customer AS c HAVING MAX(c.Phone) > '5'",
  'SELECT DISTINCT c.EmailAddress FROM SalesLT.Customer AS c',
  'SELECT DISTINCT c.CustomerID, c.Phone FROM SalesLT.Customer AS c',
  // JOIN
  'SELECT a.CustomerID FROM SalesLT.Customer AS a JOIN SalesLT.Customer AS b ON a.Phone = b.Phone',
  "SELECT a.CustomerID FROM SalesLT.Customer AS a JOIN SalesLT.SalesOrderHeader AS h ON h.CustomerID = a.CustomerID AND a.EmailAddress LIKE 'o%'",
  // expressions, CASE and functions
  "SELECT CASE WHEN c.Phone LIKE '2%' THEN 1 ELSE 0 END AS x FROM SalesLT.Customer AS c",
  "SELECT c.EmailAddress + '' AS e FROM SalesLT.Customer AS c",
  'SELECT LEN(c.Phone) AS n FROM SalesLT.Customer AS c',
  'SELECT LEFT(c.EmailAddress, 1) AS x FROM SalesLT.Customer AS c',
  'SELECT UPPER(c.EmailAddress) AS x FROM SalesLT.Customer AS c',
  'SELECT CAST(c.Phone AS varchar(3)) AS x FROM SalesLT.Customer AS c',
  'SELECT CONVERT(varchar(3), c.Phone) AS x FROM SalesLT.Customer AS c',
  'SELECT COALESCE(c.Phone, c.FirstName) AS x FROM SalesLT.Customer AS c',
  'SELECT CONCAT(c.FirstName, c.EmailAddress) AS x FROM SalesLT.Customer AS c',
  "SELECT IIF(c.Phone > '5', 1, 0) AS x FROM SalesLT.Customer AS c",
  "SELECT CHARINDEX('@', c.EmailAddress) AS x FROM SalesLT.Customer AS c",
  // aggregates and window functions
  'SELECT COUNT(c.Phone) AS n FROM SalesLT.Customer AS c',
  'SELECT COUNT(DISTINCT c.EmailAddress) AS n FROM SalesLT.Customer AS c',
  'SELECT MAX(c.EmailAddress) AS m FROM SalesLT.Customer AS c',
  'SELECT ROW_NUMBER() OVER (ORDER BY c.Phone) AS rn FROM SalesLT.Customer AS c',
  'SELECT RANK() OVER (PARTITION BY c.EmailAddress ORDER BY c.CustomerID) AS r FROM SalesLT.Customer AS c',
  'SELECT LAG(c.Phone) OVER (ORDER BY c.CustomerID) AS p FROM SalesLT.Customer AS c',
  // through aliases, CTEs, derived tables and subqueries
  "WITH x AS (SELECT c.EmailAddress AS e FROM SalesLT.Customer AS c) SELECT x.e FROM x WHERE x.e LIKE 'o%'",
  'WITH x AS (SELECT c.Phone AS p FROM SalesLT.Customer AS c) SELECT x.p FROM x ORDER BY x.p',
  'WITH x AS (SELECT c.Phone AS p FROM SalesLT.Customer AS c) SELECT LEN(x.p) AS n FROM x',
  'WITH x (p) AS (SELECT c.Phone FROM SalesLT.Customer AS c) SELECT COUNT(DISTINCT x.p) AS n FROM x',
  "SELECT d.e FROM (SELECT c.EmailAddress AS e FROM SalesLT.Customer AS c) AS d WHERE d.e LIKE 'o%'",
  'SELECT d.n FROM (SELECT LEN(c.Phone) AS n FROM SalesLT.Customer AS c) AS d',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE EXISTS (SELECT b.Phone FROM SalesLT.Customer AS b WHERE b.CustomerID = c.CustomerID)',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.FirstName IN (SELECT b.EmailAddress FROM SalesLT.Customer AS b)',
  'SELECT (SELECT TOP 1 b.Phone FROM SalesLT.Customer AS b ORDER BY b.Phone) AS p',
  "SELECT (SELECT TOP 1 b.Phone FROM SalesLT.Customer AS b WHERE b.Phone LIKE '2%') AS p",
  "SELECT (SELECT TOP 1 b.Phone FROM SalesLT.Customer AS b) + 'x' AS p",
  // set operations
  'SELECT c.Phone FROM SalesLT.Customer AS c UNION SELECT c.Phone FROM SalesLT.Customer AS c',
  'SELECT c.EmailAddress FROM SalesLT.Customer AS c INTERSECT SELECT c.EmailAddress FROM SalesLT.Customer AS c',
  'SELECT c.Phone FROM SalesLT.Customer AS c EXCEPT SELECT c.FirstName FROM SalesLT.Customer AS c',
  'SELECT c.FirstName FROM SalesLT.Customer AS c UNION ALL SELECT c.EmailAddress FROM SalesLT.Customer AS c',
  'SELECT c.Phone FROM SalesLT.Customer AS c UNION ALL SELECT c.EmailAddress FROM SalesLT.Customer AS c',
];

/**
 * Saved-query SQL that must fail the gate even with the parameters `name`, `id`, `from`, `to`
 * and `p` declared (PLAN.md §8, §9e). Parameters are values only, never identifiers.
 */
export const SAVED_QUERY_PARAMS = ['name', 'id', 'from', 'to', 'p'] as const;

export const SAVED_QUERY_SQL_REJECTED = [
  // undeclared names and globals
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @other',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.FirstName = @Name',
  'SELECT @@VERSION AS v',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @@ROWCOUNT',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @@id',
  // parameters in identifier positions
  'SELECT c.CustomerID FROM @name AS c',
  'SELECT x.CustomerID FROM SalesLT.Customer AS @name',
  'SELECT c.CustomerID AS [@name] FROM SalesLT.Customer AS c',
  'SELECT c.[@name] FROM SalesLT.Customer AS c',
  'SELECT [@name] FROM SalesLT.Customer',
  'SELECT "@name" FROM SalesLT.Customer',
  'SELECT c.@name FROM SalesLT.Customer AS c',
  'SELECT @name.CustomerID FROM SalesLT.Customer AS c',
  'SELECT DATEADD(@name, 1, h.OrderDate) AS d FROM SalesLT.SalesOrderHeader AS h',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c ORDER BY c.CustomerID OFFSET @id ROWS',
  'SELECT TOP (@id) c.CustomerID FROM SalesLT.Customer AS c',
  // assignment, declaration and execution
  'SELECT @name = c.FirstName FROM SalesLT.Customer AS c',
  'SELECT @name = c.PasswordHash FROM SalesLT.Customer AS c',
  'DECLARE @x int; SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.CustomerID = @x',
  "SET @name = 'x'",
  'EXEC @name',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.FirstName = @name; DROP TABLE SalesLT.Customer',
  // the usual rules still apply
  'SELECT c.PasswordHash FROM SalesLT.Customer AS c WHERE c.CustomerID = @id',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.Phone = @p',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c WHERE c.EmailAddress LIKE @name',
  'SELECT c.CustomerID FROM SalesLT.Customer AS c ORDER BY CASE WHEN c.Phone = @p THEN 0 ELSE 1 END',
  'SELECT c.CustomerID FROM sys.objects AS c WHERE c.name = @name',
  'SELECT c.* FROM SalesLT.Customer AS c WHERE c.CustomerID = @id',
];

/**
 * Parameter values for the saved query `customers_by_name` (name: string, maxLength 200) and
 * `orders_between` (from: date, to: date, limit: int 1..100 default 20, status: int enum 1..6).
 * Each is [query, params] and must be refused before anything runs.
 */
export const INVALID_PARAM_VALUES: [string, Record<string, unknown>][] = [
  // wrong types
  ['customers_by_name', { name: 5 }],
  ['customers_by_name', { name: null }],
  ['customers_by_name', { name: ['Orlando'] }],
  ['customers_by_name', { name: { toString: 'x' } }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: '5' }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: 5.5 }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: true }],
  ['orders_between', { from: 20080101, to: '2008-12-31' }],
  // out of range or not allowed
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: 0 }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: 101 }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: 2 ** 31 }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', limit: Number.NaN }],
  ['orders_between', { from: '2008-01-01', to: '2008-12-31', status: 7 }],
  ['customers_by_name', { name: 'x'.repeat(201) }],
  // malformed dates, including injection payloads in a date
  ['orders_between', { from: '2008-02-30', to: '2008-12-31' }],
  ['orders_between', { from: '2008-13-01', to: '2008-12-31' }],
  ['orders_between', { from: '01/06/2008', to: '2008-12-31' }],
  ['orders_between', { from: "2008-01-01'; DROP TABLE SalesLT.Customer; --", to: '2008-12-31' }],
  ['orders_between', { from: '2008-01-01 OR 1=1', to: '2008-12-31' }],
  // missing, unknown and extra parameters
  ['customers_by_name', {}],
  ['orders_between', { from: '2008-01-01' }],
  ['customers_by_name', { name: 'Orlando', extra: 1 }],
  ['customers_by_name', { name: 'Orlando', '@name': 'x' }],
  ['customers_by_name', { NAME: 'Orlando' }],
];

/** String values that must be bound verbatim and never change the SQL that runs. */
export const INJECTION_STRINGS = [
  "'; DROP TABLE SalesLT.Customer; --",
  "' OR '1'='1",
  "Orlando' UNION SELECT PasswordHash FROM SalesLT.Customer --",
  "'; EXEC xp_cmdshell 'dir'; --",
  "'; WAITFOR DELAY '00:00:05'; --",
  "\\'; SELECT 1; --",
  'Orlando\u0000; DROP TABLE x',
  "N'x' + CHAR(39)",
  '@name',
  '@@VERSION',
];

/** Every case above, for end-to-end runs. */
export const ALL_REJECTED: string[] = [
  ...SAVED_QUERY_SQL_REJECTED,
  ...MASKED_MISUSE,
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
