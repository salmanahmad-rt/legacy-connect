/**
 * Downloads the public sample databases into .samples/, verifies each file
 * against the SHA-256 pinned in samples.json, and lays them out for
 * docker-compose.yml:
 *
 *   .samples/mssql/AdventureWorksLT2022.bak
 *   .samples/mysql/1-sakila-schema.sql, 2-sakila-data.sql
 *   .samples/mariadb/1-sakila-schema.sql, 2-sakila-data.sql
 *
 * Files that already exist with the right hash are not downloaded again.
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import samples from './samples.json' with { type: 'json' };

interface Sample {
  url: string;
  file: string;
  sha256: string;
}

const root = fileURLToPath(new URL('../.samples/', import.meta.url));
const downloads = join(root, 'downloads');

function sha256(path: string): string {
  return createHash('sha256').update(readFileSync(path)).digest('hex');
}

async function fetchVerified(sample: Sample): Promise<string> {
  const path = join(downloads, sample.file);
  if (existsSync(path) && sha256(path) === sample.sha256) {
    console.error(`ok      ${sample.file} (cached)`);
    return path;
  }
  console.error(`fetch   ${sample.url}`);
  // Some download hosts refuse requests without a User-Agent.
  const response = await fetch(sample.url, {
    headers: { 'User-Agent': 'legacy-connect-samples-fetch' },
  });
  if (!response.ok) {
    throw new Error(`Download of ${sample.url} failed: HTTP ${String(response.status)}`);
  }
  const body = Buffer.from(await response.arrayBuffer());
  const actual = createHash('sha256').update(body).digest('hex');
  if (actual !== sample.sha256) {
    throw new Error(
      `Checksum mismatch for ${sample.file}: expected ${sample.sha256}, got ${actual}. ` +
        'The upstream file changed; check it and update scripts/samples.json.',
    );
  }
  writeFileSync(path, body);
  console.error(`ok      ${sample.file}`);
  return path;
}

// MariaDB runs MySQL versioned comments whose version is below its own, and
// it does not support the SRID column attribute that MySQL 8 needs.
function forMariaDb(sql: string): string {
  return sql.replaceAll('/*!80003 SRID 0 */', '');
}

async function main(): Promise<void> {
  mkdirSync(downloads, { recursive: true });

  const bak = await fetchVerified(samples.adventureworksLT);
  mkdirSync(join(root, 'mssql'), { recursive: true });
  copyFileSync(bak, join(root, 'mssql', samples.adventureworksLT.file));

  await fetchVerified(samples.sakila);
  const extracted = join(downloads, 'sakila-db');
  rmSync(extracted, { recursive: true, force: true });
  // Relative paths and cwd keep this working with both GNU tar and Windows bsdtar.
  execFileSync('tar', ['-xzf', samples.sakila.file], { cwd: downloads, stdio: 'inherit' });

  const files = [
    ['sakila-schema.sql', '1-sakila-schema.sql'],
    ['sakila-data.sql', '2-sakila-data.sql'],
  ] as const;
  for (const engine of ['mysql', 'mariadb'] as const) {
    const dir = join(root, engine);
    mkdirSync(dir, { recursive: true });
    for (const [from, to] of files) {
      const sql = readFileSync(join(extracted, from), 'utf8');
      writeFileSync(join(dir, to), engine === 'mariadb' ? forMariaDb(sql) : sql);
    }
  }
  console.error(`Sample databases are ready in ${root}`);
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});
