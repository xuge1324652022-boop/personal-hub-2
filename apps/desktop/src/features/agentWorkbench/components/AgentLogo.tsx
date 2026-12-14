/** 根据平台代理标识选择对应图标和可访问名称。 */

import { useState } from 'react';
import { Bot } from 'lucide-react';

const logos: Record<string, string> = {
  'minimax-code': 'minimax-code.png',
  codex: 'codex.png',
  antigravity: 'antigravity.png',
  'deepseek-harness': 'deepseek-harness.png',
  workbuddy: 'workbuddy.png',
  zcode: 'zcode.png',
  qoder: 'qoder.png',
  'kimi-code': 'kimi-code.png',
  'trae-work-cn': 'trae-work-cn.png',
  traecode: 'trae-work-cn.png',
  doubao: 'doubao.png',
  codebuddy: 'codebuddy.svg',
  'codebuddy-ide': 'codebuddy-ide.png',
};

function LogoImage({ src, name }: { src: string; name: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? <Bot size={22} aria-label={name} /> :
    <img src={src} alt={`${name} Logo`} draggable={false} onError={() => setFailed(true)} />;
}

/** Offline assets from the installed applications; no remote requests or letter avatars. */
export function AgentLogo({ agentId, name = 'Agent' }: { agentId?: string; name?: string }) {
  const asset = agentId ? logos[agentId] : undefined;
  return asset ? <LogoImage key={asset} src={`${import.meta.env.BASE_URL}agent-logos/${asset}`} name={name} /> : <Bot size={22} aria-label={name} />;
}
