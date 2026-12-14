/** 为图片选择、粘贴和拖入入口统一识别文件类型。 */

export const SUPPORTED_IMAGE_EXTENSIONS = ['.png', '.jpg', '.jpeg', '.webp'] as const;
export const SUPPORTED_IMAGE_MIME_TYPES = new Set([
  'image/png',
  'image/jpeg',
  'image/jpg',
  'image/webp',
]);

export const DEFAULT_MAX_IMAGE_BYTES = 20 * 1024 * 1024;

export interface ImageInputFileLike {
  name: string;
  size: number;
  type: string;
}

export interface DataTransferItemLike {
  kind?: string;
  type?: string;
  webkitGetAsEntry?: () => { isDirectory?: boolean; isFile?: boolean } | null;
  getAsFile?: () => File | null;
}

export interface DataTransferLike {
  files?: ArrayLike<File> | null;
  items?: ArrayLike<DataTransferItemLike> | null;
}

export type ImageValidationFailureReason =
  | 'empty'
  | 'folder'
  | 'multiple'
  | 'unsupported_format'
  | 'too_large';

export type ImageSelectionValidationResult<T extends ImageInputFileLike = File> =
  | { ok: true; file: T }
  | { ok: false; error: string; reason: ImageValidationFailureReason };

export type MultiImageSelectionValidationResult<T extends ImageInputFileLike = File> =
  | { ok: true; files: T[] }
  | { ok: false; error: string; reason: ImageValidationFailureReason };

export interface ImageValidationOptions {
  subjectLabel?: string;
  actionVerb?: string;
  maxBytes?: number;
  maxCount?: number;
}

export interface PreparedImageFile {
  dataUrl: string;
  prepareMs: number;
  width?: number;
  height?: number;
  originalBytes: number;
  preparedBytes: number;
  compressed: boolean;
}

export interface PrepareImageOptions {
  maxWidth?: number;
  maxHeight?: number;
  compressOverBytes?: number;
  outputQuality?: number;
  subjectLabel?: string;
}

function getLowerExtension(fileName: string): string {
  const idx = fileName.lastIndexOf('.');
  if (idx === -1) return '';
  return fileName.slice(idx).toLowerCase();
}

/**
 * 校验单个图片文件是否满足 PNG / JPG / JPEG / WEBP 格式与体积要求
 */
export function validateImageFile<T extends ImageInputFileLike>(
  file: T | null | undefined,
  options?: ImageValidationOptions
): ImageSelectionValidationResult<T> {
  const subjectLabel = options?.subjectLabel ?? '图片';
  const maxBytes = options?.maxBytes ?? DEFAULT_MAX_IMAGE_BYTES;
  const maxMb = Math.round(maxBytes / (1024 * 1024));

  if (!file) {
    return {
      ok: false,
      error: `未检测到${subjectLabel}文件，请选择或拖入单张 PNG、JPG、JPEG 或 WEBP 图片`,
      reason: 'empty',
    };
  }

  const fileName = (file.name || '').trim();
  const mime = (file.type || '').trim().toLowerCase();
  const ext = getLowerExtension(fileName);
  const hasSupportedExt = (SUPPORTED_IMAGE_EXTENSIONS as readonly string[]).includes(ext);
  const hasSupportedMime = SUPPORTED_IMAGE_MIME_TYPES.has(mime);

  // Windows 资源管理器拖入文件夹通常无 MIME 且 size 为 0（或无有效图片扩展名）
  if (file.size === 0 && !mime) {
    return {
      ok: false,
      error: `暂不支持拖入文件夹或空文件，请上传单张 PNG、JPG、JPEG 或 WEBP ${subjectLabel}`,
      reason: 'folder',
    };
  }

  if (mime && !hasSupportedMime) {
    return {
      ok: false,
      error: `不支持的文件格式 (${fileName || mime})，仅支持 PNG、JPG、JPEG、WEBP 图片`,
      reason: 'unsupported_format',
    };
  }

  if (!mime && !hasSupportedExt) {
    return {
      ok: false,
      error: `不支持的文件格式 (${fileName || '未知文件'})，仅支持 PNG、JPG、JPEG、WEBP 图片`,
      reason: 'unsupported_format',
    };
  }

  if (mime && !hasSupportedExt && !hasSupportedMime) {
    return {
      ok: false,
      error: `不支持的文件格式 (${fileName})，仅支持 PNG、JPG、JPEG、WEBP 图片`,
      reason: 'unsupported_format',
    };
  }

  if (file.size > maxBytes) {
    return {
      ok: false,
      error: `图片体积过大 (${(file.size / 1024 / 1024).toFixed(1)} MB)，请压缩到 ${maxMb} MB 以内`,
      reason: 'too_large',
    };
  }

  return { ok: true, file };
}

/**
 * 统一解析点击选择、粘贴或拖拽放入的 1~N 张图片输入
 */
export function validateSelectedOrDroppedImageFiles(
  input: ArrayLike<File> | DataTransferLike | null | undefined,
  options?: ImageValidationOptions
): MultiImageSelectionValidationResult<File> {
  const subjectLabel = options?.subjectLabel ?? '图片';
  const actionVerb = options?.actionVerb ?? '导入';
  const maxCount = Math.max(1, options?.maxCount ?? 1);

  if (!input) {
    return {
      ok: false,
      error: `未检测到${subjectLabel}文件，请选择或拖入 PNG、JPG、JPEG 或 WEBP 图片`,
      reason: 'empty',
    };
  }

  const isTransfer = 'files' in input || 'items' in input;
  const items = isTransfer ? (input as DataTransferLike).items : null;
  if (items && items.length > 0) {
    // 统计 items 中非字符串拖拽项（排除系统拖拽纯文本元数据）
    let fileItemCount = 0;
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const entry = typeof item?.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry?.isDirectory) {
        return {
          ok: false,
          error: `暂不支持拖入文件夹，请拖拽 PNG、JPG、JPEG 或 WEBP ${subjectLabel}`,
          reason: 'folder',
        };
      }
      if (item?.kind && item.kind !== 'file') {
        if (items.length === 1) {
          return {
            ok: false,
            error: '仅支持上传本地图片文件 (PNG、JPG、JPEG、WEBP)',
            reason: 'unsupported_format',
          };
        }
        continue;
      }
      fileItemCount += 1;
    }

    if (fileItemCount > maxCount) {
      return {
        ok: false,
        error:
          maxCount === 1
            ? `一次仅支持${actionVerb} 1 张${subjectLabel}，请勿同时选择或拖入多个文件`
            : `一次最多支持${actionVerb} ${maxCount} 张${subjectLabel}`,
        reason: 'multiple',
      };
    }
  }

  const fileList: ArrayLike<File> | null | undefined = isTransfer
    ? (input as DataTransferLike).files
    : (input as ArrayLike<File>);

  const collectedFiles: File[] = [];
  if (fileList && fileList.length > 0) {
    for (let i = 0; i < fileList.length; i++) {
      const f = fileList[i];
      if (f) collectedFiles.push(f);
    }
  } else if (items && items.length > 0) {
    for (let i = 0; i < items.length; i++) {
      const f = typeof items[i]?.getAsFile === 'function' ? items[i].getAsFile?.() ?? null : null;
      if (f) collectedFiles.push(f);
    }
  }

  if (collectedFiles.length === 0) {
    return {
      ok: false,
      error: `未检测到有效的图片文件，请选择或拖入 PNG、JPG、JPEG 或 WEBP 图片`,
      reason: 'empty',
    };
  }

  if (collectedFiles.length > maxCount) {
    return {
      ok: false,
      error:
        maxCount === 1
          ? `一次仅支持${actionVerb} 1 张${subjectLabel}，请勿同时选择或拖入多张图片`
          : `一次最多支持${actionVerb} ${maxCount} 张${subjectLabel}`,
      reason: 'multiple',
    };
  }

  for (const file of collectedFiles) {
    const check = validateImageFile(file, options);
    if (!check.ok) {
      const failed = check as { ok: false; error: string; reason: ImageValidationFailureReason };
      return { ok: false, error: failed.error, reason: failed.reason };
    }
  }

  return { ok: true, files: collectedFiles };
}

/**
 * 校验单张图片输入（文件选择与拖拽严格共用）
 */
export function validateSelectedOrDroppedImageFile(
  input: ArrayLike<File> | DataTransferLike | null | undefined,
  options?: ImageValidationOptions
): ImageSelectionValidationResult<File> {
  const res = validateSelectedOrDroppedImageFiles(input, {
    ...options,
    maxCount: 1,
  });
  if (!res.ok) {
    const failed = res as { ok: false; error: string; reason: ImageValidationFailureReason };
    return { ok: false, error: failed.error, reason: failed.reason };
  }
  return { ok: true, file: res.files[0] };
}

function readBlobAsDataUrl(blob: Blob, subjectLabel: string): Promise<string> {
  if (typeof FileReader !== 'undefined') {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || ''));
      reader.onerror = () => reject(new Error(`读取${subjectLabel}文件失败`));
      reader.readAsDataURL(blob);
    });
  }
  // 无 FileReader 环境兜底（如 Node 单元测试）
  return blob.arrayBuffer().then((buf) => {
    const bytes = new Uint8Array(buf);
    let binary = '';
    for (let i = 0; i < bytes.byteLength; i++) {
      binary += String.fromCharCode(bytes[i]);
    }
    const base64 = typeof btoa === 'function' ? btoa(binary) : '';
    const mime = blob.type || 'image/png';
    return `data:${mime};base64,${base64}`;
  });
}

/**
 * 读取并按阈值自适应压缩图片为 data:image/... URL；小图保留原像素清晰度
 */
export async function prepareImageFile(
  file: Blob,
  options?: PrepareImageOptions
): Promise<PreparedImageFile> {
  const start = Date.now();
  const subjectLabel = options?.subjectLabel ?? '图片';
  const rawDataUrl = await readBlobAsDataUrl(file, subjectLabel);
  const originalBytes = file.size;

  const maxWidth = options?.maxWidth ?? 1600;
  const maxHeight = options?.maxHeight ?? 3200;
  const compressOverBytes = options?.compressOverBytes ?? 1.5 * 1024 * 1024;
  const outputQuality = options?.outputQuality ?? 0.88;

  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return {
      dataUrl: rawDataUrl,
      prepareMs: Date.now() - start,
      originalBytes,
      preparedBytes: originalBytes,
      compressed: false,
    };
  }

  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解码图片像素内容，请确认图片未损坏'));
      el.src = rawDataUrl;
    });

    const width = img.naturalWidth || img.width;
    const height = img.naturalHeight || img.height;
    const needsResize = width > maxWidth || height > maxHeight;
    const needsCompress = originalBytes > compressOverBytes;

    if (!needsResize && !needsCompress) {
      return {
        dataUrl: rawDataUrl,
        prepareMs: Date.now() - start,
        width,
        height,
        originalBytes,
        preparedBytes: originalBytes,
        compressed: false,
      };
    }

    const scale = needsResize ? Math.min(maxWidth / width, maxHeight / height, 1) : 1;
    const targetW = Math.max(1, Math.round(width * scale));
    const targetH = Math.max(1, Math.round(height * scale));
    const canvas = document.createElement('canvas');
    canvas.width = targetW;
    canvas.height = targetH;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      return {
        dataUrl: rawDataUrl,
        prepareMs: Date.now() - start,
        width,
        height,
        originalBytes,
        preparedBytes: originalBytes,
        compressed: false,
      };
    }

    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, targetW, targetH);
    ctx.drawImage(img, 0, 0, targetW, targetH);
    const compressedUrl = canvas.toDataURL('image/jpeg', outputQuality);
    const preparedBytes = Math.round(((compressedUrl.split(',')[1] || '').length * 3) / 4);

    const finalDataUrl = compressedUrl.length < rawDataUrl.length ? compressedUrl : rawDataUrl;
    return {
      dataUrl: finalDataUrl,
      prepareMs: Date.now() - start,
      width: targetW,
      height: targetH,
      originalBytes,
      preparedBytes: finalDataUrl === compressedUrl ? preparedBytes : originalBytes,
      compressed: finalDataUrl === compressedUrl,
    };
  } catch {
    return {
      dataUrl: rawDataUrl,
      prepareMs: Date.now() - start,
      originalBytes,
      preparedBytes: originalBytes,
      compressed: false,
    };
  }
}
