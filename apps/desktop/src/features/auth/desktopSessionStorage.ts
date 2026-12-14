import { readCredentialStrict, saveSecureApiKey } from '../assistant/secureKeyStorage';

const utf8 = new TextEncoder();
const encode = (bytes: Uint8Array) => btoa(Array.from(bytes, v => String.fromCharCode(v)).join(''));
const decode = (value: string) => Uint8Array.from(atob(value), c => c.charCodeAt(0));
const prefix = 'ph-session-v1:';

// Store only authenticated ciphertext in WebView storage. Each cloud has its own
// random key in Windows Credential Manager. Never replace an unreadable key.
export function desktopSessionStorage(origin: string, storage: Storage = localStorage,
  vault = {read:readCredentialStrict, write:saveSecureApiKey}) {
  let pending: CryptoKey | undefined;
  const marker = 'ph:session-key:' + origin;
  const sessionName = 'sb-' + new URL(origin).hostname.split('.')[0] + '-auth-token';
  async function load(name: string, create: boolean) {
    const saved = storage.getItem(marker);
    if (saved) {
      const raw = await vault.read('auth-session:' + saved);
      if (raw !== null) return crypto.subtle.importKey('raw', decode(raw), 'AES-GCM', false, ['encrypt','decrypt']);
      if (storage.getItem(marker) !== saved) throw new Error('登录凭据已变更，请重试');
      for (const slot of new Set([name, sessionName, sessionName+'-user', sessionName+'-code-verifier'])) {
        if (storage.getItem(slot)?.startsWith(prefix)) storage.removeItem(slot);
      }
      storage.removeItem(marker);
      if (!create) return null;
    }
    if (!create) throw new Error('当前服务器缺少登录凭据');
    const id = crypto.randomUUID();
    const bytes = crypto.getRandomValues(new Uint8Array(32));
    const result = await vault.write('auth-session:' + id, encode(bytes));
    if (!result.persistedAcrossRestarts) throw new Error('无法保存本机登录凭据');
    storage.setItem(marker, id);
    return crypto.subtle.importKey('raw', bytes, 'AES-GCM', false, ['encrypt','decrypt']);
  }
  async function key(name: string, create:boolean) {
    if (pending) return pending;
    const value = await load(name,create);
    if (value) pending = value;
    return value;
  }
  const aad = (name: string) => utf8.encode(JSON.stringify([origin, name]));
  let queue: Promise<unknown> = Promise.resolve();
  function serial<T>(fn: () => Promise<T>) {
    const next = queue.then(fn, fn);
    queue = next.then(() => undefined, () => undefined);
    return next;
  }
  async function write(name: string, value: string) {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const current = await key(name,true);
    if (!current) throw new Error('无法创建登录凭据');
    const sealed = await crypto.subtle.encrypt({name:'AES-GCM',iv,additionalData:aad(name)},current,utf8.encode(value));
    storage.setItem(name, prefix + encode(iv) + ':' + encode(new Uint8Array(sealed)));
  }
  return {
    setItem: (name: string, value: string) => serial(() => write(name, value)),
    getItem: (name: string) => serial(async () => {
      const value = storage.getItem(name);
      if (value === null) return null;
      if (!value.startsWith(prefix)) {
        await write(name, value);
        return value;
      }
      const current = await key(name,false);
      if (!current) return null;
      const [nonce, data] = value.slice(prefix.length).split(':');
      const bytes = await crypto.subtle.decrypt({name:'AES-GCM',iv:decode(nonce),additionalData:aad(name)},current,decode(data));
      return new TextDecoder().decode(bytes);
    }),
    removeItem: (name: string) => serial(async () => { pending = undefined; storage.removeItem(name); }),
  };
}
