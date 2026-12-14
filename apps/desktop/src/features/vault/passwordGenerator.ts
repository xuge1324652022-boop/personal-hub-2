/**
 * 密码生成与强度评估模块 (Password Generator & Strength Meter)
 * 采用 CSPRNG (Web Crypto API) 确保高熵与真随机性
 */

export interface PasswordGeneratorOptions {
  length: number;
  includeUppercase: boolean;
  includeLowercase: boolean;
  includeNumbers: boolean;
  includeSymbols: boolean;
  excludeSimilar: boolean;
}

export const DEFAULT_GENERATOR_OPTIONS: PasswordGeneratorOptions = {
  length: 16,
  includeUppercase: true,
  includeLowercase: true,
  includeNumbers: true,
  includeSymbols: true,
  excludeSimilar: false,
};

export type PasswordStrength = 'very-weak' | 'weak' | 'fair' | 'strong' | 'very-strong';

export interface StrengthResult {
  score: number; // 0 - 100
  label: string;
  level: PasswordStrength;
  color: string;
}

export function generatePassword(options: Partial<PasswordGeneratorOptions> = {}): string {
  const opts: PasswordGeneratorOptions = { ...DEFAULT_GENERATOR_OPTIONS, ...options };
  const length = Math.max(8, Math.min(64, opts.length || 16));

  let upper = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
  let lower = 'abcdefghijkmnopqrstuvwxyz';
  let numbers = '23456789';
  const symbols = '!@#$%^&*()_+-=[]{}|;:,.<>?';

  if (!opts.excludeSimilar) {
    upper += 'IO';
    lower += 'l';
    numbers += '01';
  }

  let pool = '';
  const requiredChars: string[] = [];

  const getRandomChar = (chars: string) => {
    const arr = new Uint32Array(1);
    crypto.getRandomValues(arr);
    return chars[arr[0] % chars.length];
  };

  if (opts.includeUppercase && upper.length > 0) {
    pool += upper;
    requiredChars.push(getRandomChar(upper));
  }
  if (opts.includeLowercase && lower.length > 0) {
    pool += lower;
    requiredChars.push(getRandomChar(lower));
  }
  if (opts.includeNumbers && numbers.length > 0) {
    pool += numbers;
    requiredChars.push(getRandomChar(numbers));
  }
  if (opts.includeSymbols && symbols.length > 0) {
    pool += symbols;
    requiredChars.push(getRandomChar(symbols));
  }

  if (!pool) {
    pool = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
  }

  const result: string[] = [...requiredChars];
  const needed = length - result.length;

  if (needed > 0) {
    const randomBuffer = new Uint32Array(needed);
    crypto.getRandomValues(randomBuffer);
    for (let i = 0; i < needed; i++) {
      const idx = randomBuffer[i] % pool.length;
      result.push(pool[idx]);
    }
  }

  // Fisher-Yates 随机洗牌
  for (let i = result.length - 1; i > 0; i--) {
    const randArr = new Uint32Array(1);
    crypto.getRandomValues(randArr);
    const j = randArr[0] % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }

  return result.slice(0, length).join('');
}

export function evaluatePasswordStrength(password: string): StrengthResult {
  if (!password) {
    return { score: 0, label: '无密码', level: 'very-weak', color: 'text-neutral-400 bg-neutral-200 dark:bg-neutral-800' };
  }

  let score = 0;
  if (password.length >= 8) score += 15;
  if (password.length >= 12) score += 20;
  if (password.length >= 16) score += 15;

  if (/[a-z]/.test(password)) score += 10;
  if (/[A-Z]/.test(password)) score += 15;
  if (/[0-9]/.test(password)) score += 10;
  if (/[^a-zA-Z0-9]/.test(password)) score += 15;

  const uniqueChars = new Set(password).size;
  if (uniqueChars >= 8) score += 10;

  score = Math.min(100, Math.max(5, score));

  if (score < 30) {
    return { score, label: '极弱', level: 'very-weak', color: 'text-rose-500 bg-rose-500' };
  }
  if (score < 50) {
    return { score, label: '较弱', level: 'weak', color: 'text-amber-500 bg-amber-500' };
  }
  if (score < 75) {
    return { score, label: '良好', level: 'fair', color: 'text-yellow-500 bg-yellow-500' };
  }
  if (score < 90) {
    return { score, label: '强', level: 'strong', color: 'text-emerald-500 bg-emerald-500' };
  }
  return { score, label: '极强', level: 'very-strong', color: 'text-primary-500 bg-primary-500' };
}
