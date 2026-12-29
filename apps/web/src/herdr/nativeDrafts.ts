// Auto-send intents and local File handles must not survive reload or an account change.
export class NativeDrafts extends Map<string, string> {
  private storageKey(key: string) {
    return /\/(direct|delegate|report)$/.test(key) ? "tianshu.native.draft.v1/" + key : null;
  }

  override get(key: string) {
    const value = super.get(key);
    const storageKey = this.storageKey(key);
    if (value !== undefined || !storageKey) return value;
    try {
      const saved = window.localStorage.getItem(storageKey);
      if (saved && saved.length <= 16384) return saved;
    } catch {
      // Private browsing may deny storage.
    }
    return undefined;
  }

  override set(key: string, value: string) {
    const storageKey = this.storageKey(key);
    if (storageKey)
      try {
        if (value) window.localStorage.setItem(storageKey, value);
        else window.localStorage.removeItem(storageKey);
      } catch {
        // The in-memory draft still works when storage is full.
      }
    return super.set(key, value);
  }

  override delete(key: string) {
    const storageKey = this.storageKey(key);
    if (storageKey)
      try {
        window.localStorage.removeItem(storageKey);
      } catch {
        // No access to browser storage.
      }
    return super.delete(key);
  }
}
