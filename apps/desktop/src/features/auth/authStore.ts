/** 管理登录、退出、会话恢复和账号隔离，供业务模块订阅身份变化。 */

import { create } from 'zustand';
import {
  clearLocalSupabaseSessionStorage,
  getSupabase,
  getIsolatedRecoveryClient,
  isSupabaseConfigured,
} from './supabaseClient';
import type { User, Session, Subscription, SupabaseClient } from '@supabase/supabase-js';
import {
  markTokenConsumed,
  notePasswordRecoveryRequest,
  ParsedRecoveryParams,
  RecoveryDiagnostics,
} from './deepLinkService';
import {
  registerTravelAccessTokenProvider,
  travelRepository,
} from '../travel/travelRepository';

function syncTravelBackendSession(session: Session | null): void {
  if (!session?.access_token) {
    void travelRepository.revokeSession().catch(() => {
      // 撤销失败不影响继续清理本地状态
    });
    return;
  }
  void travelRepository.bindSession(session.access_token).catch(() => {
    // 后端鉴权失败时将在访问旅行证件页展示阻断告警，此处不吞没真实状态也不抛出未捕获 Promise
  });
}

export async function retryTravelBackendSession(): Promise<void> {
  const { session, status } = useAuthStore.getState();
  if (status === 'loading' || status === 'idle') return;
  if (session && status === 'authenticated') {
    await travelRepository.bindSession(session.access_token);
  } else {
    await travelRepository.revokeSession();
  }
}

export type AuthStatus =
  | 'idle'
  | 'loading'
  | 'authenticated'
  | 'unauthenticated'
  | 'not_configured'
  | 'error';

export interface AuthState {
  user: User | null;
  session: Session | null;
  status: AuthStatus;
  error: string | null;
  isConfigured: boolean;

  // 密码恢复状态机
  isPasswordRecoveryMode: boolean;
  recoveryEmail: string | null;
  recoveryError: string | null;
  recoveryDiagnostics: RecoveryDiagnostics | null;

  initialize: () => Promise<void>;
  signIn: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  signUp: (email: string, password: string) => Promise<{ success: boolean; error?: string }>;
  signOut: () => Promise<void>;
  clearError: () => void;

  // 忘记密码与重置密码闭环接口
  requestPasswordReset: (email: string) => Promise<{ success: boolean; error?: string }>;
  enterPasswordRecovery: (params: ParsedRecoveryParams) => Promise<{ success: boolean; error?: string }>;
  reportRecoveryFailure: (params: ParsedRecoveryParams) => void;
  updatePasswordAndFinalize: (newPassword: string) => Promise<{ success: boolean; error?: string }>;
  exitPasswordRecovery: () => void;
  clearRecoveryError: () => void;
}

// 模块级保存单一订阅句柄，杜绝重复监听
let activeAuthSubscription: Subscription | null = null;

// 独立隔离的密码恢复专属客户端，杜绝触碰或污染主业务客户端 SDK 会话
let activeRecoveryClient: SupabaseClient | null = null;

// 请求世代计数器，杜绝异步回执乱序覆盖
let authRequestSeq = 0;
let signingOut = false;

export function resetAuthRequestSeqForTest(): void {
  authRequestSeq = 0;
}

export const useAuthStore = create<AuthState>((set, get) => ({
  user: null,
  session: null,
  status: isSupabaseConfigured ? 'idle' : 'not_configured',
  error: null,
  isConfigured: isSupabaseConfigured,

  isPasswordRecoveryMode: false,
  recoveryEmail: null,
  recoveryError: null,
  recoveryDiagnostics: null,

  initialize: async () => {
    if (!isSupabaseConfigured) {
      set({ status: 'not_configured', user: null, session: null });
      return;
    }

    const supabase = getSupabase();
    if (!supabase) {
      set({ status: 'not_configured', user: null, session: null });
      return;
    }

    try {
      set({ status: 'loading', error: null });
      const { data, error } = await supabase.auth.getSession();
      if (error) throw error;

      if (data.session) {
        set({
          session: data.session,
          user: data.session.user,
          status: 'authenticated',
          error: null,
        });
        syncTravelBackendSession(data.session);
      } else {
        set({
          session: null,
          user: null,
          status: 'unauthenticated',
          error: null,
        });
        syncTravelBackendSession(null);
      }

      // 仅注册单例认证监听，清理旧监听
      if (activeAuthSubscription) {
        activeAuthSubscription.unsubscribe();
        activeAuthSubscription = null;
      }

      const { data: authListener } = supabase.auth.onAuthStateChange((event, session) => {
        if (signingOut && event !== 'SIGNED_OUT') return;
        // 若当前处于密码恢复模式，主客户端忽略来自外部的常规登录事件，避免串账号
        if (get().isPasswordRecoveryMode && event === 'SIGNED_IN') {
          return;
        }

        if (event === 'PASSWORD_RECOVERY') {
          set({
            isPasswordRecoveryMode: true,
            recoveryEmail: session?.user?.email || null,
            recoveryError: null,
          });
          return;
        }

        if (event === 'SIGNED_OUT') {
          set({
            session: null,
            user: null,
            status: 'unauthenticated',
            isPasswordRecoveryMode: false,
            recoveryEmail: null,
            recoveryError: null,
            error: null,
          });
          syncTravelBackendSession(null);
          return;
        }

        if (session) {
          set({
            session,
            user: session.user,
            status: 'authenticated',
            error: null,
          });
          syncTravelBackendSession(session);
        } else {
          set({
            session: null,
            user: null,
            status: 'unauthenticated',
            error: null,
          });
          syncTravelBackendSession(null);
        }
      });

      activeAuthSubscription = authListener.subscription;
    } catch (err: any) {
      set({
        status: 'error',
        error: err.message || '获取认证会话失败',
        user: null,
        session: null,
      });
    }
  },

  signIn: async (email: string, password: string) => {
    const supabase = getSupabase();
    if (!supabase) {
      return { success: false, error: 'Supabase 云端服务尚未配置' };
    }

    const currentSeq = ++authRequestSeq;
    try {
      set({ status: 'loading', error: null });
      const { data, error } = await supabase.auth.signInWithPassword({
        email: email.trim(),
        password,
      });
      if (error) throw error;

      if (currentSeq === authRequestSeq) {
        set({
          user: data.user,
          session: data.session,
          status: 'authenticated',
          error: null,
          isPasswordRecoveryMode: false,
          recoveryEmail: null,
          recoveryError: null,
        });
        syncTravelBackendSession(data.session ?? null);
      }
      return { success: true };
    } catch (err: any) {
      const msg = err.message || '登录失败';
      if (currentSeq === authRequestSeq) {
        set({ status: 'error', error: msg });
      }
      return { success: false, error: msg };
    }
  },

  signUp: async (email: string, password: string) => {
    const supabase = getSupabase();
    if (!supabase) {
      return { success: false, error: 'Supabase 云端服务尚未配置' };
    }

    const currentSeq = ++authRequestSeq;
    try {
      set({ status: 'loading', error: null });
      const { data, error } = await supabase.auth.signUp({
        email: email.trim(),
        password,
      });
      if (error) throw error;

      if (currentSeq === authRequestSeq) {
        if (data.session) {
          set({
            user: data.user,
            session: data.session,
            status: 'authenticated',
            error: null,
          });
        } else {
          set({
            user: data.user,
            session: null,
            status: 'unauthenticated',
            error: null,
          });
        }
      }
      return { success: true };
    } catch (err: any) {
      const msg = err.message || '注册失败';
      if (currentSeq === authRequestSeq) {
        set({ status: 'error', error: msg });
      }
      return { success: false, error: msg };
    }
  },

  signOut: async () => {
    const currentSeq = ++authRequestSeq;
    signingOut = true;
    set({ session: null, user: null, status: 'loading' });
    // 退出前先同步撤销旅行证件后端会话与世代，绝不等远端登出网络返回
    await travelRepository.revokeSession().catch(() => {});
    const supabase = getSupabase();
    try {
      if (supabase) {
        let remoteFailed = false;
        try {
          const res = await supabase.auth.signOut({ scope: 'global' });
          if (res?.error) {
            remoteFailed = true;
          }
        } catch {
          remoteFailed = true;
        }

        // @supabase/auth-js 在 scope:'global' 遭遇断网或服务端异常时不会移除本机存储会话，
        // 必须显式执行 scope:'local' 并做本地 storage 兜底清理，杜绝重启后恢复已退出账号。
        if (remoteFailed) {
          try {
            await supabase.auth.signOut({ scope: 'local' });
          } catch {
            // 继续执行下方本地存储兜底清理
          }
        }

        const remaining = await supabase.auth
          .getSession()
          .catch(() => ({ data: { session: null } }));
        if (remoteFailed || remaining?.data?.session) {
          await clearLocalSupabaseSessionStorage(supabase);
        }
      }
    } finally {
      signingOut = false;
    }
    if (currentSeq === authRequestSeq) {
      set({
        user: null,
        session: null,
        status: isSupabaseConfigured ? 'unauthenticated' : 'not_configured',
        error: null,
        isPasswordRecoveryMode: false,
        recoveryEmail: null,
        recoveryError: null,
      });
      syncTravelBackendSession(null);
    }
  },

  clearError: () => set({ error: null }),

  /**
   * 1. 发送重置密码邮件
   * 核心要求：严格中性提示防枚举；真实断网/429/服务端错误明确报错，失败绝不提示已发送
   */
  requestPasswordReset: async (email: string) => {
    const supabase = getSupabase();
    if (!supabase) {
      return { success: false, error: 'Supabase 云端服务尚未配置' };
    }

    const cleanEmail = email.trim().toLowerCase();
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(cleanEmail)) {
      return { success: false, error: '请输入有效的邮箱地址' };
    }

    try {
      // 官方重定向配置：指定回调至桌面应用自定义协议
      const { error } = await supabase.auth.resetPasswordForEmail(cleanEmail, {
        redirectTo: 'personalhub://auth/callback',
      });

      if (error) {
        // 区分不同错误并真实暴露，失败坚决不可提示已发送
        if (error.message?.includes('fetch') || error.message?.includes('NetworkError')) {
          return { success: false, error: '网络连接失败，请检查网络后重试' };
        }
        if (error.status === 429 || error.message?.includes('rate')) {
          return { success: false, error: '请求过于频繁，请稍后再试' };
        }
        return { success: false, error: error.message || '发送重置邮件失败，请稍后重试' };
      }

      notePasswordRecoveryRequest();
      return { success: true };
    } catch (err: any) {
      return { success: false, error: err.message || '网络连接异常，发送重置邮件失败' };
    }
  },

  /**
   * 2. 报告密码恢复失败（供全局 UI 呈现失败原因与脱敏诊断）
   */
  reportRecoveryFailure: (params: ParsedRecoveryParams) => {
    const errorMsg = params.errorDescription || '重置链接无效或已过期';
    const diag: RecoveryDiagnostics = {
      stage: 'FAILED',
      timestamp: new Date().toISOString(),
      source: params.source,
      sanitizedUrl: params.sanitizedUrl,
      hasAccessToken: Boolean(params.accessToken),
      hasRefreshToken: Boolean(params.refreshToken),
      hasTokenHash: Boolean(params.tokenHash),
      hasCode: Boolean(params.code),
      tokenFingerprint: params.accessToken
        ? `${params.accessToken.slice(0, 4)}...${params.accessToken.slice(-4)}`
        : params.tokenHash
        ? `${params.tokenHash.slice(0, 4)}...${params.tokenHash.slice(-4)}`
        : undefined,
      errorCode: params.errorCode,
      errorMessage: errorMsg,
    };

    set({
      recoveryError: errorMsg,
      recoveryDiagnostics: diag,
      isPasswordRecoveryMode: false,
    });
  },

  /**
   * 3. 处理深层链接或手动输入的恢复凭证，建立 PASSWORD_RECOVERY 会话
   * 核心防线：
   * 1. 采用完全隔离的恢复专属 Supabase 客户端，绝不触碰或污染全局主业务 SDK 会话；
   * 2. 严格核验请求版本 seq，若异步网络往返期间有新登录，立即安全丢弃，B 账号 0 被篡改；
   * 3. 恢复模式不替换主客户端已有登录态，异常时绝不踢掉活跃的已登录用户；
   * 4. 无论成功或失败，均生成脱敏诊断状态，坚决杜绝静默失败。
   */
  enterPasswordRecovery: async (params: ParsedRecoveryParams) => {
    if (!params.isValid) {
      get().reportRecoveryFailure(params);
      const err = params.errorDescription || '无效的密码重置凭据';
      return { success: false, error: err };
    }

    const recoveryClient = getIsolatedRecoveryClient();
    if (!recoveryClient) {
      const err = 'Supabase 云端服务尚未配置';
      get().reportRecoveryFailure({
        ...params,
        isValid: false,
        errorDescription: err,
      });
      return { success: false, error: err };
    }

    const currentSeq = ++authRequestSeq;

    try {
      set({
        recoveryError: null,
        recoveryDiagnostics: {
          stage: 'EXCHANGING_SESSION',
          timestamp: new Date().toISOString(),
          source: params.source,
          sanitizedUrl: params.sanitizedUrl,
          hasAccessToken: Boolean(params.accessToken),
          hasRefreshToken: Boolean(params.refreshToken),
          hasTokenHash: Boolean(params.tokenHash),
          hasCode: Boolean(params.code),
        },
      });

      let sessionData: Session | null = null;

      // 方案 A：通过 access_token 与 refresh_token 在隔离客户端中设置会话
      if (params.accessToken) {
        const { data, error } = await recoveryClient.auth.setSession({
          access_token: params.accessToken,
          refresh_token: params.refreshToken || '',
        });
        if (error) throw error;
        sessionData = data.session;
      } else if (params.tokenHash) {
        // 方案 B：通过 token_hash 验证 OTP
        const { data, error } = await recoveryClient.auth.verifyOtp({
          token_hash: params.tokenHash,
          type: 'recovery',
        });
        if (error) throw error;
        sessionData = data.session;
      }

      if (!sessionData) {
        throw new Error('未能建立有效恢复会话，链接可能已过期或已被使用');
      }

      // 【核心版本校验】：若异步请求期间用户执行了新登录或其他操作，严禁覆盖！
      if (currentSeq !== authRequestSeq) {
        console.warn(`[authStore] 恢复会话返回但请求版本 (${currentSeq}) 已被新认证操作 (${authRequestSeq}) 取代，丢弃覆盖`);
        await recoveryClient.auth.signOut().catch(() => {});
        return { success: false, error: '密码恢复请求已被新操作取代或取消' };
      }

      // 成功建立恢复会话：标记 Token 已消费防止重复提交
      markTokenConsumed(params.accessToken, params.tokenHash);

      // 持有当前专属恢复客户端实例
      activeRecoveryClient = recoveryClient;

      set({
        isPasswordRecoveryMode: true,
        recoveryEmail: sessionData.user?.email || null,
        recoveryError: null,
        recoveryDiagnostics: {
          stage: 'SESSION_READY',
          timestamp: new Date().toISOString(),
          source: params.source,
          sanitizedUrl: params.sanitizedUrl,
          hasAccessToken: Boolean(params.accessToken),
          hasRefreshToken: Boolean(params.refreshToken),
          hasTokenHash: Boolean(params.tokenHash),
          hasCode: Boolean(params.code),
          tokenFingerprint: params.accessToken
            ? `${params.accessToken.slice(0, 4)}...${params.accessToken.slice(-4)}`
            : undefined,
        },
      });

      return { success: true };
    } catch (err: any) {
      const msg = err.message?.includes('expired')
        ? '重置链接已失效或已过期，请重新申请'
        : err.message || '恢复链接验证失败，请重新申请';

      // 销毁临时客户端
      await recoveryClient.auth.signOut().catch(() => {});

      // 【核心版本校验】：若已由新操作取代，绝不修改全局会话，绝不注销或清空新账号！
      if (currentSeq === authRequestSeq) {
        set({
          recoveryError: msg,
          recoveryDiagnostics: {
            stage: 'FAILED',
            timestamp: new Date().toISOString(),
            source: params.source,
            sanitizedUrl: params.sanitizedUrl,
            hasAccessToken: Boolean(params.accessToken),
            hasRefreshToken: Boolean(params.refreshToken),
            hasTokenHash: Boolean(params.tokenHash),
            hasCode: Boolean(params.code),
            errorMessage: msg,
          },
        });
      }

      return { success: false, error: msg };
    }
  },

  /**
   * 4. 提交新密码并终结恢复流程
   * 必须在有效恢复状态下调用，不记录、不持久化新密码明文
   * 核心防线：仅在“请求版本仍有效，且当前客户端仍是本次实例”时才清空 activeRecoveryClient
   */
  updatePasswordAndFinalize: async (newPassword: string) => {
    const { isPasswordRecoveryMode } = get();
    if (!isPasswordRecoveryMode || !activeRecoveryClient) {
      return { success: false, error: '当前未处于有效密码恢复状态，禁止修改密码' };
    }

    if (!newPassword || newPassword.length < 8) {
      return { success: false, error: '新密码长度至少需要 8 个字符' };
    }

    const currentSeq = ++authRequestSeq;
    const client = activeRecoveryClient;

    try {
      const { error } = await client.auth.updateUser({
        password: newPassword,
      });

      if (error) throw error;

      // 登出本次使用的 client 实例
      await client.auth.signOut().catch(() => {});

      // 【核心版本与实例双重核验】：仅当请求版本仍有效，且当前全局客户端仍是本次实例时才清空与重置状态
      if (currentSeq === authRequestSeq && activeRecoveryClient === client) {
        activeRecoveryClient = null;
        const currentUser = get().user;
        set({
          isPasswordRecoveryMode: false,
          recoveryEmail: null,
          recoveryError: null,
          recoveryDiagnostics: {
            stage: 'PASSWORD_UPDATED',
            timestamp: new Date().toISOString(),
            hasAccessToken: false,
            hasRefreshToken: false,
            hasTokenHash: false,
            hasCode: false,
          },
          status: currentUser ? 'authenticated' : 'unauthenticated',
        });
        return { success: true };
      }

      console.warn(`[authStore] 密码更新完成但版本 (${currentSeq}) 已被新操作 (${authRequestSeq}) 取代，保留最新客户端实例`);
      return { success: false, error: '密码更新操作已过期或已被新操作取代' };
    } catch (err: any) {
      const msg = err.message || '更新密码失败，请检查网络或重新申请重置链接';
      if (currentSeq === authRequestSeq) {
        set({ recoveryError: msg });
      }
      return { success: false, error: msg };
    }
  },

  exitPasswordRecovery: () => {
    if (activeRecoveryClient) {
      activeRecoveryClient.auth.signOut().catch(() => {});
      activeRecoveryClient = null;
    }
    ++authRequestSeq; // 递增版本，使所有旧的恢复请求即刻失效
    set({
      isPasswordRecoveryMode: false,
      recoveryEmail: null,
      recoveryError: null,
      recoveryDiagnostics: null,
    });
  },

  clearRecoveryError: () =>
    set({
      recoveryError: null,
      recoveryDiagnostics: null,
    }),
}));

registerTravelAccessTokenProvider(() => useAuthStore.getState().session?.access_token ?? null);

if (import.meta.env?.VITE_PH_E2E === '1' && typeof window !== 'undefined') {
  (window as any).useAuthStore = useAuthStore;
}
