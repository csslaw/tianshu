export interface SyncHerdrCoreOptions {
  readonly fetch?: boolean | undefined;
  readonly write?: boolean | undefined;
  readonly fetchImpl?: typeof globalThis.fetch | undefined;
}

export function syncHerdrCore(root: string, options?: SyncHerdrCoreOptions): Promise<string>;
