import type { APIContext } from 'astro'

function backendURL(path: string) {
   return new URL(path, process.env.API_PROXY_TARGET ?? 'http://localhost:4000').toString()
}

export function fetchPortfolio(context: Pick<APIContext, 'request'>, path: string) {
   const headers = new Headers()
   const cookie = context.request.headers.get('cookie')
   const password = context.request.headers.get('x-portfolio-password')
   if (cookie) headers.set('cookie', cookie)
   if (password) headers.set('x-portfolio-password', password)
   return fetch(backendURL(path), { headers })
}
