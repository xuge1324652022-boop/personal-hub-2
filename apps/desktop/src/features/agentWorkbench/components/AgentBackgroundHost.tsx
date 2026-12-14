/** 在已启用的工作台模块中挂载后台用量同步。 */

import React from 'react';
import { useAgentCredits } from './AgentCreditUsage';
import { useAgentUsageSync } from '../useAgentUsageSync';

export const AgentBackgroundHost: React.FC = () => {
  useAgentUsageSync();
  useAgentCredits(true);
  return null;
};
