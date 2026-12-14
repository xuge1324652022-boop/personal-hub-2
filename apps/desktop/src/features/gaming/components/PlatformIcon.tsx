/** 按游戏平台标识渲染统一图标。 */

import { Gamepad2, LayoutGrid } from 'lucide-react';
import type { GamePlatform } from '../platformAdapter';
import { getPlatformMeta } from '../platformCatalog';

// SVG marks are from Simple Icons 11.15.0. The Heybox PNG is from its official site.
const logos: Record<Exclude<GamePlatform, 'other'>, string> = {
  android: new URL('../assets/platforms/android.svg', import.meta.url).href,
  battlenet: new URL('../assets/platforms/battledotnet.svg', import.meta.url).href,
  ea: new URL('../assets/platforms/ea.svg', import.meta.url).href,
  epic: new URL('../assets/platforms/epicgames.svg', import.meta.url).href,
  gog: new URL('../assets/platforms/gogdotcom.svg', import.meta.url).href,
  heybox: new URL('../assets/platforms/heybox.png', import.meta.url).href,
  ios: new URL('../assets/platforms/apple.svg', import.meta.url).href,
  nintendo: new URL('../assets/platforms/nintendoswitch.svg', import.meta.url).href,
  playstation: new URL('../assets/platforms/playstation.svg', import.meta.url).href,
  riot: new URL('../assets/platforms/riotgames.svg', import.meta.url).href,
  steam: new URL('../assets/platforms/steam.svg', import.meta.url).href,
  ubisoft: new URL('../assets/platforms/ubisoft.svg', import.meta.url).href,
  windows: new URL('../assets/platforms/windows.svg', import.meta.url).href,
  xbox: new URL('../assets/platforms/xbox.svg', import.meta.url).href,
};

export function PlatformIcon({ platform }: { platform: GamePlatform | 'all' }) {
  const size = 'h-4 w-4 shrink-0';
  if (platform === 'all') return <LayoutGrid aria-hidden="true" className={size} />;
  if (platform === 'other') return <Gamepad2 aria-hidden="true" className={size} />;
  if (platform === 'heybox') return <img alt="" className={`${size} rounded-sm object-contain`} src={logos.heybox} />;

  const maskImage = `url("${logos[platform]}")`;
  return (
    <span
      aria-hidden="true"
      className={`inline-block bg-current [mask-position:center] [mask-repeat:no-repeat] [mask-size:contain] ${size}`}
      style={{ maskImage }}
    />
  );
}

export function PlatformIconBadge({ platform }: { platform: GamePlatform }) {
  const { displayName, badgeClass } = getPlatformMeta(platform);
  return (
    <span
      title={displayName}
      className={`inline-grid h-6 w-6 shrink-0 place-items-center rounded-md border ${badgeClass}`}
    >
      <PlatformIcon platform={platform} />
      <span className="sr-only">{displayName}</span>
    </span>
  );
}
