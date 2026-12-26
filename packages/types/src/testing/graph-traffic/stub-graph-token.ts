/**
 * An unsigned app-only access token whose `roles` claim lists `roles`, as Microsoft Entra ID puts
 * the application permissions granted to the app into a Graph token.
 */
export function stub_graph_token(...roles: string[]): string {
  const part = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'none' })}.${part({ roles })}.`;
}
