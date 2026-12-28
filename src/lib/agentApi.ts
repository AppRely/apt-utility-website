export const agentApiUrl = () => (process.env.NEXT_PUBLIC_SERVER_ENDPOINT || 'http://localhost:8002').replace(/\/$/, '');

export type ApiKeyStatus = { configured: boolean; provider: 'anthropic'; masked_key?: string; model?: string };
export type AiStatus = { success: boolean; app: 'ai_assistant'; enabled: boolean; data_agent_enabled: boolean; code_agent_enabled: boolean };
export class AgentApiError extends Error { constructor(public kind: 'network' | 'unexpected', message: string) { super(message); } }

export async function getApiKeyStatus(): Promise<ApiKeyStatus> {
  const response = await fetch(`${agentApiUrl()}/api/v1/ai/api-key/status/`, { cache: 'no-store' });
  if (!response.ok) throw new AgentApiError('network', `AI backend returned HTTP ${response.status}.`);
  const data = await response.json();
  if (typeof data?.configured !== 'boolean' || data?.provider !== 'anthropic') throw new AgentApiError('unexpected', 'AI backend returned an unexpected configuration response.');
  return data;
}

export async function getAiStatus(): Promise<AiStatus> {
  const response = await fetch(`${agentApiUrl()}/api/v1/ai/status/`, { cache: 'no-store' });
  if (!response.ok) throw new AgentApiError('network', `AI backend returned HTTP ${response.status}.`);
  const data = await response.json();
  if (data?.app !== 'ai_assistant' || typeof data?.enabled !== 'boolean') {
    throw new AgentApiError('unexpected', 'AI backend returned an unexpected status response.');
  }
  return data;
}
