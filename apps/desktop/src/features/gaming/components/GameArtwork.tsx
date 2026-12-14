/** 解析游戏封面并在缺图或加载失败时显示回退画面。 */

import { useState } from 'react';
import { Gamepad2 } from 'lucide-react';
import type { GamingEntryRecord } from '../gamingRepository';

export function resolveGameArtwork(entry: GamingEntryRecord): string | null {
  if (entry.coverUrl) return entry.coverUrl;
  if (
    entry.platformId === 'steam' &&
    entry.preferredSource === 'steam' &&
    /^[1-9][0-9]{0,9}$/.test(entry.externalGameId)
  ) {
    return `https://shared.fastly.steamstatic.com/store_item_assets/steam/apps/${entry.externalGameId}/header.jpg`;
  }
  return null;
}

export function GameArtwork({
  url,
  className,
  priority = false,
}: {
  url: string | null;
  className: string;
  priority?: boolean;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);

  return (
    <div aria-hidden="true" className={`relative grid shrink-0 place-items-center overflow-hidden bg-[#26344a] text-[#9aaac0] ${className}`}>
      <Gamepad2 className="h-1/3 min-h-4 w-auto" strokeWidth={1.4} />
      {url && url !== failedUrl && (
        <img
          key={url}
          src={url}
          alt=""
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          referrerPolicy="no-referrer"
          onError={() => setFailedUrl(url)}
          className="absolute inset-0 h-full w-full object-cover"
        />
      )}
    </div>
  );
}
