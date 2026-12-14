/**
 * Smoke test for the sample databases from docker-compose.yml.
 * Needs `npm run samples:fetch && npm run db:up` and the passwords from .env.example.
 */
import mssql from 'mssql';
import mysql from 'mysql2/promise';
import { describe, expect, it } from 'vitest';

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) {
    throw new Error(
      `${name} is not set. Set it as in .env.example and start the databases with npm run db:up.`,
    );
  }
  return value;
}

describe('SQL Server sample (AdventureWorksLT)', () => {
  it('has the 847 rows of SalesLT.Customer', async () => {
    const pool = await mssql.connect({
      server: '127.0.0.1',
      port: 1433,
      user: 'sa',
      password: requireEnv('LC_MSSQL_SA_PASSWORD'),
      database: 'AdventureWorksLT',
      options: { encrypt: true, trustServerCertificate: true },
    });
    try {
      const result = await pool.query<{ n: number }>('SELECT COUNT(*) AS n FROM SalesLT.Customer');
      expect(result.recordset[0]?.n).toBe(847);
    } finally {
      await pool.close();
    }
  });
});

describe.each([
  { engine: 'MySQL', port: 3306 },
  { engine: 'MariaDB', port: 3307 },
])('$engine sample (Sakila)', ({ port }) => {
  it('has the 200 rows of sakila.actor', async () => {
    const connection = await mysql.createConnection({
      host: '127.0.0.1',
      port,
      user: 'root',
      password: requireEnv('LC_MYSQL_ROOT_PASSWORD'),
      database: 'sakila',
    });
    try {
      const [rows] = await connection.query<mysql.RowDataPacket[]>(
        'SELECT COUNT(*) AS n FROM actor',
      );
      expect(Number(rows[0]?.n)).toBe(200);
    } finally {
      await connection.end();
    }
  });
});
