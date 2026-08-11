import { proxyBackend } from '../../lib/backendProxy'

export const ALL = proxyBackend('/api', { allowedMethods: ['GET', 'HEAD'] })
