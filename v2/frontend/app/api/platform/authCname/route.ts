import dns from 'dns';
import { NextRequest } from 'next/server';

import { jsonRes } from '@/services/backend/response';
import { normalizeDomainName } from '@/utils/customDomain';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const { publicDomain, customDomain } = (await req.json()) as {
      publicDomain: string;
      customDomain: string;
    };
    const expectedPublicDomain = normalizeDomainName(publicDomain);
    const verifiedCustomDomain = normalizeDomainName(customDomain);
    const cnameError = await new Promise<NodeJS.ErrnoException | string | null>((resolve) => {
      dns.resolveCname(verifiedCustomDomain, (err, address) => {
        if (err) return resolve(err);

        if (!address.map(normalizeDomainName).includes(expectedPublicDomain))
          return resolve("Cname auth error: customDomain's cname is not equal to publicDomain");
        resolve(null);
      });
    });
    if (!!cnameError) {
      return jsonRes({
        code: 409,
        error: cnameError
      });
    } else {
      return jsonRes({});
    }
  } catch (error) {
    console.log(error);
    return jsonRes({
      code: 500,
      error
    });
  }
}
