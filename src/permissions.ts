const READ_ONLY = new Set(['CONNECT', 'CONNECT SQL', 'SELECT', 'SHOWPLAN', 'REFERENCES']);

function isReadOnly(permission: string): boolean {
  const upper = permission.toUpperCase();
  if (READ_ONLY.has(upper)) return true;
  return upper.startsWith('VIEW ');
}

export class WritePermissionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WritePermissionError';
  }
}

/**
 * Allowlist check: any permission that is not a known read-only grant is treated
 * as a write risk. Unknown permissions fail closed.
 */
export function assertReadOnly(permissions: string[], options: { allowWrite: boolean }): void {
  if (options.allowWrite) return;

  const unique = new Map<string, string>();
  for (const permission of permissions) {
    const key = permission.toUpperCase();
    if (!unique.has(key)) unique.set(key, permission);
  }

  const offenders = [...unique.values()].filter((p) => !isReadOnly(p));
  if (offenders.length === 0) return;

  throw new WritePermissionError(
    `Database login has write or unrecognized permissions: ${offenders.join(', ')}. ` +
      `The server refuses to start. Use a SELECT-only login, or pass --i-understand-write-risk.`,
  );
}
