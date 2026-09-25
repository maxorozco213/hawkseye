export interface PublisherUIConfig {
  photoRoot: string
  stateDirectory: string
  cacheDirectory: string
  projectDirectory: string
  publisherScript: string
  includedDirectories: string[]
  excludedDirectories: string[]
  backendURL?: string
  port: number
}

export interface PhotoEntry {
  id: string
  sourcePath: string
  name: string
  directory: string
  absolutePath: string
  size: number
  modifiedAtMs: number
}

export interface DirectoryNode {
  id: string
  name: string
  path: string
  directPhotos: number
  totalPhotos: number
  children: DirectoryNode[]
}

export interface PhotoIndex {
  root: string
  photos: PhotoEntry[]
  byID: Map<string, PhotoEntry>
  byPath: Map<string, PhotoEntry>
  tree: DirectoryNode[]
  errors: Array<{ path: string; error: string }>
}

export type PublisherAction =
  | 'check'
  | 'sync-manifest'
  | 'sync-featured'
  | 'publish-new'
  | 'full-sync'
  | 'refresh-metadata'
  | 'publish-featured'

export interface OperationEvent {
  sequence: number
  stream: 'system' | 'stdout' | 'stderr'
  line: string
  timestamp: string
}

export interface OperationSnapshot {
  id: string
  action: PublisherAction
  state: 'running' | 'succeeded' | 'failed' | 'interrupted'
  startedAt: string
  finishedAt?: string
  exitCode?: number
  events: OperationEvent[]
}
