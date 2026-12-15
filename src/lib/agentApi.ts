export const agentApiUrl = () => (process.env.NEXT_PUBLIC_AGENT_API_URL || 'http://127.0.0.1:9000').replace(/\/$/, '');

export type ApiKeyStatus = { configured: boolean; provider: 'anthropic'; masked_key?: string; model?: string };
export class AgentApiError extends Error { constructor(public kind: 'network' | 'unexpected', message: string) { super(message); } }

export async function getApiKeyStatus(): Promise<ApiKeyStatus> {
  const response = await fetch(`${agentApiUrl()}/agent/api-key/status`, { cache: 'no-store' });
  if (!response.ok) throw new AgentApiError('network', `AI backend returned HTTP ${response.status}.`);
  const data = await response.json();
  if (typeof data?.configured !== 'boolean' || data?.provider !== 'anthropic') throw new AgentApiError('unexpected', 'AI backend returned an unexpected configuration response.');
  return data;
}
