export function toolTextResult<T extends Record<string, unknown>>(
  structuredContent: T,
): { content: [{ type: 'text'; text: string }]; structuredContent: T } {
  return {
    content: [{ type: 'text', text: JSON.stringify(structuredContent) }],
    structuredContent,
  };
}
