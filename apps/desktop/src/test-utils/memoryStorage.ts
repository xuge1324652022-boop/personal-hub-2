/** 模拟本地 Storage，便于测试保存、重启和配额错误。 */

export class MemoryStorage implements Storage {
  private readonly values = new Map<string, string>();
  shouldFailSet = false;

  get length(): number {
    return this.values.size;
  }

  key(index: number): string | null {
    return Array.from(this.values.keys())[index] ?? null;
  }

  getItem(key: string): string | null {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string): void {
    if (this.shouldFailSet) {
      const error = new Error('QuotaExceededError: 模拟本地存储写盘配额不足');
      error.name = 'QuotaExceededError';
      throw error;
    }
    this.values.set(key, String(value));
  }

  removeItem(key: string): void {
    this.values.delete(key);
  }

  clear(): void {
    this.values.clear();
  }
}
