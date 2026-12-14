/** 提供工作区品牌标识，供导航和登录界面共享。 */

import React from 'react';

export const LogoMark: React.FC<{ size?: number; className?: string; alt?: string }> = ({
  size = 24,
  className,
  alt = 'Personal Hub',
}) => (
  <img src="/product-logo.png" width={size} height={size} className={className} alt={alt} />
);
