import { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { jsonRes } from '@/services/backend/response';
import { rawMonitorFetch } from '@/services/monitorFetch';
import type { MonitorDataResult, RWStorageData } from '@/types/monitor';
import type { QueryResponse } from '@labring/sealos-metrics-sdk';

const METRICS = {
  ratio: 'devbox_rw_storage_usage_ratio',
  used: 'devbox_rw_storage_used_bytes',
  limit: 'devbox_rw_storage_limit_bytes',
  collectActive: 'devbox_rw_storage_collect_active',
  lastCollectAt: 'devbox_rw_storage_last_collect_timestamp_seconds'
} as const;

const escapePromLabelValue = (value: string) =>
  value.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n');

const buildLabels = (namespace: string, devboxName: string) =>
  `namespace="${escapePromLabelValue(namespace)}",devbox="${escapePromLabelValue(devboxName)}"`;

const buildAvgQuery = (metric: string, labels: string) => `avg(${metric}{${labels}})`;

const parseInstantValue = (data: QueryResponse) => {
  const result = data.data.result[0];
  const rawValue = result?.value?.[1] || result?.values?.[result.values.length - 1]?.[1];
  const value = rawValue === undefined ? undefined : Number(rawValue);

  return Number.isFinite(value) ? value : undefined;
};

const clampPercent = (percent: number) => Math.min(100, Math.max(0, percent));

const ratioToPercent = (ratio?: number) =>
  ratio === undefined || !Number.isFinite(ratio) ? undefined : clampPercent(ratio * 100);

const adaptHistory = (data: QueryResponse): MonitorDataResult | undefined => {
  const result = data.data.result[0];
  const values = result?.values || [];

  if (!values.length) return undefined;

  return {
    name: 'rwStorage',
    xData: values.map((value) => value[0]),
    yData: values.map((value) => ratioToPercent(Number(value[1]))?.toFixed(2) || '0')
  };
};

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const headerList = req.headers;
    const { searchParams } = req.nextUrl;
    const devboxName = searchParams.get('devboxName') || '';
    const start = searchParams.get('start');
    const end = searchParams.get('end');
    const step = searchParams.get('step') || '2m';
    const startTime = start ? Number(start) : undefined;
    const endTime = end ? Number(end) : undefined;

    if (!devboxName) {
      return jsonRes({
        code: 400,
        error: 'devboxName is required'
      });
    }

    const kubeconfig = await authSession(headerList);
    const { namespace } = await getK8s({ kubeconfig });
    const labels = buildLabels(namespace, devboxName);

    const [ratioData, usedData, limitData, collectActiveData, lastCollectAtData] =
      await Promise.all([
        rawMonitorFetch(
          {
            namespace,
            query: buildAvgQuery(METRICS.ratio, labels),
            injectNamespace: false
          },
          kubeconfig
        ),
        rawMonitorFetch(
          {
            namespace,
            query: buildAvgQuery(METRICS.used, labels),
            injectNamespace: false
          },
          kubeconfig
        ),
        rawMonitorFetch(
          {
            namespace,
            query: buildAvgQuery(METRICS.limit, labels),
            injectNamespace: false
          },
          kubeconfig
        ),
        rawMonitorFetch(
          {
            namespace,
            query: buildAvgQuery(METRICS.collectActive, labels),
            injectNamespace: false
          },
          kubeconfig
        ),
        rawMonitorFetch(
          {
            namespace,
            query: buildAvgQuery(METRICS.lastCollectAt, labels),
            injectNamespace: false
          },
          kubeconfig
        )
      ]);

    const usedBytes = parseInstantValue(usedData);
    const limitBytes = parseInstantValue(limitData);
    const computedRatio =
      usedBytes !== undefined && limitBytes !== undefined && limitBytes > 0
        ? usedBytes / limitBytes
        : undefined;
    const ratio = parseInstantValue(ratioData) ?? computedRatio;
    const collectActiveValue = parseInstantValue(collectActiveData);
    const collectActive =
      collectActiveValue === undefined ? undefined : collectActiveValue >= 0.5;
    const lastCollectAt = parseInstantValue(lastCollectAtData);
    const available = ratio !== undefined || usedBytes !== undefined;

    const hasRange =
      startTime !== undefined &&
      endTime !== undefined &&
      Number.isFinite(startTime) &&
      Number.isFinite(endTime) &&
      startTime < endTime;
    const history = hasRange
      ? await rawMonitorFetch(
          {
            namespace,
            query: buildAvgQuery(METRICS.ratio, labels),
            injectNamespace: false,
            range: {
              start: Math.floor(startTime / 1000),
              end: Math.floor(endTime / 1000),
              step
            }
          },
          kubeconfig
        ).then(adaptHistory)
      : undefined;

    const data: RWStorageData = {
      available,
      source: !available ? 'unavailable' : collectActive === true ? 'live' : 'retained',
      percent: ratioToPercent(ratio),
      ratio,
      usedBytes,
      limitBytes,
      collectActive,
      lastCollectAt,
      history
    };

    return jsonRes({
      code: 200,
      data
    });
  } catch (error) {
    console.log(error);
    return jsonRes({
      code: 500,
      error
    });
  }
}
