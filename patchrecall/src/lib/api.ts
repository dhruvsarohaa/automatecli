export async function api<T>(route: string, data?: unknown, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`/api/${route}`, data === undefined ? { cache: "no-store", signal } : {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(data), signal,
  });
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || "The request failed.");
  return result as T;
}
