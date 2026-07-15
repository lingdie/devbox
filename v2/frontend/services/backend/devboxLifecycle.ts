export const DEVBOX_COMMIT_IN_PROGRESS_MESSAGE = 'devbox_commit_in_progress';
export const DEVBOX_COMMIT_IN_PROGRESS_API_MESSAGE =
  'DevBox is committing an image. Wait for it to finish before changing lifecycle state.';

type CommitRecord = {
  commitStatus?: string;
};

type DevboxLike = {
  status?: {
    contentID?: string;
    commitRecords?: Record<string, CommitRecord | undefined> | Array<Record<string, CommitRecord>>;
  };
};

const isDevboxLike = (value: unknown): value is DevboxLike =>
  typeof value === 'object' && value !== null;

const getCurrentCommitRecord = (devbox: unknown) => {
  if (!isDevboxLike(devbox)) {
    return undefined;
  }

  const contentID = devbox?.status?.contentID;
  const commitRecords = devbox?.status?.commitRecords;

  if (!contentID || !commitRecords) {
    return undefined;
  }

  if (Array.isArray(commitRecords)) {
    return commitRecords.find((record) => record && contentID in record)?.[contentID];
  }

  return commitRecords[contentID];
};

export const getCurrentCommitStatus = (devbox: unknown) =>
  getCurrentCommitRecord(devbox)?.commitStatus;

export const isDevboxCommitInProgress = (devbox: unknown) =>
  getCurrentCommitStatus(devbox) === 'Committing';

export const isDevboxStateChangeBlockedByCommitError = (error: any) => {
  const message = [error?.body?.message, error?.message, error?.response?.body?.message]
    .filter((item): item is string => typeof item === 'string')
    .join(' ');

  return (
    message.includes('self.spec.state == oldSelf.spec.state') &&
    message.includes("commitStatus != 'Committing'")
  );
};
