import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const cliPath = fileURLToPath(new URL('../../src/cli.ts', import.meta.url));

describe('stdio CLI', () => {
  it('exits with usage when --config is missing', async () => {
    const child = spawn(process.execPath, ['--import', 'tsx', cliPath], {
      stdio: ['ignore', 'ignore', 'pipe'],
    });
    let stderr = '';
    child.stderr.setEncoding('utf8');
    child.stderr.on('data', (chunk: string) => {
      stderr += chunk;
    });
    const code = await new Promise<number | null>((resolve) => {
      child.on('close', (exitCode) => {
        resolve(exitCode);
      });
    });
    expect(code).toBe(1);
    expect(stderr).toMatch(/Usage:.*--config/s);
  }, 30_000);
});
