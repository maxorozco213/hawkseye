import { spawn, type ChildProcess } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { createInterface } from 'node:readline'
import { actionFlags } from './actions.js'
import type { OperationEvent, OperationSnapshot, PublisherAction } from './types.js'

type Listener = (event: OperationEvent | undefined) => void

export class OperationRunner {
  private current?: OperationSnapshot
  private child?: ChildProcess
  private listeners = new Set<Listener>()
  private sequence = 0
  constructor(private readonly script: string, private readonly environment: NodeJS.ProcessEnv, private readonly maxEvents = 500) {}

  snapshot() { return this.current ? { ...this.current, events: [...this.current.events] } : undefined }
  subscribe(listener: Listener) { this.listeners.add(listener); return () => this.listeners.delete(listener) }

  start(action: PublisherAction): OperationSnapshot {
    if (this.current?.state === 'running') throw new Error(`operation already running: ${this.current.action}`)
    const operation: OperationSnapshot = { id: randomUUID(), action, state: 'running', startedAt: new Date().toISOString(), events: [] }
    this.current = operation
    this.sequence = 0
    const child = spawn(this.script, [actionFlags[action]], { env: this.environment, stdio: ['ignore', 'pipe', 'pipe'], shell: false })
    this.child = child
    this.lines(child.stdout, 'stdout')
    this.lines(child.stderr, 'stderr')
    child.once('error', (error) => this.add('system', String(error)))
    child.once('close', (code, signal) => {
      operation.exitCode = code ?? 1
      operation.finishedAt = new Date().toISOString()
      operation.state = signal ? 'interrupted' : code === 0 ? 'succeeded' : 'failed'
      this.add('system', signal ? `Interrupted by ${signal}` : `Exited with status ${code ?? 1}`)
      this.child = undefined
      for (const listener of this.listeners) listener(undefined)
    })
    this.add('system', `Starting ${action}`)
    return this.snapshot()!
  }

  interrupt() { if (this.child) this.child.kill('SIGTERM') }

  private lines(stream: NodeJS.ReadableStream | null, name: 'stdout' | 'stderr') {
    if (!stream) return
    createInterface({ input: stream }).on('line', (line) => this.add(name, line))
  }
  private add(stream: OperationEvent['stream'], value: string) {
    if (!this.current) return
    const secrets = [this.environment.SITE_PASSWORD].filter((item): item is string => Boolean(item))
    const line = secrets.reduce((text, secret) => text.split(secret).join('[REDACTED]'), value)
    const event = { sequence: ++this.sequence, stream, line, timestamp: new Date().toISOString() }
    this.current.events.push(event)
    if (this.current.events.length > this.maxEvents) this.current.events.splice(0, this.current.events.length - this.maxEvents)
    for (const listener of this.listeners) listener(event)
  }
}
