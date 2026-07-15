import { memo } from 'react';
import { type CellContext } from '@tanstack/react-table';
import { useTranslations } from 'next-intl';

import { DevboxListItemTypeV2 } from '@/types/devbox';
import { DevboxStatusEnum } from '@/constants/devbox';
import DevboxStatusTag from '@/components/StatusTag';
import { isDevboxStorageNearLimit } from '@/utils/devboxDiagnostics';

const StatusCell = ({ row }: CellContext<DevboxListItemTypeV2, unknown>) => {
  const t = useTranslations();
  const item = row.original;
  const storageDiagnosticTooltip = item.storageDiagnostic
    ? [t(item.storageDiagnostic.messageKey), item.storageDiagnostic.message]
        .filter(Boolean)
        .join('\n')
    : undefined;
  const showStorageNearLimitTooltip =
    item.status.value === DevboxStatusEnum.Running &&
    isDevboxStorageNearLimit(item.rwStorage?.percent);
  const tooltip =
    storageDiagnosticTooltip ||
    (item.isCommitting ? t('release_pending_tip') : undefined) ||
    (showStorageNearLimitTooltip ? t('devbox_storage_near_limit_detail_warning') : undefined);
  const useStorageNearLimitStyle = !storageDiagnosticTooltip && showStorageNearLimitTooltip;

  return (
    <DevboxStatusTag
      status={item.status}
      isSSHGate={item.networkType === 'SSHGate'}
      isShutdown={item.status.value === DevboxStatusEnum.Shutdown}
      tooltip={tooltip}
      tooltipIconClassName={useStorageNearLimitStyle ? 'text-red-500' : undefined}
      tooltipSize={useStorageNearLimitStyle ? 'sm' : 'default'}
    />
  );
};

export const Status = memo<CellContext<DevboxListItemTypeV2, unknown>>(
  StatusCell,
  (prev, next) =>
    prev.row.original.status.value === next.row.original.status.value &&
    prev.row.original.isCommitting === next.row.original.isCommitting &&
    prev.row.original.networkType === next.row.original.networkType &&
    prev.row.original.rwStorage?.percent === next.row.original.rwStorage?.percent &&
    prev.row.original.storageDiagnostic?.reason === next.row.original.storageDiagnostic?.reason &&
    prev.row.original.storageDiagnostic?.message === next.row.original.storageDiagnostic?.message
);

Status.displayName = 'Status';
