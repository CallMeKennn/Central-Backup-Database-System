const baseUrl = process.env.ORCHESTRATOR_URL;
const token = process.env.ORCHESTRATOR_API_TOKEN;

/** Adapter boundary: align endpoint paths and payloads with VM2 orchestrator's actual API. */
export async function orchestratorRequest<T>(path: string, init: RequestInit = {}): Promise<T> {
  if (!baseUrl || !token) throw new Error('Orchestrator is not configured');

  const url = `${baseUrl.replace(/\/$/, '')}${path}`;
  console.log(`Sending request to orchestrator: ${url}`);

  const response = await fetch(url, {
    ...init,
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${token}`,
      ...init.headers,
    },
  });

  const rawText = await response.text();
  console.log(`Orchestrator response (${response.status}):`, rawText);

  if (!response.ok) {
    throw new Error(`Orchestrator request failed (${response.status}): ${rawText}`);
  }

  return rawText ? (JSON.parse(rawText) as T) : (undefined as T);
}
