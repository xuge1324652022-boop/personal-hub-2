/** 供游戏库与概览共用补录、分类、排除和恢复操作。 */

import type { ReactNode } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import type { GamingEntryRecord } from '../gamingRepository';
import type { GameCategory } from '../playtimeStats';

interface ClassificationProps {
  entry: GamingEntryRecord;
  isSaving: boolean;
  onUpdateClassification: (gameId: string, category: GameCategory, excluded: boolean) => void;
}

interface GameCategoryButtonProps extends ClassificationProps {
  category: GameCategory;
  className: string;
  testId?: string;
  children: ReactNode;
}

export function GameCategoryButton({
  entry, category, isSaving, onUpdateClassification, className, testId, children,
}: GameCategoryButtonProps) {
  return (
    <button
      type="button"
      data-testid={testId}
      disabled={isSaving}
      onClick={() => onUpdateClassification(entry.gameId, category, entry.excluded)}
      className={className}
    >
      {children}
    </button>
  );
}

interface GameEntryActionsProps extends ClassificationProps {
  onBackfill: (entry: GamingEntryRecord) => void;
  variant: 'library' | 'overview';
}

export function GameEntryActions({
  entry, isSaving, onBackfill, onUpdateClassification, variant,
}: GameEntryActionsProps) {
  const inLibrary = variant === 'library';
  const buttonBase = 'h-7 border border-border bg-card text-[11px] transition';
  const buttonLayout = inLibrary
    ? 'px-2 rounded-md'
    : 'px-2.5 rounded-full disabled:opacity-50 apple-pressable';
  const backfillStyle = inLibrary ? '' : 'font-medium text-foreground';
  const excludeStyle = inLibrary ? '' : 'hover:bg-surface-subtle';
  const ExcludeIcon = entry.excluded ? Eye : EyeOff;

  return (
    <>
      <button
        type="button"
        disabled={isSaving}
        onClick={() => onBackfill(entry)}
        className={`${buttonBase} ${buttonLayout} hover:bg-surface-subtle ${backfillStyle}`}
      >
        {inLibrary ? '+ 补录时长' : '+ 补录'}
      </button>
      {inLibrary && (
        <GameCategoryButton
          entry={entry}
          category={entry.category === 'software' ? 'game' : 'software'}
          isSaving={isSaving}
          onUpdateClassification={onUpdateClassification}
          className={`${buttonBase} ${buttonLayout} hover:bg-surface-subtle`}
        >
          {entry.category === 'software' ? '改为游戏' : '标为软件'}
        </GameCategoryButton>
      )}
      <button
        type="button"
        data-testid={inLibrary ? undefined : `gaming-toggle-exclude-${entry.gameId}`}
        disabled={isSaving}
        onClick={() => onUpdateClassification(entry.gameId, entry.category, !entry.excluded)}
        title={inLibrary ? undefined : (entry.excluded ? '恢复计入默认统计' : '从默认统计中排除')}
        className={`${buttonBase} ${buttonLayout} text-muted-foreground hover:text-foreground inline-flex items-center gap-1 ${excludeStyle}`}
      >
        <ExcludeIcon className="w-3 h-3" />
        <span>{entry.excluded ? '恢复' : '排除'}</span>
      </button>
    </>
  );
}
