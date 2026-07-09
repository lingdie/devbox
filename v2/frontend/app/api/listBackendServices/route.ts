import { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { jsonRes } from '@/services/backend/response';
import type { DevboxBackendServiceItemType } from '@/types/devbox';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const { k8sCore, namespace } = await getK8s({
      kubeconfig: await authSession(req.headers)
    });

    const { body } = await k8sCore.listNamespacedService(namespace);
    const data: DevboxBackendServiceItemType[] = (body.items || [])
      .map((service) => ({
        name: service.metadata?.name || '',
        ports:
          service.spec?.ports
            ?.map((port) => ({
              name: port.name,
              port: Number(port.port),
              protocol: port.protocol
            }))
            .filter((port) => Number.isFinite(port.port) && port.port >= 1 && port.port <= 65535) ||
          []
      }))
      .filter((service) => service.name && service.ports.length > 0)
      .sort((left, right) => left.name.localeCompare(right.name));

    return jsonRes({ data });
  } catch (error: any) {
    console.error('List backend services error:', error);
    return jsonRes({
      code: 500,
      message: error?.message || 'Failed to list backend services',
      error
    });
  }
}
