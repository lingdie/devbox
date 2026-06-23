'use client';

import * as React from 'react';

import { cn } from '@labring/sealos-ui';
import { DialogContent } from '@labring/sealos-ui/dialog';

const centeredDialogAnimationClassName =
  'data-[state=closed]:slide-out-to-left-1/2 data-[state=closed]:slide-out-to-top-1/2 data-[state=open]:slide-in-from-left-1/2 data-[state=open]:slide-in-from-top-1/2';

export function CenteredDialogContent({
  className,
  ...props
}: React.ComponentProps<typeof DialogContent>) {
  return (
    <DialogContent className={cn(centeredDialogAnimationClassName, className)} {...props} />
  );
}
