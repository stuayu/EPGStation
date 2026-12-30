import type { ToruRankingItem } from '../model/api/toru/ToruTypes';
import type { ProgramDialogOpenOption } from '../model/state/guide/IGuideProgramDialogState';

export function buildRankingDialogOption(
    item: ToruRankingItem,
    selectedProgramId: number | null,
    findChannel: (channelId: number) => ProgramDialogOpenOption['channel'],
): ProgramDialogOpenOption;
