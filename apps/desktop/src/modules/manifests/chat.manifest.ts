/** 声明聊天页面并将账号生命周期连接到会话 Store。 */

import React from 'react';
import { MessageSquare, Sparkles } from 'lucide-react';
import { useChatSessionStore } from '@/features/assistant/chatSessionStore';
import type { FeatureModuleManifest } from '../types';

const loadChatPage = () =>
  import('@/pages/ChatPage').then((m) => ({ default: m.ChatPage }));
const ChatPage = React.lazy(loadChatPage);

export const chatModule: FeatureModuleManifest = {
  id: 'chat',
  code: 'M9',
  name: 'AI 助手',
  description: '支持多模型流式对话、权威本地工具调用与双向安全审批的智能助手',
  path: '/chat',
  group: '工作台',
  icon: MessageSquare,
  accentGradient: 'linear-gradient(180deg, #7A7AFF 0%, #5856D6 100%)',
  shortcutKey: 'c',
  fullBleed: true,
  disableStageMotion: true,
  preload: loadChatPage,
  sourcePaths: [
    'src/pages/ChatPage.tsx',
    'src/features/assistant/components/ChatMessageItem.tsx',
    'src/features/assistant/components/ChatComposerPanel.tsx',
    'src/features/assistant/components/ChatModelSelector.tsx',
    'src/features/assistant/components/ChatApprovalDrawer.tsx',
    'src/features/assistant/',
  ],
  component: ChatPage,
  commands: [
    {
      id: 'act:ask-ai',
      label: '向 AI 助手提问',
      hint: '打开对话',
      icon: Sparkles,
      keywords: 'ai chat 提问 对话 助手',
      run: ({ navigate }) => navigate('/chat'),
    },
  ],
  lifecycle: {
    onInitForUser: (userId) => {
      useChatSessionStore.getState().initializeForUser(userId);
    },
    onAccountChange: (userId) => {
      useChatSessionStore.getState().initializeForUser(userId);
    },
    onDispose: () => {
      useChatSessionStore.getState().flushToStorage();
    },
  },
};
