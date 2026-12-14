/** 定义聊天界面会话、消息和附件的共享数据契约。 */

import { z } from 'zod';

// AI 消息实体
export const ChatMessageSchema = z.object({
  id: z.string().min(1),
  role: z.enum(['user', 'assistant', 'system']),
  content: z.string(),
  timestamp: z.number(),
  toolCalls: z.array(z.any()).optional(),
  status: z.enum(['sending', 'streaming', 'done', 'error']).default('done'),
});
export type ChatMessage = z.infer<typeof ChatMessageSchema>;
