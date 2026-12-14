/** 按凭据的平台分类渲染标识。 */

import { AppWindow, Cloud, CreditCard, FileText, Globe, KeyRound, Monitor, ScanLine, Shield, Terminal } from 'lucide-react';
import type { VaultItemSummary } from '../passwordVaultService';
import { getVaultArchiveKind } from '../vaultEntryDetails';

interface VaultBrand {
  name: string;
  icon: string;
  hosts: string[];
  title: RegExp;
}

const local = (file: string) => '/vault-logos/' + file + '.svg';

const brands: VaultBrand[] = [
  { name: 'Windows', icon: local('windows'), hosts: ['windows.com'], title: /\bwindows(?:\s+hello)?\b|\bwin\s*1[01]\b|电脑\s*登录|^(?:电脑.{0,5})?(?:开机|系统登录)(?:密码|口令)?/i },
  { name: 'OneDrive', icon: local('onedrive'), hosts: ['onedrive.live.com', 'onedrive.com'], title: /\bonedrive\b/i },
  { name: 'X', icon: local('x'), hosts: ['x.com', 'twitter.com'], title: /^(?:X(?:账户|账号|聊天)|twitter\b|推特)/i },
  { name: 'Anaconda', icon: local('anaconda'), hosts: ['anaconda.com', 'anaconda.org'], title: /\banaconda\b/i },
  { name: 'Gitee', icon: local('gitee'), hosts: ['gitee.com'], title: /\bgitee\b|码云/i },
  { name: 'Notion', icon: local('notion'), hosts: ['notion.so', 'notion.com'], title: /\bnotion\b/i },
  { name: 'Docker', icon: local('docker'), hosts: ['docker.com'], title: /\bdocker\b/i },
  { name: '潇湘高考', icon: '/vault-logos/xiaoxiang-gaokao.png', hosts: ['ks.hneao.cn'], title: /潇湘\s*高考/ },
  { name: '中国民用航空局', icon: local('caac'), hosts: ['caac.gov.cn'], title: /\bcaac\b|民(?:用航空|航)局/i },
  { name: 'GNews', icon: '/vault-logos/gnews.png', hosts: ['gnews.io'], title: /\bgnews\b|新闻\s*api/i },
  { name: 'Feemoo 网盘', icon: '/vault-logos/feemoo.png', hosts: ['feemoo.com'], title: /\bfeemoo\b/i },
  { name: 'Tradeinn', icon: '/vault-logos/tradeinn.png', hosts: ['tradeinn.com'], title: /\btradeinn\b/i },
  { name: '战网', icon: '/vault-logos/battlenet.png', hosts: ['battle.net', 'blizzard.com'], title: /\bbattle\.?net\b|暴雪|战网/i },
  { name: 'Gmail', icon: local('gmail'), hosts: ['gmail.com', 'mail.google.com'], title: /\bgmail\b|谷歌邮箱/i },
  { name: 'Gemini', icon: local('gemini'), hosts: ['gemini.google.com'], title: /\bgemini\b/i },
  { name: 'Google', icon: local('google'), hosts: ['google.com'], title: /\bgoogle\b|谷歌/i },
  { name: 'Outlook', icon: local('outlook'), hosts: ['outlook.com', 'hotmail.com', 'outlook.live.com'], title: /\b(outlook|hotmail)\b/i },
  { name: 'Microsoft', icon: local('microsoft'), hosts: ['microsoft.com', 'live.com', 'office.com', 'microsoftonline.com'], title: /\b(microsoft|office)\b|微软/i },
  { name: 'Xbox', icon: local('xbox'), hosts: ['xbox.com'], title: /\bxbox\b|game pass/i },
  { name: 'GitHub', icon: local('github'), hosts: ['github.com', 'github.io'], title: /\bgithub\b/i },
  { name: 'GitLab', icon: local('gitlab'), hosts: ['gitlab.com'], title: /\bgitlab\b/i },
  { name: 'Steam', icon: local('steam'), hosts: ['steampowered.com', 'steamcommunity.com'], title: /\bsteam\b/i },
  { name: 'Epic Games', icon: local('epicgames'), hosts: ['epicgames.com'], title: /\bepic\b/i },
  { name: 'EA', icon: local('ea'), hosts: ['ea.com'], title: /\bea\b|电子艺界/i },
  { name: 'Activision', icon: local('activision'), hosts: ['activision.com', 'callofduty.com'], title: /\bactivision\b|动视|使命召唤/i },
  { name: '米哈游', icon: local('mihoyo'), hosts: ['mihoyo.com', 'hoyoverse.com', 'miyoushe.com'], title: /\b(mihoyo|hoyoverse)\b|米哈游|米游社|原神|星穹铁道/i },
  { name: 'Supercell', icon: local('supercell'), hosts: ['supercell.com'], title: /\b(supercell|boombeach)\b|海岛奇兵|部落冲突/i },
  { name: 'QQ', icon: local('qq'), hosts: ['qq.com'], title: /\bqq(?=邮箱|号|账号|\b)/i },
  { name: '微信', icon: local('wechat'), hosts: ['weixin.qq.com', 'wechat.com'], title: /\bwechat\b|微信/i },
  { name: '网易邮箱', icon: '/vault-logos/netease.png', hosts: ['163.com', '126.com', 'yeah.net'], title: /^网易[^@，。]{0,12}(?:邮箱|邮件|免费邮)|网易\s*(?:163|126|yeah)?\s*(?:免费|企业|电子|手机|vip)?\s*(?:邮(?:箱|件)?|email)|\b(?:163|126|yeah)(?:\.com|\.net| ?邮箱| ?邮件)/i },
  { name: '支付宝', icon: local('alipay'), hosts: ['alipay.com'], title: /\balipay\b|支付宝/i },
  { name: '云闪付', icon: local('unionpay'), hosts: ['unionpay.com', '95516.com', 'chinaunionpay.com'], title: /\bunionpay\b|云闪付|银联/i },
  { name: '招商银行', icon: '/vault-logos/cmb.png', hosts: ['cmbchina.com'], title: /招商银行|招行/ },
  { name: '中国农业银行', icon: '/vault-logos/abc.png', hosts: ['abchina.com'], title: /农业银行|农行/ },
  { name: '学习通', icon: '/vault-logos/chaoxing.png', hosts: ['chaoxing.com', 'xuexitong.com'], title: /学习通|超星/ },
  { name: '学信网', icon: '/vault-logos/chsi.png', hosts: ['chsi.com.cn'], title: /学信网/ },
  { name: '志愿汇', icon: '/vault-logos/zhiyuanhui.png', hosts: ['zyh365.com'], title: /志愿汇/ },
  { name: 'Ubuntu', icon: local('ubuntu'), hosts: ['ubuntu.com'], title: /\bubuntu\b/i },
  { name: '华为', icon: local('huawei'), hosts: ['huawei.com', 'huaweicloud.com'], title: /\bhuawei\b|华为/i },
  { name: 'Apple', icon: local('apple'), hosts: ['apple.com', 'icloud.com'], title: /\b(apple|icloud)\b|苹果账户/i },
  { name: 'Navicat', icon: '/vault-logos/navicat.png', hosts: ['navicat.com', 'navicatcloud.com', 'navicat.com.cn'], title: /\bnavicat\b/i },
  { name: 'Oracle', icon: local('oracle'), hosts: ['oracle.com', 'oraclecloud.com'], title: /\boracle\b|甲骨文/i },
  { name: 'Supabase', icon: local('supabase'), hosts: ['supabase.com', 'supabase.co'], title: /\bsupabase\b/i },
  { name: 'Cloudflare', icon: local('cloudflare'), hosts: ['cloudflare.com'], title: /\bcloudflare\b/i },
  { name: 'NVIDIA', icon: local('nvidia'), hosts: ['nvidia.com'], title: /\bnvidia\b|英伟达/i },
  { name: 'ChatGPT', icon: local('openai'), hosts: ['openai.com', 'chatgpt.com'], title: /\b(chatgpt|openai)\b/i },
  { name: 'DeepSeek', icon: '/agent-logos/deepseek-harness.png', hosts: ['deepseek.com'], title: /\bdeepseek\b|深度求索/i },
  { name: 'TRAE', icon: '/agent-logos/trae-work-cn.png', hosts: ['trae.ai', 'trae.cn'], title: /\btrae\b/i },
  { name: 'Qoder', icon: '/agent-logos/qoder.png', hosts: ['qoder.com'], title: /\bqoder\b/i },
  { name: 'Discord', icon: local('discord'), hosts: ['discord.com', 'discord.gg'], title: /\bdiscord\b/i },
  { name: '哔哩哔哩', icon: local('bilibili'), hosts: ['bilibili.com'], title: /\bbilibili\b|哔哩哔哩|^B站/i },
  { name: '百度', icon: local('baidu'), hosts: ['baidu.com'], title: /\bbaidu\b|百度/i },
];

export function vaultWebsite(value: string | null | undefined): URL | undefined {
  const text = value?.trim();
  if (!text) return undefined;
  try {
    const url = new URL(text.includes('://') ? text : 'https://' + text);
    if ((url.protocol === 'https:' || url.protocol === 'http:') && !url.username && !url.password) return url;
  } catch {
    return undefined;
  }
}

type VaultBrandItem = Pick<VaultItemSummary, 'title'> & Partial<Pick<VaultItemSummary, 'url' | 'category' | 'username'>>;

export function resolveVaultBrands(item: VaultBrandItem): VaultBrand[] {
  const host = vaultWebsite(item.url)?.hostname.toLowerCase().replace(/\.$/, '');
  if (host) {
    const exact = brands.find(brand => brand.hosts.includes(host));
    if (exact) return [exact];
    const parts = host.split('.');
    for (let index = 1; index < parts.length - 1; index++) {
      const parent = parts.slice(index).join('.');
      const subdomain = brands.find(brand => brand.hosts.includes(parent));
      if (subdomain) return [subdomain];
    }
  }
  const title = item.title.normalize('NFKC').trim();
  const matches = brands.filter(brand => brand.title.test(title));
  if (matches.length <= 1) return matches;
  if (title.includes('同图提及')) return matches.slice(0, 2);
  const leading = matches.filter(brand => {
    const name = brand.name.toLowerCase();
    const label = title.toLowerCase();
    if (brand.name === 'X') return /^x(?:账户|账号|聊天)/i.test(title);
    return name.length >= 3 && label.startsWith(name);
  });
  if (leading.length === 1) return leading;
  const specific = matches.find(brand => brand.name === 'Gmail');
  return specific && matches.every(brand => brand.name === 'Google' || brand === specific) ? [specific] : [];
}

function renderVaultFallbackIcon(item: VaultBrandItem) {
  const iconProps = { className: 'size-5', 'aria-hidden': true } as const;
  switch (getVaultArchiveKind(item)) {
    case 'document': return <FileText {...iconProps} />;
    case 'image': return <ScanLine {...iconProps} />;
  }
  if (/^电脑|开机/.test(item.title)) return <Monitor {...iconProps} />;
  if (/\bvpn\b|校园网/i.test(item.title)) return <Shield {...iconProps} />;
  if (/网盘|云盘/.test(item.title)) return <Cloud {...iconProps} />;
  switch (item.category) {
    case 'web': return <Globe {...iconProps} />;
    case 'app': return <AppWindow {...iconProps} />;
    case 'dev': return <Terminal {...iconProps} />;
    case 'finance': return <CreditCard {...iconProps} />;
    default: return <KeyRound {...iconProps} />;
  }
}

export function VaultPlatformIcon({ item }: { item: VaultBrandItem }) {
  const matches = resolveVaultBrands(item);
  return (
    <span className={
      'flex size-10 shrink-0 items-center justify-center rounded-[10px] border text-muted-foreground ' +
      (matches.length ? 'border-black/5 bg-zinc-100 dark:border-white/10 dark:bg-zinc-200' : 'border-border/60 bg-background')
    }>
      {matches.length > 0
        ? matches.map(brand => (
          <img key={brand.name} className={(matches.length === 1 ? 'size-6' : 'size-4') + ' object-contain'}
            src={brand.icon} alt={brand.name} decoding="async" />
        ))
        : renderVaultFallbackIcon(item)}
    </span>
  );
}
