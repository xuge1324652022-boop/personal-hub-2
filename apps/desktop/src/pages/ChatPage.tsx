import { useShallow } from 'zustand/react/shallow';
import { SidebarResize } from '@/components/layout/SidebarResize';
/** 装配会话导航、消息流、助手审批和聊天输入。 */

import { useFileDrop } from '@/shared/useFileDrop';
import React, { useState, useRef, useEffect } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldCheck,
  Search,
  Clock,
  PanelLeft,
  ImagePlus,
  AlertTriangle,
  Trash2,
  CirclePlus, FolderOpen, Files, LayoutGrid, Globe, CalendarDays, HeartPulse,
} from 'lucide-react';
import { LogoMark } from '@/components/common/LogoMark';
import { useAuthStore } from '@/features/auth/authStore';
import { useSettingsStore } from '@/features/settings/settingsStore';
import {
  doesModelSupportImages,
  doesModelSupportTextAttachments,
  doesModelSupportTools,
  useAiConfigStore,
  type ConfiguredChatModel,
} from '@/features/assistant/aiConfigStore';
import {
  ChatImageAttachment,
  ChatTextAttachment,
  ChatUiMessage,
  getChatConversationTitle,
  MAX_CHAT_IMAGE_ATTACHMENTS,
  MAX_CHAT_TEXT_ATTACHMENTS,
  useChatSessionStore,
} from '@/features/assistant/chatSessionStore';
import { MAX_TEXT_ATTACHMENT_BYTES } from '@/features/assistant/office/officeTypes';
import {
  classifyChatAttachmentFile,
  describeDocxAttachmentError,
  describeUnsupportedAttachment,
  extractDocxAttachment,
} from '@/features/assistant/docxAttachmentService';
import {
  prepareImageFile,
  validateSelectedOrDroppedImageFiles,
  type DataTransferLike,
} from '@/shared/imageInput';
import { ComputerUseService } from '@/features/computerUse/computerUseService';
import { cancelInAppTask } from '@/features/computerUse/inAppTaskState';
import { ChatApprovalDrawer } from '@/features/assistant/components/ChatApprovalDrawer';
import { ChatMessageItem } from '@/features/assistant/components/ChatMessageItem';
import { ChatComposerPanel } from '@/features/assistant/components/ChatComposerPanel';

export type Message = ChatUiMessage;

const LOCAL_QUERIES: { label: string; query: string }[] = [
  { label: '今日课程', query: '今天有什么课' },
  { label: '待办概览', query: '我还有多少待办' },
  { label: '游戏时长', query: '我的游戏时长统计' },
  { label: '自动化状态', query: '自动化日报现在是什么状态' },
  { label: '系统状态', query: '现在几点，账号和同步状态如何' },
];

function makeAttachmentId(prefix: string, index: number): string {
  return `${prefix}-${Date.now()}-${index}-${Math.random().toString(36).slice(2, 7)}`;
}

function formatShortRelativeTime(updatedAt: number): string {
  if (!Number.isFinite(updatedAt) || updatedAt <= 0) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - updatedAt) / 1000));
  if (diffSec < 60) return '刚刚';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHour = Math.floor(diffMin / 60);
  if (diffHour < 24) return `${diffHour}h`;
  const diffDay = Math.floor(diffHour / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

/**
 * 一次导入批次的固定上下文。文档、图片、解析状态与错误提示都只认这个上下文，
 * 批次中途新建会话或切换账号后，所有迟到结果都会被丢弃。
 */
interface ChatImportBatchContext {
  id: string;
  seq: number;
  userId: string | null;
  sessionId: string | null;
}

async function readTextFileUtf8(file: File): Promise<string> {
  if (typeof file.text === 'function') {
    return await file.text();
  }
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(new Error(`读取文件「${file.name}」失败`));
    reader.readAsText(file, 'utf-8');
  });
}

async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // 受限 WebView 场景回退至临时 textarea + execCommand
    }
  }
  if (typeof document === 'undefined') return false;
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', 'true');
  textarea.style.position = 'fixed';
  textarea.style.top = '-9999px';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.select();
  let ok: boolean;
  try {
    ok = typeof document.execCommand === 'function' && document.execCommand('copy');
  } catch {
    ok = false;
  } finally {
    document.body.removeChild(textarea);
  }
  return ok;
}

export const ChatPage: React.FC = () => {
  const navigate = useNavigate();
  const { user: currentUser } = useAuthStore(useShallow(({ user }) => ({ user })));
  const { deepseekModel, setDeepseekModel } = useSettingsStore(useShallow(({ deepseekModel, setDeepseekModel }) => ({ deepseekModel, setDeepseekModel })));
  const aiConfig = useAiConfigStore(useShallow(({ model, provider, baseUrl, configuredModels,
    sessionKeys, getActiveConfiguredModel, selectConfiguredModel, getApiKey }) => ({
    model, provider, baseUrl, configuredModels, sessionKeys, getActiveConfiguredModel, selectConfiguredModel, getApiKey,
  })));

  const {
    messages,
    savedConversations,
    currentSessionId,
    draft,
    pendingImages,
    pendingTextAttachments,
    imageImportError,
    modelCapabilityWarning,
    isStreaming,
    processingCallId,
    processingOfficePlanId,
    localPersistError,
    setDraft,
    addPendingImages,
    removePendingImage,
    addPendingTextAttachments,
    removePendingTextAttachment,
    setImageImportError,
    setModelCapabilityWarning,
    stopStreaming,
    clearSession,
    switchConversation,
    sendMessage,
    approveToolCall,
    rejectToolCall,
    updateToolCallParams,
    updateOfficePreview,
    confirmOfficePreview,
    rejectOfficePreview,
    retryOfficeBriefExport,
    undoOfficePreview,
    askLocal,
  } = useChatSessionStore(useShallow(state => ({
    messages: state.messages,
    savedConversations: state.savedConversations,
    currentSessionId: state.currentSessionId,
    draft: state.draft,
    pendingImages: state.pendingImages,
    pendingTextAttachments: state.pendingTextAttachments,
    imageImportError: state.imageImportError,
    modelCapabilityWarning: state.modelCapabilityWarning,
    isStreaming: state.isStreaming,
    processingCallId: state.processingCallId,
    processingOfficePlanId: state.processingOfficePlanId,
    localPersistError: state.localPersistError,
    setDraft: state.setDraft,
    addPendingImages: state.addPendingImages,
    removePendingImage: state.removePendingImage,
    addPendingTextAttachments: state.addPendingTextAttachments,
    removePendingTextAttachment: state.removePendingTextAttachment,
    setImageImportError: state.setImageImportError,
    setModelCapabilityWarning: state.setModelCapabilityWarning,
    stopStreaming: state.stopStreaming,
    clearSession: state.clearSession,
    switchConversation: state.switchConversation,
    sendMessage: state.sendMessage,
    approveToolCall: state.approveToolCall,
    rejectToolCall: state.rejectToolCall,
    updateToolCallParams: state.updateToolCallParams,
    updateOfficePreview: state.updateOfficePreview,
    confirmOfficePreview: state.confirmOfficePreview,
    rejectOfficePreview: state.rejectOfficePreview,
    retryOfficeBriefExport: state.retryOfficeBriefExport,
    undoOfficePreview: state.undoOfficePreview,
    askLocal: state.askLocal,
  })));

  const handleStopComputerUse = async (callId: string) => {
    try {
      await ComputerUseService.cancelComputerUseTask(callId);
      cancelInAppTask(callId);
    } catch (e) {
      console.warn('取消 Computer Use 任务失败:', e);
    }
  };

  const AUTO_SCROLL_BOTTOM_THRESHOLD_PX = 48;

  const messagesContainerRef = useRef<HTMLDivElement>(null);
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const shouldAutoScrollRef = useRef(true);
  const composerInputRef = useRef<HTMLInputElement>(null);
  const imageInputRef = useRef<HTMLInputElement>(null);
  const docInputRef = useRef<HTMLInputElement>(null);
  const modelMenuRef = useRef<HTMLDivElement>(null);
  const importSeqRef = useRef(0);
  const docImportSeqRef = useRef(0);
  const importBatchRef = useRef(0);
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);

  const [expandedReasoning, setExpandedReasoning] = useState<Record<string, boolean>>({});
  const [copiedMessageId, setCopiedMessageId] = useState<string | null>(null);
  const [copyError, setCopyError] = useState<string | null>(null);
  const { isDragOver, onDragEnter, onDragOver, onDragLeave, getDropData } = useFileDrop(currentSessionId, { filesOnly: true });
  const [isPreparingImages, setIsPreparingImages] = useState(false);
  const [isParsingDocs, setIsParsingDocs] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(() => !window.matchMedia?.('(max-width: 980px)').matches);
  const [approvalDrawerOpen, setApprovalDrawerOpen] = useState(false);
  const [modelMenuOpen, setModelMenuOpen] = useState(false);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const currentAuthUserId = currentUser?.id ?? null;
  useEffect(() => {
    shouldAutoScrollRef.current = true;
    // The store deduplicates same-account initialization, including standalone mounts.
    useChatSessionStore.getState().initializeForUser(currentAuthUserId);
    useAiConfigStore.getState().syncSelectedModelForUser(currentAuthUserId);
    void useAiConfigStore.getState().preloadConfiguredEndpointKeys();
  }, [currentAuthUserId]);

  const [prevIsStreaming, setPrevIsStreaming] = useState(isStreaming);
  if (prevIsStreaming !== isStreaming) {
    setPrevIsStreaming(isStreaming);
    if (isStreaming) {
      setModelMenuOpen(false);
    }
  }

  useEffect(() => {
    if (!modelMenuOpen) return;
    const handlePointerDown = (event: MouseEvent) => {
      if (modelMenuRef.current && !modelMenuRef.current.contains(event.target as Node)) {
        setModelMenuOpen(false);
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setModelMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [modelMenuOpen]);

  const pendingApprovals = messages.filter(
    (m) =>
      m.toolCall &&
      (m.toolCall.status === 'pending_approval' || m.toolCall.status === 'failed')
  );

  if (approvalDrawerOpen && pendingApprovals.length === 0) {
    setApprovalDrawerOpen(false);
  }

  const handleMessagesScroll = () => {
    const container = messagesContainerRef.current;
    if (!container) return;
    const distanceFromBottom =
      container.scrollHeight - container.scrollTop - container.clientHeight;
    shouldAutoScrollRef.current =
      distanceFromBottom <= AUTO_SCROLL_BOTTOM_THRESHOLD_PX;
  };

  const scrollToBottom = () => {
    const container = messagesContainerRef.current;
    if (container) {
      container.scrollTop = container.scrollHeight;
      return;
    }
    messagesEndRef.current?.scrollIntoView({ behavior: 'auto' });
  };

  useEffect(() => {
    if (!shouldAutoScrollRef.current) return;
    scrollToBottom();
  }, [messages, isStreaming]);

  const handleStop = () => {
    stopStreaming();
  };

  const [prevSessionId, setPrevSessionId] = useState(currentSessionId);
  if (prevSessionId !== currentSessionId) {
    setPrevSessionId(currentSessionId);
    setExpandedReasoning({});
    setCopiedMessageId(null);
    setCopyError(null);
    setApprovalDrawerOpen(false);
    setIsPreparingImages(false);
    setIsParsingDocs(false);
    setModelMenuOpen(false);
  }

  useEffect(() => {
    shouldAutoScrollRef.current = true;
  }, [currentSessionId]);

  const openConversation = (savedId?: string) => {
    shouldAutoScrollRef.current = true;
    if (switchConversation(savedId)) {
      if (window.matchMedia?.('(max-width: 980px)').matches) setHistoryOpen(false);
      composerInputRef.current?.focus();
    }
  };

  const handleCopyMessage = async (msgId: string, content: string) => {
    setCopyError(null);
    const ok = await copyTextToClipboard(content);
    if (!isMountedRef.current) return;
    if (!ok) {
      setCopyError('写入剪贴板失败，请检查系统剪贴板权限或手动选中文本复制。');
      return;
    }
    setCopiedMessageId(msgId);
    if (copyTimerRef.current !== null) {
      clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = null;
      if (isMountedRef.current) {
        setCopiedMessageId((curr) => (curr === msgId ? null : curr));
      }
    }, 2000);
  };

  const beginImportBatch = (): ChatImportBatchContext => {
    const state = useChatSessionStore.getState();
    const seq = ++importBatchRef.current;
    // 兼容已有的解析状态序号判断，但归属校验统一走批次 seq
    docImportSeqRef.current = seq;
    importSeqRef.current = seq;
    return {
      id: `${Date.now()}-${seq}-${Math.random().toString(36).slice(2, 7)}`,
      seq,
      userId: state.currentUserId,
      sessionId: state.currentSessionId,
    };
  };

  const isBatchBound = (batch: ChatImportBatchContext): boolean => {
    const state = useChatSessionStore.getState();
    return (
      isMountedRef.current &&
      importBatchRef.current === batch.seq &&
      state.currentUserId === batch.userId &&
      state.currentSessionId === batch.sessionId
    );
  };

  /**
   * 文档附件入队：DOCX 走本机解析，TXT/Markdown 直接读文本。
   * 返回需要展示的错误文案（null 表示全部成功），由调用方决定何时写入错误横幅，
   * 这样「混合拖入」时文档、图片、不支持格式三类结果不会互相覆盖。
   *
   * 每次导入绑定「账号 + 会话 + 序号」：解析期间切换账号或清空对话，
   * 旧结果会被丢弃，不会落进新的待发送区域。
   */
  const processChatDocInput = async (
    files: File[],
    inheritedBatch?: ChatImportBatchContext
  ): Promise<string | null> => {
    const batch = inheritedBatch ?? beginImportBatch();
    const isStillBound = () => isBatchBound(batch);
    const remainingSlots =
      MAX_CHAT_TEXT_ATTACHMENTS - useChatSessionStore.getState().pendingTextAttachments.length;
    if (remainingSlots <= 0) {
      return `单条消息最多支持附加 ${MAX_CHAT_TEXT_ATTACHMENTS} 份文档附件，请先移除已有附件。`;
    }

    const accepted = files.slice(0, remainingSlots);
    const overflow = files.length - accepted.length;
    const parsedDocs: ChatTextAttachment[] = [];
    const problems: string[] = [];

    if (!isStillBound()) return null;
    if (accepted.some((file) => classifyChatAttachmentFile(file) === 'docx')) {
      setIsParsingDocs(true);
    }

    try {
      for (let i = 0; i < accepted.length; i += 1) {
        if (!isStillBound()) return null;
        const file = accepted[i];
        const kind = classifyChatAttachmentFile(file);

        if (kind === 'legacy_doc' || kind === 'unsupported') {
          problems.push(describeUnsupportedAttachment(file));
          continue;
        }
        if (kind === 'image') {
          problems.push(
            `「${file.name}」是图片，请改用「图片」按钮或把图片单独拖入聊天区导入。`
          );
          continue;
        }

        if (kind === 'docx') {
          try {
            const draft = await extractDocxAttachment(file);
            if (!isStillBound()) return null;
            parsedDocs.push({
              id: makeAttachmentId('doc', i),
              name: draft.name,
              mimeType: draft.mimeType,
              content: draft.content,
              sizeBytes: draft.sizeBytes,
              charCount: draft.charCount,
              kind: 'docx',
              parseSummary: draft.parseSummary,
              rangeNote: draft.rangeNote,
              truncated: draft.truncated,
              sections: draft.sections,
            });
          } catch (err) {
            if (!isStillBound()) return null;
            problems.push(describeDocxAttachmentError(file.name || '文档', err));
          }
          continue;
        }

        // 纯文本 / Markdown
        if (file.size > MAX_TEXT_ATTACHMENT_BYTES) {
          problems.push(`「${file.name}」体积超过 512 KB 上限，请精简内容后重新导入。`);
          continue;
        }
        try {
          const rawText = await readTextFileUtf8(file);
          if (!isStillBound()) return null;
          const trimmed = rawText.replace(/^\uFEFF/, '').trim();
          if (!trimmed) {
            problems.push(`「${file.name}」内容为空，请确认文件包含有效文字。`);
            continue;
          }
          parsedDocs.push({
            id: makeAttachmentId('doc', i),
            name: file.name || `minutes-${i + 1}.md`,
            mimeType: file.name?.toLowerCase().endsWith('.md') ? 'text/markdown' : 'text/plain',
            content: trimmed,
            sizeBytes: file.size || new TextEncoder().encode(trimmed).length,
            charCount: trimmed.length,
            kind: 'text',
          });
        } catch (err) {
          if (!isStillBound()) return null;
          problems.push(
            err instanceof Error ? err.message : `读取文档「${file.name}」失败，请重试。`
          );
        }
      }

      if (overflow > 0) {
        problems.push(
          `单条消息最多附加 ${MAX_CHAT_TEXT_ATTACHMENTS} 份文档，已忽略 ${overflow} 个文件。`
        );
      }

      if (parsedDocs.length > 0) {
        if (!isStillBound()) return null;
        addPendingTextAttachments(parsedDocs);
      }
      return problems.length > 0 ? problems.join(' ') : null;
    } finally {
      if (docImportSeqRef.current === batch.seq && isMountedRef.current) {
        setIsParsingDocs(false);
      }
    }
  };

  const processChatImageInput = async (
    input: ArrayLike<File> | DataTransferLike | null | undefined,
    inheritedBatch?: ChatImportBatchContext
  ): Promise<string | null> => {
    const batch = inheritedBatch ?? beginImportBatch();
    const isStillBound = () => isBatchBound(batch);
    const remainingSlots =
      MAX_CHAT_IMAGE_ATTACHMENTS - useChatSessionStore.getState().pendingImages.length;
    if (remainingSlots <= 0) {
      return `单条消息最多支持附加 ${MAX_CHAT_IMAGE_ATTACHMENTS} 张图片，请先移除已有图片后再导入。`;
    }

    const validation = validateSelectedOrDroppedImageFiles(input, {
      maxCount: MAX_CHAT_IMAGE_ATTACHMENTS,
      subjectLabel: '图片',
      actionVerb: '导入',
    });
    if (!validation.ok) {
      return validation.error;
    }

    if (!isStillBound()) return null;
    setIsPreparingImages(true);
    try {
      const preparedItems: ChatImageAttachment[] = [];
      for (let i = 0; i < validation.files.length; i++) {
        if (!isStillBound()) return null;
        const file = validation.files[i];
        const prepared = await prepareImageFile(file, {
          maxWidth: 1280,
          maxHeight: 1280,
          compressOverBytes: 512 * 1024,
          outputQuality: 0.85,
          subjectLabel: '图片',
        });
        if (!isStillBound()) return null;
        preparedItems.push({
          id: `img-${Date.now()}-${i}-${Math.random().toString(36).slice(2, 7)}`,
          name: file.name || `image-${i + 1}.png`,
          mimeType: prepared.compressed ? 'image/jpeg' : file.type || 'image/png',
          dataUrl: prepared.dataUrl,
          sizeBytes: prepared.preparedBytes,
          width: prepared.width,
          height: prepared.height,
        });
      }
      if (!isStillBound()) return null;
      addPendingImages(preparedItems);
      return null;
    } catch (err) {
      if (!isStillBound()) return null;
      return err instanceof Error ? err.message : '导入图片失败，请重试';
    } finally {
      if (importSeqRef.current === batch.seq && isMountedRef.current) {
        setIsPreparingImages(false);
      }
    }
  };

  /**
   * 统一的附件入口：文件选择与拖放共用同一套分流，
   * 逐个判定 DOCX / TXT / Markdown / 图片，保留同批成功的文件并指出具体失败项。
   */
  const ingestAttachmentFiles = async (files: File[]): Promise<void> => {
    if (files.length === 0) return;

    // 批次开始时固定账号 / 会话 / 批次序号；中途切号或新建会话后，整批结果作废
    const batch = beginImportBatch();
    const isStillBound = () => isBatchBound(batch);

    const docFiles: File[] = [];
    const imageFiles: File[] = [];
    const problems: string[] = [];

    for (const file of files) {
      const kind = classifyChatAttachmentFile(file);
      if (kind === 'image') {
        imageFiles.push(file);
      } else if (kind === 'docx' || kind === 'text' || kind === 'legacy_doc') {
        docFiles.push(file);
      } else {
        problems.push(describeUnsupportedAttachment(file));
      }
    }

    const errorBefore = useChatSessionStore.getState().imageImportError;

    if (docFiles.length > 0) {
      const docError = await processChatDocInput(docFiles, batch);
      if (!isStillBound()) return;
      if (docError) problems.push(docError);
    }
    // 下一阶段开始前再次校验：DOCX 解析等待期间新建会话/切号，图片不得落到新上下文
    if (!isStillBound()) return;
    if (imageFiles.length > 0) {
      const imageError = await processChatImageInput(imageFiles, batch);
      if (!isStillBound()) return;
      if (imageError) problems.push(imageError);
    }
    if (isStillBound()) {
      // store 里的 addPending* 在超出上限时也会写错误，这里一并收拢，避免被覆盖丢失
      const storeError = useChatSessionStore.getState().imageImportError;
      if (storeError && storeError !== errorBefore) {
        problems.push(storeError);
      }
      setImageImportError(problems.length > 0 ? problems.join(' ') : null);
    }
  };

  /** 粘贴 / 目录拖放等纯图片入口也走同一个批次上下文，迟到错误不写进新会话 */
  const importImageOnly = async (
    input: ArrayLike<File> | DataTransferLike | null | undefined
  ): Promise<void> => {
    const batch = beginImportBatch();
    const errorBefore = useChatSessionStore.getState().imageImportError;
    const error = await processChatImageInput(input, batch);
    if (!isBatchBound(batch)) return;
    const storeError = useChatSessionStore.getState().imageImportError;
    const problems = [error, storeError && storeError !== errorBefore ? storeError : null].filter(
      (item): item is string => Boolean(item)
    );
    setImageImportError(problems.length > 0 ? problems.join(' ') : null);
  };

  const handleImageFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    void ingestAttachmentFiles(files);
  };

  const handleDocFileSelect = (e: React.ChangeEvent<HTMLInputElement>) => {
    const files = e.target.files ? Array.from(e.target.files) : [];
    e.target.value = '';
    if (files.length === 0) return;
    void ingestAttachmentFiles(files);
  };

  const handleChatDrop = (e: React.DragEvent<HTMLDivElement>) => {
    const dt = getDropData(e);
    if (!dt) return;

    const items = dt.items ? Array.from(dt.items) : [];
    const hasDirectory = items.some((item: any) => {
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      return Boolean(entry?.isDirectory);
    });
    if (hasDirectory) {
      void importImageOnly(dt);
      return;
    }

    const droppedFiles = dt.files ? Array.from(dt.files) : [];
    if (droppedFiles.length === 0) {
      void importImageOnly(dt);
      return;
    }

    void ingestAttachmentFiles(droppedFiles);
  };

  const handleInputPaste = (e: React.ClipboardEvent<HTMLInputElement>) => {
    const clipboard = e.clipboardData;
    if (!clipboard) return;
    const files = clipboard.files ? Array.from(clipboard.files) : [];
    const items = clipboard.items ? Array.from(clipboard.items) : [];
    const hasImage =
      files.some((f) => f.type.startsWith('image/')) ||
      items.some((item) => item.kind === 'file' && item.type.startsWith('image/'));
    if (!hasImage) return;
    e.preventDefault();
    void importImageOnly(clipboard);
  };

  const handleSend = () => {
    if (isPreparingImages || isParsingDocs) return;
    if (pendingImages.length > 0 && !currentModelSupportsImages) {
      void sendMessage();
      return;
    }
    if (draft.trim() || pendingImages.length > 0 || pendingTextAttachments.length > 0) {
      shouldAutoScrollRef.current = true;
    }
    void sendMessage();
  };

  const handleApprove = async (msgId: string) => {
    await approveToolCall(msgId);
  };

  const handleReject = (msgId: string) => {
    rejectToolCall(msgId);
  };

  const activeConfiguredModel = aiConfig.getActiveConfiguredModel();
  const availableModels: ConfiguredChatModel[] = (() => {
    const list = [...(aiConfig.configuredModels || [])];
    if (!list.some((item) => item.id === activeConfiguredModel.id)) {
      list.unshift(activeConfiguredModel);
    }
    return list;
  })();
  const activeModelId = activeConfiguredModel.id;
  const activeModelName = aiConfig.model || deepseekModel || 'deepseek-flash';
  const currentModelSupportsImages = doesModelSupportImages(activeConfiguredModel);
  const configuredVisionModel = availableModels.find((m) => doesModelSupportImages(m));
  const configuredToolModel = availableModels.find(
    (m) =>
      m.id !== activeModelId &&
      doesModelSupportTools(m) &&
      doesModelSupportTextAttachments(m) &&
      (pendingImages.length === 0 || doesModelSupportImages(m))
  );
  const showUnsupportedImageWarning =
    pendingImages.length > 0 && !currentModelSupportsImages && !imageImportError;

  const handleSelectModel = (entry: ConfiguredChatModel) => {
    if (isStreaming) return;
    aiConfig.selectConfiguredModel(entry.id, currentAuthUserId);
    setDeepseekModel(entry.model);
    if (doesModelSupportImages(entry) && imageImportError?.includes('不支持图片')) {
      setImageImportError(null);
    }
    if (
      modelCapabilityWarning &&
      ((modelCapabilityWarning.missing === 'tools' && doesModelSupportTools(entry)) ||
        (modelCapabilityWarning.missing === 'images' && doesModelSupportImages(entry)) ||
        (modelCapabilityWarning.missing === 'text_attachments' &&
          doesModelSupportTextAttachments(entry)))
    ) {
      setModelCapabilityWarning(null);
    }
    setModelMenuOpen(false);
  };

  const [search, setSearch] = useState('');
  const [searching, setSearching] = useState(false);
  const [menu, setMenu] = useState<{ x: number; y: number; title: string; id?: string; confirm?: boolean } | null>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const scope = JSON.stringify([currentSessionId, currentUser?.id]);
  const [previousScope, setPreviousScope] = useState(scope);
  if (previousScope !== scope) {
    setPreviousScope(scope);
    setMenu(null);
    setSearch('');
  }
  useEffect(() => {
    if (!menu) return;
    const close = () => setMenu(null);
    const outside = (e: Event) => { if (!menuRef.current?.contains(e.target as Node)) close(); };
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    document.addEventListener('pointerdown', outside, true);
    document.addEventListener('keydown', key);
    window.addEventListener('resize', close);
    document.addEventListener('scroll', outside, true);
    return () => {
      document.removeEventListener('pointerdown', outside, true);
      document.removeEventListener('keydown', key);
      window.removeEventListener('resize', close);
      document.removeEventListener('scroll', outside, true);
    };
  }, [menu]);

  const hasApiKey = Boolean(aiConfig.getApiKey(aiConfig.provider, aiConfig.baseUrl).trim());
  const hour = new Date().getHours();
  const greeting = hour < 6 || hour >= 18 ? "晚上" : hour < 12 ? "上午" : hour < 14 ? "中午" : "下午";
  const isInitialSeedOnly =
    messages.length === 0 || (messages.length === 1 && messages[0].id === 'msg-seed-1');
  const conversationTitle = getChatConversationTitle(messages);
  const conversationBusy = isStreaming || Boolean(processingCallId || processingOfficePlanId) || isParsingDocs || isPreparingImages;
  const showApprovalPanel = approvalDrawerOpen && pendingApprovals.length > 0;

  const insertPrompt = (text: string) => {
    setDraft(draft.trim() ? draft + '\n' + text : text);
    if (window.matchMedia?.('(max-width: 980px)').matches) setHistoryOpen(false);
    composerInputRef.current?.focus();
  };
  const showMenu = (e: React.MouseEvent, title: string, id?: string) => {
    e.preventDefault();
    if (conversationBusy) return;
    setMenu({ title, id, x: Math.max(8, Math.min(e.clientX, window.innerWidth - 240)),
      y: Math.max(8, Math.min(e.clientY, window.innerHeight - 142)) });
  };
  const matches = (title: string) => title.toLowerCase().includes(search.trim().toLowerCase());
  const filtered = savedConversations.filter(item => matches(getChatConversationTitle(item.messages, item.draft)));
  const showCurrent = !isInitialSeedOnly && matches(conversationTitle);

  return (
    <div className="ph-chat-shell" data-testid="chat-page">
      {historyOpen && (
        <aside className="ph-chat-history" id="chat-history" aria-label="对话历史">
          <div className="ph-chat-history-top">
            <div className="ph-task-tools">
              <LogoMark size={20} className="mr-1" />
              <button className="ph-chat-icon" type="button" aria-label="折叠任务栏" onClick={() => setHistoryOpen(false)}><PanelLeft size={16}/></button>
              <button className="ph-chat-icon" type="button" aria-label="搜索对话" onClick={() => { setSearching(!searching); setSearch(''); }}><Search size={16}/></button>
            </div>
            {searching && <input className="ph-task-search" autoFocus placeholder="搜索对话" value={search} onChange={e => setSearch(e.target.value)} />}
            <button
              type="button"
              data-testid="chat-new-session-btn"
              className="ph-chat-new"
              onClick={() => openConversation()}
              disabled={conversationBusy}
            >
              <CirclePlus size={16} strokeWidth={1.9} />
              <span>新建任务</span>
            </button>

            <button type="button" className="ph-chat-history-nav" onClick={() => navigate('/tasks')}>
              <FolderOpen size={16}/><span>待办与项目</span>
            </button>
            <button type="button" className="ph-chat-history-nav" onClick={() => navigate('/settings?section=modules')}>
              <LayoutGrid size={16}/><span>插件 · 模块</span>
            </button>
            <button type="button" className="ph-chat-history-nav" onClick={() => navigate('/automations')}>
              <Clock size={16}/><span>定时</span>
            </button>
            <button type="button" className="ph-chat-history-nav" disabled={conversationBusy}
              title="添加本机文档到当前对话" onClick={() => docInputRef.current?.click()}>
              <Files size={16}/><span>添加资料</span>
            </button>
            <button type="button" className="ph-chat-history-nav"
              onClick={() => insertPrompt('帮我设计一个响应式网站，先和我确认网站主题和使用场景。')}>
              <Globe size={16}/><span>网站</span>
            </button>
            <div className="ph-chat-history-section"><span>快捷提问</span></div>
            <button type="button" className="ph-chat-history-nav"
              onClick={() => insertPrompt('明天下午有什么安排？把紧急待办也考虑进去，帮我排一下优先顺序。')}>
              <CalendarDays size={16}/><span>安排明日优先顺序</span>
            </button>
            <button type="button" className="ph-chat-history-nav"
              onClick={() => insertPrompt('总结我最近 7 天的运动与睡眠情况')}>
              <HeartPulse size={16}/><span>一周运动与睡眠</span>
            </button>
          </div>

          <div className="ph-chat-history-section">
            <span>最近任务</span>
          </div>

          <nav aria-label="最近对话" className="ph-chat-history-list">
            {showCurrent && (
              <div role="button" tabIndex={0} onContextMenu={e => showMenu(e, conversationTitle)} className="ph-chat-history-row is-current" aria-current="true" title={conversationTitle}>
                <span className="ph-chat-history-title">{conversationTitle}</span>
                <span className="ph-chat-history-time">刚刚</span>
              </div>
            )}
            {filtered.map((item) => {
              const title = getChatConversationTitle(item.messages, item.draft);
              return (
                <button
                  key={item.id}
                  type="button"
                  className="ph-chat-history-row"
                  data-testid="chat-saved-session"
                  disabled={conversationBusy}
                  title={title + '\n' + new Date(item.updatedAt).toLocaleString('zh-CN')}
                  onContextMenu={e => showMenu(e, title, item.id)}
                  onClick={() => openConversation(item.id)}
                >
                  <span className="ph-chat-history-title">{title}</span>
                  <span className="ph-chat-history-time">{formatShortRelativeTime(item.updatedAt)}</span>
                </button>
              );
            })}
            {!showCurrent && !filtered.length && (
              <p className="ph-chat-history-empty">暂无历史对话</p>
            )}
          </nav>

          <SidebarResize panel="chat" />
        </aside>
      )}
      {menu && (
        <div ref={menuRef} className="ph-task-menu" role={menu.confirm ? 'alertdialog' : 'menu'}
          aria-label="删除对话" style={{ left: menu.x, top: menu.y }}>
          {menu.confirm ? <>
            <p className="truncate" title={menu.title}>删除「{menu.title}」？</p>
            <div className="flex justify-end gap-2">
              <button type="button" autoFocus onClick={() => setMenu(null)}>取消</button>
              <button type="button" className="danger" data-testid="chat-delete-confirm" disabled={conversationBusy}
                onClick={() => {
                  if (menu.id) useChatSessionStore.getState().deleteSavedConversation(menu.id);
                  else clearSession();
                  setMenu(null);
                }}>确认删除</button>
            </div>
          </> : <button type="button" className="danger" role="menuitem" autoFocus disabled={conversationBusy}
            onClick={() => setMenu({ ...menu, confirm: true })}><Trash2 size={15}/>删除对话</button>}
        </div>
      )}
      <div
        data-testid="chat-dropzone"
        onDragEnter={onDragEnter}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onDrop={handleChatDrop}
        className={`ph-chat-workspace ${
          isDragOver ? 'ring-2 ring-inset ring-primary/35 bg-primary/[0.02]' : ''
        }`}
      >
        {isDragOver && (
          <div
            data-testid="chat-drop-overlay"
            className="absolute inset-0 z-20 bg-primary/10 backdrop-blur-[1px] border-2 border-dashed border-primary m-3 rounded-xl flex flex-col items-center justify-center gap-2 pointer-events-none"
          >
            <ImagePlus className="w-8 h-8 text-primary" strokeWidth={1.75} />
            <p className="text-xs font-semibold text-primary">
              松开以添加文档或图片
            </p>
          </div>
        )}

        <header className="ph-chat-header" data-quiet={isInitialSeedOnly && historyOpen}>
          <div className="ph-chat-header-title">
            {!historyOpen && (
              <button type="button" className="ph-chat-icon" aria-label="展开对话列表" title="展开对话列表" aria-expanded={false} onClick={() => setHistoryOpen(true)}>
                <PanelLeft size={17} />
              </button>
            )}
            {!isInitialSeedOnly && <span className="truncate" title={conversationTitle}>{conversationTitle}</span>}
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {pendingApprovals.length > 0 && (
              <button
                type="button"
                data-testid="chat-approval-toggle"
                onClick={() => setApprovalDrawerOpen((prev) => !prev)}
                aria-expanded={showApprovalPanel}
                className={`h-7 px-2.5 whitespace-nowrap rounded-lg border text-xs font-medium inline-flex items-center gap-1.5 transition ${
                  showApprovalPanel
                    ? 'border-primary/40 bg-primary/10 text-primary'
                    : 'border-amber-300 bg-amber-50 text-amber-800 hover:bg-amber-100/80 dark:border-amber-500/35 dark:bg-amber-500/10 dark:text-amber-300'
                }`}
              >
                <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
                <span>待审批</span>
                <span
                  data-testid="chat-approval-count"
                  className="px-1.5 py-0.5 rounded-full bg-amber-600 text-white text-[10px] leading-none font-mono"
                >
                  {pendingApprovals.length}
                </span>
              </button>
            )}


            {!isInitialSeedOnly && (
              <button
                type="button"
                data-testid="chat-clear-session"
                onClick={clearSession}
                disabled={conversationBusy}
                title="清空并删除本机当前账号会话记录与草稿"
                aria-label="清空会话历史"
                className="ph-chat-icon"
              >
                <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
              </button>
            )}
          </div>
        </header>

        {localPersistError && (
          <div className="px-6 pt-3">
            <div
              data-testid="chat-persist-error"
              role="alert"
              className="max-w-[760px] mx-auto px-3.5 py-2 rounded-lg border border-amber-300 bg-amber-50 text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-300 text-xs flex items-center gap-2"
            >
              <AlertTriangle className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
              <span>{localPersistError}</span>
            </div>
          </div>
        )}

        <div className="ph-chat-body" data-empty={isInitialSeedOnly}>
          <div
            ref={messagesContainerRef}
            onScroll={handleMessagesScroll}
            data-testid="chat-messages-scroll"
            className="ph-chat-scroll"
          >
            <div className="ph-chat-column ph-chat-transcript">
              {isInitialSeedOnly ? (
                <div className="ph-chat-welcome">
                  <LogoMark size={62} />
                  <h1>{greeting}好呀，卡住的代码发来看看</h1>
                </div>
              ) : (
                messages.filter((message) => message.id !== 'msg-seed-1').map((msg) => (
                  <ChatMessageItem
                    key={msg.id}
                    msg={msg}
                    isReasoningExpanded={Boolean(expandedReasoning[msg.id])}
                    isCopied={copiedMessageId === msg.id}
                    processingCallId={processingCallId}
                    processingOfficePlanId={processingOfficePlanId}
                    showApprovalPanel={showApprovalPanel}
                    onToggleReasoning={(id) =>
                      setExpandedReasoning((prev) => ({
                        ...prev,
                        [id]: !prev[id],
                      }))
                    }
                    onNavigateSettings={() => navigate('/settings')}
                    onNavigateTasks={() => navigate('/tasks')}
                    onNavigateSchedule={() => navigate('/schedule')}
                    onOpenModelSelector={() => setModelMenuOpen(true)}
                    onUpdateToolParams={(id, params) => updateToolCallParams(id, params)}
                    onApproveTool={(id) => void handleApprove(id)}
                    onRejectTool={(id) => void handleReject(id)}
                    onStopComputerUse={(callId) => void handleStopComputerUse(callId)}
                    onOpenApprovalDrawer={() => setApprovalDrawerOpen(true)}
                    onCopyMessage={(id, content) => void handleCopyMessage(id, content)}
                    onUpdateOfficePreview={(id, updater) => updateOfficePreview(id, updater)}
                    onConfirmOfficePreview={(id) => void confirmOfficePreview(id)}
                    onRejectOfficePreview={(id) => rejectOfficePreview(id)}
                    onRetryOfficeBriefExport={(id) => void retryOfficeBriefExport(id)}
                    onUndoOfficePreview={(id) => void undoOfficePreview(id)}
                  />
                ))
              )}
            <div ref={messagesEndRef} aria-hidden="true" />
            </div>
          </div>

          <ChatComposerPanel
            inputRef={composerInputRef}
            localQueries={LOCAL_QUERIES}
            showUnsupportedImageWarning={showUnsupportedImageWarning}
            configuredVisionModel={configuredVisionModel ?? null}
            modelCapabilityWarning={modelCapabilityWarning}
            configuredToolModel={configuredToolModel ?? null}
            imageImportError={imageImportError}
            copyError={copyError}
            pendingImages={pendingImages}
            pendingDocs={pendingTextAttachments}
            draft={draft}
            hasApiKey={hasApiKey}
            isStreaming={isStreaming}
            isPreparingImages={isPreparingImages}
            isParsingDocs={isParsingDocs}
            modelMenuRef={modelMenuRef}
            modelMenuOpen={modelMenuOpen}
            activeModelId={activeModelId}
            activeModelName={activeModelName}
            activeProvider={activeConfiguredModel.provider}
            activeBaseUrl={activeConfiguredModel.baseUrl}
            availableModels={availableModels}
            imageInputRef={imageInputRef}
            docInputRef={docInputRef}
            hasEndpointKey={(provider, baseUrl) => Boolean(aiConfig.getApiKey(provider, baseUrl).trim())}
            onAskLocal={(query) => void askLocal(query)}
            onSelectModel={handleSelectModel}
            onOpenModelMenu={() => setModelMenuOpen(true)}
            onToggleModelMenu={() => {
              if (!isStreaming) {
                setModelMenuOpen((prev) => !prev);
              }
            }}
            onDismissErrors={() => {
              setImageImportError(null);
              setCopyError(null);
            }}
            onDismissCapabilityWarning={() => setModelCapabilityWarning(null)}
            onRemovePendingImage={removePendingImage}
            onRemovePendingDoc={removePendingTextAttachment}
            onChangeDraft={setDraft}
            onInputPaste={handleInputPaste}
            onSend={handleSend}
            onStop={handleStop}
            onOpenSettings={() => {
              setModelMenuOpen(false);
              navigate('/settings');
            }}
            onImageFileSelect={handleImageFileSelect}
            onDocFileSelect={handleDocFileSelect}
          />
        </div>
      </div>

      {/* Collapsible Right Approval Drawer */}
      {showApprovalPanel && (
        <ChatApprovalDrawer
          pendingApprovals={pendingApprovals}
          processingCallId={processingCallId}
          onClose={() => setApprovalDrawerOpen(false)}
          onUpdateToolParams={(msgId, params) => updateToolCallParams(msgId, params)}
          onApprove={(msgId) => void handleApprove(msgId)}
          onReject={(msgId) => handleReject(msgId)}
          onStopComputerUse={(callId) => void handleStopComputerUse(callId)}
        />
      )}
    </div>
  );
};
