export interface SyncRemoteClientOptions {
  readonly fetch?: boolean | undefined;
  readonly write?: boolean | undefined;
  readonly release?: string | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
  readonly cacheDir?: string | undefined;
}

export function syncRemoteClient(root: string, options?: SyncRemoteClientOptions): Promise<string>;
