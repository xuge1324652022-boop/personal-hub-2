import { isTauriEnvironment } from '@/shared/tauriEnvironment';

export interface CloudProfile { url:string; anonKey:string }
declare global { interface Window { readonly __PH_SERVER__?: CloudProfile } }

// A different profile is activated only by the native process at startup.
export const customCloud = isTauriEnvironment() ? window.__PH_SERVER__ : undefined;
