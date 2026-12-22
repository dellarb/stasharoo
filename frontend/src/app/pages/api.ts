// The one signed-in client for /api/v1. Every app page goes through here.
import { pb, invalidateSessionOn401 } from '../../core/lib/pb'
type Obj = Record<string, unknown>
export const message = (e: unknown) => (e instanceof Error ? e.message : String(e))
export async function request(path: string, method = 'GET', body?: unknown) {
  const token = pb.authStore.token,
    headers: Record<string, string> = { Authorization: token }
  if (body !== undefined && !(body instanceof FormData)) headers['Content-Type'] = 'application/json'
  const response = await fetch(path, {
    method,
    headers,
    body: body instanceof FormData ? body : body === undefined ? undefined : JSON.stringify(body),
  })
  if (response.status === 401) invalidateSessionOn401(response.status, token)
  if (!response.ok) {
    let data: Obj = {}
    try {
      data = await response.json()
    } catch {
      /* not JSON */
    }
    throw Error(String(data.error || data.message || response.status))
  }
  return response
}
export async function json<T = Obj>(path: string, method = 'GET', body?: unknown): Promise<T> {
  return (await request('/api/v1' + path, method, body)).json()
}
export function saveBlob(blob: Blob, name: string) {
  const url = URL.createObjectURL(blob),
    a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 1000)
}
export async function download(path: string, name: string) {
  saveBlob(await (await request('/api/v1' + path)).blob(), name)
}
