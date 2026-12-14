import { useState } from 'react';
import { ExternalLink } from 'lucide-react';
import { openExternalHttpsUrl } from '@/features/mcp/mcpTransport';

const portals = {
  steam: ['Steam 密钥管理', 'https://steamcommunity.com/dev/apikey'],
  xbox: ['Xbox 开发者中心', 'https://developer.microsoft.com/en-us/games/partner'],
  playstation: ['PlayStation Partners', 'https://partners.playstation.net/'],
  nintendo: ['Nintendo 开发者中心', 'https://developer.nintendo.com/'],
} as const;

export function OfficialPortal({ platform }: { platform: keyof typeof portals }) {
  const [failed, setFailed] = useState(false);
  const [name, url] = portals[platform];
  async function open() {
    try { setFailed(!(await openExternalHttpsUrl(url))); }
    catch { setFailed(true); }
  }
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface-subtle/60 p-3 text-xs">
      <button type="button" data-testid={'gaming-portal-' + platform} onClick={() => void open()}
        className="inline-flex items-center gap-1.5 rounded-md border border-border bg-card px-3 py-2 font-medium text-primary hover:underline">
        打开{name}<ExternalLink className="h-3.5 w-3.5" aria-hidden />
      </button>
      <p className="min-w-0 flex-1 basis-48 leading-relaxed text-muted-foreground">
        {platform === 'steam'
          ? '在官网登录并复制 Web API Key，回到这里粘贴。'
          : '此入口面向开发者，暂未提供个人游戏时长密钥接入。可通过文件导入记录。'}
      </p>
      {failed && <p role="alert" className="w-full select-text break-all">请复制到浏览器打开 {url}</p>}
    </div>
  );
}
