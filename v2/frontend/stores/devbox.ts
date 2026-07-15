import { create } from 'zustand';
import { devtools } from 'zustand/middleware';
import { immer } from 'zustand/middleware/immer';

import {
  getDevboxByName,
  getDevboxMonitorData,
  getDevboxRWStorageData,
  getDevboxPodsByDevboxName,
  getDevboxVersionList,
  getMyDevboxList,
  getSSHConnectionInfo
} from '@/api/devbox';
import type {
  DevboxDetailType,
  DevboxDetailTypeV2,
  DevboxListItemTypeV2,
  DevboxVersionListItemType
} from '@/types/devbox';
import type { RWStorageData } from '@/types/monitor';

type State = {
  devboxList: DevboxListItemTypeV2[];
  requestCache: Map<string, Promise<any>>;
  setDevboxList: () => Promise<DevboxListItemTypeV2[]>;
  loadAvgMonitorData: (devboxName: string) => Promise<void>;
  devboxVersionList: DevboxVersionListItemType[];
  startedTemplate?: {
    uid: string;
    iconId: string | null;
    name: string;
    templateUid?: string;
    description?: string | null;
  };
  setStartedTemplate: (
    template:
      | {
          uid: string;
          iconId: string | null;
          name: string;
          templateUid?: string;
          description?: string | null;
        }
      | undefined
  ) => void;
  setDevboxVersionList: (
    devboxName: string,
    devboxUid: string
  ) => Promise<DevboxVersionListItemType[]>;
  devboxDetail?: DevboxDetailTypeV2;
  setDevboxDetail: (
    devboxName: string,
    sealosDomain: string,
    mock?: boolean
  ) => Promise<DevboxDetailTypeV2>;
  intervalLoadPods: (devboxName: string, updateDetail: boolean) => Promise<any>;
  loadDetailMonitorData: (devboxName: string, start?: number, end?: number) => Promise<any>;
  loadRWStorageData: (devboxName: string, start?: number, end?: number) => Promise<RWStorageData>;
};

export const useDevboxStore = create<State>()(
  devtools(
    immer((set) => ({
      devboxList: [],
      requestCache: new Map(),
      setDevboxList: async () => {
        const res = await getMyDevboxList();
        set((state) => {
          const oldDevboxMap = new Map(state.devboxList.map((item) => [item.id, item]));

          state.devboxList = res.map((newDevbox) => {
            const oldDevbox = oldDevboxMap.get(newDevbox.id);
            return {
              ...newDevbox,
              usedCpu: oldDevbox?.usedCpu,
              usedMemory: oldDevbox?.usedMemory,
              usedStorage: oldDevbox?.usedStorage,
              rwStorage: oldDevbox?.rwStorage
            };
          });
        });
        return res;
      },
      loadAvgMonitorData: async (devboxName) => {
        const pods = await getDevboxPodsByDevboxName(devboxName);
        const queryName = pods.length > 0 ? pods[0].podName : devboxName;

        const [averageCpuData, averageMemoryData] = await Promise.all([
          getDevboxMonitorData({
            queryKey: 'average_cpu',
            queryName: queryName,
            step: '2m'
          }),
          getDevboxMonitorData({
            queryKey: 'average_memory',
            queryName: queryName,
            step: '2m'
          })
        ]);
        set((state) => {
          const targetIndex = state.devboxList.findIndex((item) => item.name === devboxName);
          if (targetIndex !== -1) {
            const item = state.devboxList[targetIndex];
            if (averageCpuData[0]) {
              item.usedCpu = averageCpuData[0];
            }
            if (averageMemoryData[0]) {
              item.usedMemory = averageMemoryData[0];
            }
          }
        });
      },
      devboxVersionList: [],
      setDevboxVersionList: async (devboxName, devboxUid) => {
        const res = await getDevboxVersionList(devboxName, devboxUid);

        set((state) => {
          state.devboxVersionList = res;
        });
        return res;
      },
      setStartedTemplate(templateRepository) {
        set((state) => {
          if (!templateRepository) state.startedTemplate = undefined;
          else
            state.startedTemplate = {
              uid: templateRepository.uid,
              iconId: templateRepository.iconId,
              name: templateRepository.name,
              templateUid: templateRepository.templateUid,
              description: templateRepository.description
            };
        });
      },
      startedTemplate: undefined,
      devboxDetail: undefined,
      setDevboxDetail: async (devboxName: string, sealosDomain: string, mock?: boolean) => {
        const detail = await getDevboxByName(devboxName, mock);
        if (mock) {
          set((state) => {
            state.devboxDetail = detail;
          });
        }

        // SSH configuration should be obtained regardless of whether it is running on or not
        try {
          const { base64PrivateKey, userName, token } = await getSSHConnectionInfo({
            devboxName: detail.name
          });

          const sshPrivateKey = Buffer.from(base64PrivateKey, 'base64').toString('utf-8');
          const sshConfig = {
            sshUser: userName,
            sshDomain: sealosDomain,
            sshPort: detail.sshPort,
            sshPrivateKey,
            token
          };

          detail.sshConfig = sshConfig as DevboxDetailType['sshConfig'];
        } catch (error) {
          console.warn(`Failed to load SSH info for devbox ${detail.name}:`, error);
        }

        if (detail.status.value !== 'Running') {
          set((state) => {
            state.devboxDetail = detail;
          });
          return detail;
        }
        const pods = await getDevboxPodsByDevboxName(devboxName).catch(() => []);

        // add upTime by Pod
        if (pods.length > 0) {
          detail.upTime = pods[0].upTime;
        }

        set((state) => {
          state.devboxDetail = detail;
        });

        return detail;
      },
      intervalLoadPods: async (devboxName, updateDetail) => {
        if (!devboxName) return Promise.reject('devbox name is empty');

        const res = await getMyDevboxList();
        const currentDevbox = res.find((item: DevboxListItemTypeV2) => item.name === devboxName);
        const sshPort = currentDevbox?.sshPort;
        const status = currentDevbox?.status;
        const statusPhase = currentDevbox?.statusPhase;
        const isCommitting = !!currentDevbox?.isCommitting;

        if (!status) return Promise.reject('devbox status is empty');

        const isPause = status.value === 'Stopped' || status.value === 'Shutdown';

        set((state) => {
          if (state?.devboxDetail?.name === devboxName && updateDetail) {
            state.devboxDetail.status = status;
            if (statusPhase) {
              state.devboxDetail.statusPhase = statusPhase;
            }
            state.devboxDetail.isCommitting = isCommitting;
            state.devboxDetail.isPause = isPause;
            if (state.devboxDetail.sshConfig && sshPort) {
              state.devboxDetail.sshConfig.sshPort = sshPort;
            }
          }
          const targetIndex = state.devboxList.findIndex((item) => item.name === devboxName);
          if (targetIndex !== -1) {
            state.devboxList[targetIndex].status = status;
            if (statusPhase) {
              state.devboxList[targetIndex].statusPhase = statusPhase;
            }
            state.devboxList[targetIndex].isCommitting = isCommitting;
          }
        });
        return 'success';
      },
      loadDetailMonitorData: async (devboxName, start, end) => {
        const pods = await getDevboxPodsByDevboxName(devboxName);

        const queryName = pods.length > 0 ? pods[0].podName : devboxName;

        const [averageCpuData, averageMemoryData] = await Promise.all([
          getDevboxMonitorData({
            queryKey: 'average_cpu',
            queryName: queryName,
            step: '2m',
            start,
            end
          }),
          getDevboxMonitorData({
            queryKey: 'average_memory',
            queryName: queryName,
            step: '2m',
            start,
            end
          })
        ]);

        set((state) => {
          if (state?.devboxDetail?.name === devboxName && state.devboxDetail?.isPause !== true) {
            state.devboxDetail.usedCpu = averageCpuData[0]
              ? averageCpuData[0]
              : {
                  xData: new Array(30).fill(0),
                  yData: new Array(30).fill('0'),
                  name: ''
                };
            state.devboxDetail.usedMemory = averageMemoryData[0]
              ? averageMemoryData[0]
              : {
                  xData: new Array(30).fill(0),
                  yData: new Array(30).fill('0'),
                  name: ''
                };
          }
        });
        return 'success';
      },
      loadRWStorageData: async (devboxName, start, end) => {
        const rwStorage = await getDevboxRWStorageData({
          devboxName,
          step: '2m',
          start,
          end
        });

        set((state) => {
          if (state?.devboxDetail?.name === devboxName) {
            state.devboxDetail.rwStorage = rwStorage;
            if (rwStorage.history) {
              state.devboxDetail.usedStorage = rwStorage.history;
            }
          }

          const targetIndex = state.devboxList.findIndex((item) => item.name === devboxName);
          if (targetIndex !== -1) {
            const item = state.devboxList[targetIndex];
            item.rwStorage = rwStorage;
            if (rwStorage.history) {
              item.usedStorage = rwStorage.history;
            }
          }
        });
        return rwStorage;
      }
    }))
  )
);
