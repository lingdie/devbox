import { NextRequest } from 'next/server';

import { devboxKey } from '@/constants/devbox';
import { jsonRes } from '@/services/backend/response';
import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { RequestSchema } from './schema';
import {
  DEVBOX_COMMIT_IN_PROGRESS_MESSAGE,
  isDevboxCommitInProgress,
  isDevboxStateChangeBlockedByCommitError
} from '@/services/backend/devboxLifecycle';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const validationResult = RequestSchema.safeParse(body);

    if (!validationResult.success) {
      return jsonRes({
        code: 400,
        message: 'Invalid request body',
        error: validationResult.error.errors
      });
    }

    const { devboxName, shutdownMode, onlyIngress } = validationResult.data;
    const headerList = req.headers;

    const { k8sCustomObjects, namespace, k8sNetworkingApp } = await getK8s({
      kubeconfig: await authSession(headerList)
    });

    if (!onlyIngress) {
      const { body: devbox } = (await k8sCustomObjects.getNamespacedCustomObject(
        'devbox.sealos.io',
        'v1alpha2',
        namespace,
        'devboxes',
        devboxName
      )) as { body: unknown };

      if (isDevboxCommitInProgress(devbox)) {
        return jsonRes({
          code: 409,
          message: DEVBOX_COMMIT_IN_PROGRESS_MESSAGE
        });
      }
    }

    // get ingress and modify ingress annotations
    const ingressesResponse = await k8sNetworkingApp.listNamespacedIngress(
      namespace,
      undefined,
      undefined,
      undefined,
      undefined,
      `${devboxKey}=${devboxName}`
    );
    const ingresses: any = (ingressesResponse.body as { items: any[] }).items;

    for (const ingress of ingresses) {
      const annotationsIngressClass =
        ingress.metadata?.annotations?.['kubernetes.io/ingress.class'];
      const specIngressClass = ingress.spec?.ingressClassName;

      if (
        (annotationsIngressClass && annotationsIngressClass === 'nginx') ||
        (specIngressClass && specIngressClass === 'nginx')
      ) {
        if (annotationsIngressClass) {
          await k8sNetworkingApp.patchNamespacedIngress(
            ingress.metadata.name,
            namespace,
            { metadata: { annotations: { 'kubernetes.io/ingress.class': 'pause' } } },
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              headers: {
                'Content-Type': 'application/merge-patch+json'
              }
            }
          );
        } else if (specIngressClass) {
          await k8sNetworkingApp.patchNamespacedIngress(
            ingress.metadata.name,
            namespace,
            { spec: { ingressClassName: 'pause' } },
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            {
              headers: {
                'Content-Type': 'application/merge-patch+json'
              }
            }
          );
        }
      }
    }

    if (!onlyIngress) {
      const patchData: any = { spec: { state: shutdownMode } };

      if (shutdownMode === 'Shutdown' || shutdownMode === 'Paused') {
        patchData.spec.network = { type: 'SSHGate' };
      }

      await k8sCustomObjects.patchNamespacedCustomObject(
        'devbox.sealos.io',
        'v1alpha2',
        namespace,
        'devboxes',
        devboxName,
        patchData,
        undefined,
        undefined,
        undefined,
        {
          headers: {
            'Content-Type': 'application/merge-patch+json'
          }
        }
      );
    }

    return jsonRes({
      data: onlyIngress ? 'success pause ingress' : 'success shutdown devbox'
    });
  } catch (err: any) {
    console.log(err);
    if (isDevboxStateChangeBlockedByCommitError(err)) {
      return jsonRes({
        code: 409,
        message: DEVBOX_COMMIT_IN_PROGRESS_MESSAGE,
        data: err?.body || err
      });
    }

    return jsonRes({
      code: err?.statusCode || err?.response?.statusCode || 500,
      error: err
    });
  }
}
