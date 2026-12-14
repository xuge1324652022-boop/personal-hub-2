/** 提供页面和内容区的入场动画容器。 */

import React from 'react';

interface ApplePageStageProps {
  children: React.ReactNode;
  moduleId?: string;
  className?: string;
  /** 保留已有的即时打开路径，以及对原生窗口宿主几何位置的约束。 */
  disableMotion?: boolean;
}

export const ApplePageStage: React.FC<ApplePageStageProps> = ({
  children,
  moduleId,
  className = 'h-full min-h-0 w-full',
  disableMotion = false,
}) => (
  <div
    data-ph-module={moduleId}
    className={disableMotion ? className : `${className} workspace-module-enter`}
  >
    {children}
  </div>
);
