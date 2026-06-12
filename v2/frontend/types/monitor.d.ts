export type MonitorDataResult = {
  name: string;
  xData: number[];
  yData: string[];
};

export type MonitorQueryKey = {
  cpu: string;
  memory: string;
  disk: string;
  average_memory: string;
  average_cpu: string;
};

export type RWStorageSource = 'live' | 'retained' | 'unavailable';

export type RWStorageData = {
  available: boolean;
  source: RWStorageSource;
  percent?: number;
  ratio?: number;
  usedBytes?: number;
  limitBytes?: number;
  collectActive?: boolean;
  lastCollectAt?: number;
  history?: MonitorDataResult;
};
