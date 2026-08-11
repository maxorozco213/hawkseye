import type { APIRoute } from 'astro'

const backendOrigin = () => process.env.API_PROXY_TARGET ?? 'http://localhost:4000'

export function proxyBackend(prefix: string): APIRoute {
   return async ({ request, params }) => {
      const path = params.path ? `/${params.path}` : ''
      const target = new URL(`${prefix}${path}`, `${backendOrigin()}/`)
      target.search = new URL(request.url).search

      const headers = new Headers(request.headers)
      headers.delete('host')
      headers.delete('content-length')

      const init: RequestInit = {
         method: request.method,
         headers,
         redirect: 'manual',
      }
      if (request.method !== 'GET' && request.method !== 'HEAD') {
         init.body = await request.arrayBuffer()
      }

      const response = await fetch(target, init)
      const responseHeaders = new Headers(response.headers)
      const getSetCookie = (
         response.headers as Headers & { getSetCookie?: () => string[] }
      ).getSetCookie
      if (getSetCookie) {
         responseHeaders.delete('set-cookie')
         for (const cookie of getSetCookie.call(response.headers)) {
            responseHeaders.append('set-cookie', cookie)
         }
      }

      return new Response(response.body, {
         status: response.status,
         statusText: response.statusText,
         headers: responseHeaders,
      })
   }
}
