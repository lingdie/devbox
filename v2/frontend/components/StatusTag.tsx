import React from 'react';
import { CircleHelp } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { cn } from '@labring/sealos-ui';
import type { DevboxReleaseStatusMapType, DevboxStatusMapType } from '@/types/devbox';

import { Tooltip, TooltipContent, TooltipTrigger } from '@labring/sealos-ui/tooltip';

interface StatusTagProps {
  status: DevboxStatusMapType | DevboxReleaseStatusMapType;
  className?: string;
  isShutdown?: boolean;
  isSSHGate?: boolean;
  tooltip?: string;
  tooltipIconClassName?: string;
  tooltipSize?: 'default' | 'sm';
}

const StatusTag = ({
  status,
  isShutdown = false,
  className,
  isSSHGate = false,
  tooltip,
  tooltipIconClassName,
  tooltipSize = 'default'
}: StatusTagProps) => {
  const label = status?.label;
  const t = useTranslations();
  const tooltipContentClassName =
    tooltipSize === 'sm'
      ? 'max-w-[280px] p-2.5 break-words whitespace-pre-wrap'
      : 'w-[380px] p-4 break-words whitespace-pre-wrap';
  const shutdownTooltip = isShutdown && !isSSHGate ? t('devbox_sshgate_stopped_notice') : undefined;
  const tooltipMessages = [tooltip, shutdownTooltip].filter(
    (message): message is string => Boolean(message)
  );

  return (
    <div className="flex flex-shrink-0 items-center">
      <div className={'guide-status-tag flex h-5 items-center gap-2'}>
        <div
          className="aspect-square h-2 w-2 rounded-[2px]"
          style={{ backgroundColor: status.dotColor }}
        />
        <div className="flex flex-col">
          <span className={cn('text-sm/5 font-medium text-zinc-900', className)}>{t(label)}</span>
        </div>
        {tooltipMessages.length > 0 && (
          <Tooltip>
            <TooltipTrigger asChild>
              <div className="flex cursor-pointer items-center">
                <CircleHelp className={cn('h-3 w-3 text-emerald-600', tooltipIconClassName)} />
              </div>
            </TooltipTrigger>
            <TooltipContent className={tooltipContentClassName} side="bottom">
              <div className="flex flex-col gap-2">
                {tooltipMessages.map((message, index) => (
                  <span key={index} className="text-xs/[16px] tracking-[0.048px] text-zinc-500">
                    {message}
                  </span>
                ))}
              </div>
            </TooltipContent>
          </Tooltip>
        )}
      </div>
    </div>
  );
};

export default StatusTag;
