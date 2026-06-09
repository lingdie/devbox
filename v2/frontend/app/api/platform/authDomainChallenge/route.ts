import type { NextRequest } from 'next/server';
import { customAlphabet } from 'nanoid';
import crypto from 'crypto';
import { jsonRes } from '@/services/backend/response';
import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { ERROR_ENUM } from '@/services/error';
import {
  fetchHttpChallengeUrlByHost,
  fetchHttpsChallengeUrlByHost,
  formatChallengeHost,
  getSafeHttpsRedirectUrl,
  resolveChallengeHosts,
  sanitizeChallengeDomain
} from '@/services/backend/domainChallenge';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const nanoid = customAlphabet('abcdefghijklmnopqrstuvwxyz0123456789', 16);

export interface AuthDomainChallengeParams {
  customDomain: string;
}

const getChallengePath = (token: string) => `/api/.well-known/devbox-domain-challenge/${token}`;

const authenticateRequest = async (request: NextRequest) => {
  const kubeconfig = await authSession(request.headers);
  const { k8sCore, namespace } = await getK8s({ kubeconfig });
  await k8sCore.listNamespacedService(
    namespace,
    undefined,
    undefined,
    undefined,
    undefined,
    undefined,
    1
  );
};

const getAuthErrorCode = (error: any) => {
  if (error === ERROR_ENUM.unAuthorization) return 401;

  const statusCode =
    error?.body?.code ||
    error?.response?.status ||
    error?.response?.statusCode ||
    error?.status ||
    error?.statusCode;

  if (statusCode === 401 || statusCode === 403) {
    return statusCode;
  }

  return null;
};

function isTimestampValid(timestamp: number, maxAge: number = 600): boolean {
  const now = Math.floor(Date.now() / 1000);
  const age = now - timestamp;
  return Math.abs(age) <= maxAge;
}

export async function POST(request: NextRequest) {
  try {
    try {
      await authenticateRequest(request);
    } catch (authError) {
      const authErrorCode = getAuthErrorCode(authError);
      if (!authErrorCode) {
        throw authError;
      }

      return jsonRes({
        code: authErrorCode,
        error: {
          code: authErrorCode === 403 ? 'FORBIDDEN' : 'UNAUTHORIZED',
          message: authErrorCode === 403 ? 'Insufficient permissions' : 'Authentication required'
        }
      });
    }

    const { customDomain } = (await request.json()) as AuthDomainChallengeParams;

    if (!customDomain) {
      return jsonRes({
        code: 400,
        error: 'Missing required parameter: customDomain'
      });
    }

    const verifiedDomain = sanitizeChallengeDomain(customDomain);
    if (!verifiedDomain) {
      return jsonRes({
        code: 400,
        error: {
          code: 'INVALID_CUSTOM_DOMAIN',
          message: 'customDomain must be a public hostname without port, path, query, or fragment'
        }
      });
    }

    const token = nanoid();
    const challengePath = getChallengePath(token);
    const { nonPublicHost, resolvedHosts } = await resolveChallengeHosts(verifiedDomain);

    if (nonPublicHost) {
      return jsonRes({
        code: 400,
        error: {
          code: 'PRIVATE_ADDRESS_NOT_ALLOWED',
          message: 'customDomain must not resolve to a private or reserved address'
        }
      });
    }

    if (resolvedHosts.length === 0) {
      return jsonRes({
        code: 400,
        error: {
          code: 'DOMAIN_RESOLVE_FAILED',
          message: 'customDomain must resolve to a public A or AAAA record'
        }
      });
    }

    const challengeTargets = resolvedHosts.map((host) => ({
      host,
      url: `http://${formatChallengeHost(host)}${challengePath}`
    }));

    console.log(
      'URLs to attempt for domain',
      verifiedDomain,
      ':',
      challengeTargets.map((target) => target.url)
    );

    let response: Response | null = null;
    let challengeUrl: string | null = null;

    for (const { host, url } of challengeTargets) {
      console.log('Attempting domain challenge:', url);
      challengeUrl = url;

      response = await fetchHttpChallengeUrlByHost(host, verifiedDomain, challengePath).catch(
        () => null
      );

      const httpsRedirectUrl = response
        ? getSafeHttpsRedirectUrl(response, verifiedDomain, challengePath)
        : null;

      if (httpsRedirectUrl) {
        challengeUrl = httpsRedirectUrl;
        response = await fetchHttpsChallengeUrlByHost(httpsRedirectUrl, verifiedDomain, host).catch(
          () => null
        );
      }

      if (response?.ok) {
        break;
      }
    }

    if (!response) {
      return jsonRes({
        code: 400,
        error: {
          code: 'CHALLENGE_REQUEST_FAILED',
          message: 'Challenge request failed',
          status: 400,
          url: challengeUrl
        }
      });
    }

    if (!response.ok) {
      return jsonRes({
        code: 400,
        error: {
          code: 'CHALLENGE_REQUEST_FAILED',
          message: `Challenge request failed with status: ${response.status}`,
          status: response.status,
          url: challengeUrl
        }
      });
    }

    const challengeResponse = await response.json();
    const challengeData = challengeResponse.data || challengeResponse;

    if (
      !challengeData.signature ||
      !challengeData.host ||
      !challengeData.token ||
      !challengeData.timestamp ||
      !challengeData.service
    ) {
      return jsonRes({
        code: 400,
        error: {
          code: 'INVALID_CHALLENGE_RESPONSE',
          message:
            'Challenge response missing required fields (signature, host, token, timestamp, service)'
        }
      });
    }

    if (!isTimestampValid(challengeData.timestamp)) {
      return jsonRes({
        code: 400,
        error: {
          code: 'TIMESTAMP_EXPIRED',
          message: 'Challenge response timestamp is expired or invalid'
        }
      });
    }

    if (challengeData.service !== 'devbox') {
      return jsonRes({
        code: 400,
        error: {
          code: 'INVALID_SERVICE',
          message: 'Challenge response service field mismatch',
          expected: 'devbox',
          received: challengeData.service
        }
      });
    }

    const secret =
      process.env.DEVBOX_DOMAIN_CHALLENGE_SECRET || 'default-dev-secret-change-in-production';

    const signatureData = `${challengeData.host}:${challengeData.token}:${challengeData.timestamp}:${challengeData.service}:${challengeData.isProxy}`;
    const expectedSignature = crypto
      .createHmac('sha256', secret)
      .update(signatureData)
      .digest('hex');

    if (challengeData.signature !== expectedSignature) {
      return jsonRes({
        code: 400,
        error: {
          code: 'SIGNATURE_VERIFICATION_FAILED',
          message: 'Domain challenge signature verification failed'
        }
      });
    }

    if (challengeData.token !== token) {
      return jsonRes({
        code: 400,
        error: {
          code: 'TOKEN_MISMATCH',
          message: 'Challenge token mismatch',
          expected: token,
          received: challengeData.token
        }
      });
    }

    if (challengeData.host !== verifiedDomain) {
      return jsonRes({
        code: 400,
        error: {
          code: 'HOST_MISMATCH',
          message: 'Challenge host mismatch',
          expected: verifiedDomain,
          received: challengeData.host
        }
      });
    }

    console.log('Domain challenge successful for:', verifiedDomain);

    return jsonRes({
      data: {
        verified: true,
        domain: verifiedDomain,
        challengeUrl,
        proxy: {
          isProxy: challengeData.isProxy || false
        }
      },
      message: 'Domain ownership verified successfully'
    });
  } catch (error: any) {
    console.log('Domain challenge error:', error);
    return jsonRes({
      code: 500,
      error: {
        code: 'INTERNAL_ERROR',
        message: error?.message || 'Internal server error during domain challenge'
      }
    });
  }
}
