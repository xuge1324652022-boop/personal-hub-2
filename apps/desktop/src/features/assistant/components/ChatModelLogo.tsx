/** 按模型和供应商信息解析聊天模型图标。 */

import { Cpu } from 'lucide-react';
import type { ConfiguredChatModel } from '../aiConfigStore';

type ModelIdentity = Pick<ConfiguredChatModel, 'provider' | 'baseUrl' | 'model'>;

interface ModelBrand {
  label: string;
  logo: string;
  family: RegExp;
  hosts: readonly string[];
}

const bundled = (name: string) => '/model-logos/' + name + '.svg';

const deepseek: ModelBrand = {
  label: 'DeepSeek', logo: bundled('deepseek'), family: /^deepseek(?=$|[._ -])/i, hosts: ['api.deepseek.com'],
};
const openAI: ModelBrand = {
  label: 'OpenAI', logo: '/vault-logos/openai.svg',
  family: /^(?:gpt(?:[._ -]?\d|[._ -]oss)|chatgpt|o[134](?=$|[._ -]))/i, hosts: ['api.openai.com'],
};

const brands: readonly ModelBrand[] = [
  deepseek,
  openAI,
  { label: 'Google', logo: '/vault-logos/gemini.svg', family: /^gemini(?=$|[._ -]|\d)/i,
    hosts: ['generativelanguage.googleapis.com', 'aiplatform.googleapis.com'] },
  { label: 'Anthropic', logo: bundled('claude'), family: /^claude(?=$|[._ -])/i, hosts: ['api.anthropic.com'] },
  { label: '阿里巴巴', logo: bundled('qwen'), family: /^(?:qwen(?=$|[._ -]|\d)|qwq(?=$|[._ -]))/i,
    hosts: ['dashscope.aliyuncs.com', 'dashscope-intl.aliyuncs.com'] },
  { label: '月之暗面', logo: bundled('kimi'), family: /^(?:kimi|moonshot)(?=$|[._ -]|\d)/i,
    hosts: ['api.moonshot.cn', 'api.moonshot.ai'] },
  { label: '字节跳动', logo: '/agent-logos/doubao.png', family: /^doubao(?=$|[._ -])/i,
    hosts: ['ark.cn-beijing.volces.com'] },
  { label: 'Mistral AI', logo: bundled('mistral'), family: /^(?:mistral|mixtral|codestral|devstral)(?=$|[._ -]|\d)/i,
    hosts: ['api.mistral.ai'] },
  { label: 'Meta', logo: bundled('meta'), family: /^(?:meta-)?llama(?=$|[._ -]|\d)/i, hosts: [] },
  { label: 'MiniMax', logo: bundled('minimax'), family: /^minimax(?=$|[._ -])/i,
    hosts: ['api.minimax.chat', 'api.minimax.io', 'api.minimaxi.com'] },
  { label: 'Ollama', logo: bundled('ollama'), family: /^ollama(?=$|[._ -])/i, hosts: ['ollama.com'] },
];

export function getChatModelBrand({ provider, baseUrl, model }: ModelIdentity): ModelBrand | undefined {
  const parts = model.trim().split('/');
  const name = parts[parts.length - 1] ?? '';
  const byFamily = brands.find(brand => brand.family.test(name));
  if (byFamily) return byFamily;

  try {
    const host = new URL(baseUrl).hostname;
    const byHost = brands.find(brand => brand.hosts.includes(host));
    if (byHost) return byHost;
  } catch {
    // New models can have an empty endpoint before setup is complete.
  }
  if (provider === 'deepseek') return deepseek;
  if (provider === 'openai') return openAI;
  return undefined;
}

export function ChatModelLogo({ brand }: { brand: ModelBrand | undefined }) {
  return (
    <span className="ph-chat-model-logo" data-model-brand={brand?.label ?? 'custom'} aria-hidden="true">
      {brand ? <img src={brand.logo} alt="" width={16} height={16} /> : <Cpu size={15} strokeWidth={1.75} />}
    </span>
  );
}
