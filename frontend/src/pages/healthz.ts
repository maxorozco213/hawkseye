import type { APIRoute } from 'astro'

export const GET: APIRoute = async () => {
   const services: Record<string, string> = { frontend: 'healthy', backend: 'down' }
   const controller = new AbortController()
   // The backend has a two-second dependency deadline. Stay below Compose's
   // three-second probe timeout while allowing its failure response to arrive.
   const timeout = setTimeout(() => controller.abort(), 2500)
   try {
      const target = new URL('/healthz', process.env.API_PROXY_TARGET ?? 'http://localhost:4000')
      const response = await fetch(target.toString(), {
         redirect: 'manual', cache: 'no-store', signal: controller.signal,
      })
      if (response.headers.get('content-type')?.includes('application/json')) {
         const report = await response.json()
         if (!['healthy', 'degraded', 'down'].includes(report?.status)) {
            throw new Error('Invalid health report')
         }
         for (const name of ['database', 'object_storage']) {
            if (!['healthy', 'degraded', 'down'].includes(report.services?.[name])) {
               throw new Error('Missing dependency health')
            }
            services[name] = report.services[name]
         }
         services.backend = response.status === 200 && report.status === 'healthy' ? 'healthy' : 'down'
      } else {
         // Older backend images return an empty 200 during rolling deploys.
         services.backend = response.status === 200 && (await response.text()).trim() === '' ? 'healthy' : 'down'
      }
   } catch {
      services.backend = 'down'
   } finally {
      clearTimeout(timeout)
   }
   const healthy = Object.values(services).every((status) => status === 'healthy')
   return Response.json({ status: healthy ? 'healthy' : 'degraded', services }, {
      status: healthy ? 200 : 503,
      headers: { 'Cache-Control': 'no-store' },
   })
}
