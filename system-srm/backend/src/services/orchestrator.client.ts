const baseUrl = process.env.ORCHESTRATOR_URL;
const token = process.env.ORCHESTRATOR_API_TOKEN;

/** Adapter boundary: align endpoint paths and payloads with VM2 orchestrator's actual API. */
export async function orchestratorRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!baseUrl || !token) throw new Error('Orchestrator is not configured');
  const response = await fetch(`${baseUrl.replace(/\/$/, '')}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, ...init.headers },
  });
  if (!response.ok) throw new Error(`Orchestrator request failed (${response.status})`);
  return response.json() as Promise<T>;
}
