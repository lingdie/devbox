import { createHash } from 'crypto';
import { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getImageExposedPorts } from '@/services/backend/imageExposedPorts';
import { jsonRes } from '@/services/backend/response';
import { isImagePortsEnabled } from '@/utils/imagePortsEnabled';

export const dynamic = 'force-dynamic';

const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const MAX_REQUESTS_PER_WINDOW = 20;
const MAX_CONCURRENT_REQUESTS = 2;

const requestCounters = new Map<
  string,
  { windowStart: number; count: number; active: number }
>();

function getRateLimitKey(kubeconfig: string) {
  return createHash('sha256').update(kubeconfig).digest('hex');
}

function acquireRequestSlot(key: string) {
  const now = Date.now();
  for (const [entryKey, entry] of requestCounters) {
    if (entry.active === 0 && now - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
      requestCounters.delete(entryKey);
    }
  }

  const current = requestCounters.get(key);
  const entry =
    current && now - current.windowStart < RATE_LIMIT_WINDOW_MS
      ? current
      : { windowStart: now, count: 0, active: 0 };

  if (entry.active >= MAX_CONCURRENT_REQUESTS) {
    requestCounters.set(key, entry);
    return { ok: false, code: 429, error: 'Too many concurrent image port requests' };
  }

  if (entry.count >= MAX_REQUESTS_PER_WINDOW) {
    requestCounters.set(key, entry);
    return { ok: false, code: 429, error: 'Too many image port requests' };
  }

  entry.count += 1;
  entry.active += 1;
  requestCounters.set(key, entry);
  return { ok: true };
}

function releaseRequestSlot(key: string) {
  const entry = requestCounters.get(key);
  if (!entry) return;

  entry.active = Math.max(0, entry.active - 1);
  if (entry.active === 0 && Date.now() - entry.windowStart >= RATE_LIMIT_WINDOW_MS) {
    requestCounters.delete(key);
  }
}

export async function POST(req: NextRequest) {
  if (!isImagePortsEnabled()) {
    return jsonRes({
      code: 404,
      message: 'Image port detection is disabled'
    });
  }

  let rateLimitKey = '';

  try {
    const kubeconfig = await authSession(req.headers);
    rateLimitKey = getRateLimitKey(kubeconfig);
    const slot = acquireRequestSlot(rateLimitKey);

    if (!slot.ok) {
      return jsonRes({
        code: slot.code,
        message: slot.error
      });
    }

    const body = (await req.json().catch(() => ({}))) as {
      imageName?: string;
      imageRegistry?: {
        username?: string;
        password?: string;
        serverAddress?: string;
      };
    };
    const normalizedImageName = body.imageName?.trim();

    if (!normalizedImageName) {
      return jsonRes({
        code: 400,
        message: 'imageName is required'
      });
    }

    if (normalizedImageName.length > 512) {
      return jsonRes({
        code: 400,
        message: 'imageName is too long'
      });
    }

    const ports = await getImageExposedPorts(normalizedImageName, body.imageRegistry);
    return jsonRes({ data: { ports } });
  } catch (error: any) {
    if (error === 'unAuthorization') {
      return jsonRes({
        code: 401,
        message: 'Unauthorized'
      });
    }

    return jsonRes({
      code: 400,
      message: error?.message || 'Failed to detect image ports',
      error
    });
  } finally {
    if (rateLimitKey) {
      releaseRequestSlot(rateLimitKey);
    }
  }
}
