import { describe, expect, it, vi } from 'vitest'

import { HEADERS, serve } from '../../../docs/.vitepress/catalog/serve.ts'
import { FILE } from '../../../docs/.vitepress/lib/orbit/catalog.ts'

const file = new Uint8Array([1, 2, 3])

const MISROUTED = [
  ['POST', `/${FILE}`],
  ['GET', '/'],
  ['POST', '/catalog/resume']
] as const

const serving = (stored: Uint8Array | null, cached?: Response) => {
  const match = vi.fn(async (_key: Request) => cached)
  const put = vi.fn(async (_key: Request) => {})
  const later = vi.fn()
  const get = vi.fn(async () => stored?.buffer ?? null)
  const answer = (path: string, init?: RequestInit) =>
    serve(
      { match: match, put },
      { CATALOG: { get } as unknown as Pick<KVNamespace, 'get'> },
      new Request(`https://upstairs.fyi${path}`, init),
      later
    )
  return { answer, get, later, match, put }
}

describe('serving the catalog', () => {
  it('answers from the edge cache without reading KV', async () => {
    const { answer, get } = serving(file, new Response('cached'))
    expect(await (await answer(`/${FILE}`)).text()).toBe('cached')
    expect(get).not.toHaveBeenCalled()
  })

  it('reads KV on a miss and caches what it answers', async () => {
    const { answer, put, later } = serving(file)
    const response = await answer(`/${FILE}`)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(file)
    const headers = Object.fromEntries(Object.keys(HEADERS).map(name => [name, response.headers.get(name)]))
    expect(headers).toEqual(HEADERS)
    expect(response.headers.get('cache-control')).toMatch(/stale-while-revalidate=\d+/)
    expect(put).toHaveBeenCalledOnce()
    expect(later).toHaveBeenCalledOnce()
  })

  it('looks up and stores every query for the file under the same key', async () => {
    const { answer, match, put } = serving(file)
    for (const query of ['', '?retry=1', '?v=2&unused=']) await answer('/' + FILE + query)
    for (const cache of [match, put])
      expect(cache.mock.calls.map(([key]) => key.url)).toEqual(Array(3).fill('https://upstairs.fyi/' + FILE))
  })

  it('answers 503 before the first catalog is stored', async () => {
    expect((await serving(null).answer(`/${FILE}`)).status).toBe(503)
  })

  it.each(MISROUTED)('answers %s %s with 404', async (method, path) => {
    expect((await serving(file).answer(path, { method })).status).toBe(404)
  })
})
