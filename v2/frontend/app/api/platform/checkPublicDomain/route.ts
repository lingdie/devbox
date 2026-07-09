import type { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import {
  dryRunPublicDomainIngress,
  ensurePublicDomainTargetsAvailable,
  PublicDomainError
} from '@/services/backend/publicDomain';
import { jsonRes } from '@/services/backend/response';
import { normalizeDomainName } from '@/utils/customDomain';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export async function POST(request: NextRequest) {
  try {
    const kubeconfig = await authSession(request.headers);
    const { prefix, domain, devboxName, networkName } = (await request.json()) as {
      prefix?: string;
      domain?: string;
      devboxName?: string;
      networkName?: string;
    };
    const configuredDomain = normalizeDomainName(process.env.INGRESS_DOMAIN || '');
    const requestedDomain = normalizeDomainName(domain);

    if (!prefix || !configuredDomain) {
      return jsonRes({
        code: 400,
        error: 'prefix and configured domain are required'
      });
    }

    if (requestedDomain && requestedDomain !== configuredDomain) {
      return jsonRes({
        code: 400,
        error: {
          code: 'INVALID_PUBLIC_DOMAIN',
          message: 'Invalid public domain suffix'
        }
      });
    }

    const k8s = await getK8s({ kubeconfig });
    const target = {
      prefix,
      domain: configuredDomain,
      devboxName,
      networkName
    };

    await ensurePublicDomainTargetsAvailable([target], {
      k8sNetworkingApp: k8s.k8sNetworkingApp,
      namespace: k8s.namespace
    });
    const host = `${target.prefix}.${target.domain}`;
    const existingIngress = target.networkName
      ? await k8s.k8sNetworkingApp
          .readNamespacedIngress(target.networkName, k8s.namespace)
          .then((response) => response.body)
          .catch(() => null)
      : null;
    const isExistingOwner =
      existingIngress?.spec?.rules?.some((rule) => rule.host === host) || false;

    if (isExistingOwner) {
      return jsonRes({
        data: {
          prefix: target.prefix,
          host
        }
      });
    }

    const result = await dryRunPublicDomainIngress(target, {
      apiClient: k8s.apiClient,
      namespace: k8s.namespace
    });

    return jsonRes({
      data: result
    });
  } catch (error: any) {
    if (error instanceof PublicDomainError) {
      return jsonRes({
        code: error.status,
        error: {
          code: error.code,
          message: error.message,
          conflictOwner: error.conflictOwner
        }
      });
    }

    console.error('[checkPublicDomain] failed', error);
    return jsonRes({
      code: error === 'unAuthorization' ? 401 : 500,
      error: 'Public domain prefix check failed'
    });
  }
}
