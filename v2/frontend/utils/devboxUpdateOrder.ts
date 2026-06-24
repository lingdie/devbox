import type { YamlKindEnum } from '@/constants/devbox';
import type { DevboxPatchPropsType } from '@/types/devbox';

type DevboxPatchAction = DevboxPatchPropsType[number];
type DevboxCreateAction = Extract<DevboxPatchAction, { type: 'create' }>;

const PRE_PATCH_CREATE_KINDS = new Set<`${YamlKindEnum}`>([
  'PersistentVolumeClaim',
  'ConfigMap'
]);

const isPrePatchCreateAction = (item: DevboxCreateAction) =>
  PRE_PATCH_CREATE_KINDS.has(item.kind);

export const splitCreateActionsByPatchDependency = (patch: DevboxPatchPropsType) => {
  const prePatchCreateActions: DevboxCreateAction[] = [];
  const postPatchCreateActions: DevboxCreateAction[] = [];

  patch.forEach((item) => {
    if (item.type !== 'create') {
      return;
    }

    if (isPrePatchCreateAction(item)) {
      prePatchCreateActions.push(item);
      return;
    }

    postPatchCreateActions.push(item);
  });

  return {
    prePatchCreateActions,
    postPatchCreateActions
  };
};
