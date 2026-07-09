import type { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getCustomDomainCertificateCoverage } from '@/services/backend/customDomainCertificate';
import { jsonRes } from '@/services/backend/response';
import { normalizeCustomDomainMode, normalizeDomainName } from '@/utils/customDomain';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const domainPattern = /^((?!-)[a-z0-9-]{1,63}(?<!-)\.)+[a-z]{2,63}$/i;

export async function POST(request: NextRequest) {
  try {
    await authSession(request.headers);

    const customDomainMode = normalizeCustomDomainMode(process.env.CUSTOM_DOMAIN_MODE);
    const { customDomain } = (await request.json()) as { customDomain?: string };
    const normalizedDomain = normalizeDomainName(customDomain);

    if (customDomainMode !== 'certificate') {
      return jsonRes({
        data: {
          customDomain: normalizedDomain,
          status: 'unsupported',
          reason: 'Custom domain certificate mode is disabled'
        }
      });
    }

    if (!normalizedDomain || !domainPattern.test(normalizedDomain)) {
      return jsonRes({
        code: 400,
        error: 'customDomain is invalid'
      });
    }

    const coverage = await getCustomDomainCertificateCoverage({
      customDomain: normalizedDomain,
      tlsSecretName: process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME || 'wildcard-cert'
    });

    return jsonRes({
      data: coverage
    });
  } catch (error: any) {
    console.error('[checkCustomDomainCertificate] failed', error);
    return jsonRes({
      code: error === 'unAuthorization' ? 401 : 500,
      error: error?.message || error
    });
  }
}
