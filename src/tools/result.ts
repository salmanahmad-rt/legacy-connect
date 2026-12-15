export function toolTextResult<T extends Record<string, unknown>>(
  summary: string,
  structuredContent: T,
): { content: [{ type: 'text'; text: string }]; structuredContent: T } {
  return {
    content: [{ type: 'text', text: summary }],
    structuredContent,
  };
}
