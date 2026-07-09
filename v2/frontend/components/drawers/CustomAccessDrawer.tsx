import { useRef, useState } from 'react';
import { InfoIcon } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { toast } from 'sonner';

import {
  Drawer,
  DrawerContent,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter
} from '@labring/sealos-ui/drawer';
import { Input } from '@labring/sealos-ui/input';
import { Button } from '@labring/sealos-ui/button';

import {
  checkCustomDomainCertificateCoverage,
  postAuthCname,
  postAuthDomainChallenge
} from '@/api/platform';
import { useEnvStore } from '@/stores/env';
import { getErrText } from '@/utils/tools';
import { normalizeDomainName } from '@/utils/customDomain';

export type CustomAccessDrawerParams = {
  publicDomain: string;
  customDomain: string;
};

const getCustomDomainErrorKey = (message: string) => {
  if (message.includes('ENOTFOUND')) {
    return 'custom_domain_error_not_found';
  }

  if (message.includes('ENODATA')) {
    return 'custom_domain_error_no_cname';
  }

  if (message.includes("cname is not equal to publicDomain")) {
    return 'custom_domain_error_cname_mismatch';
  }

  if (message.includes('CHALLENGE_TIMEOUT') || message.includes('timeout')) {
    return 'custom_domain_error_timeout';
  }

  if (message.includes('CHALLENGE_NETWORK_ERROR')) {
    return 'custom_domain_error_network';
  }

  return '';
};

type CertificateCoverage = {
  customDomain: string;
  status: 'covered' | 'pendingSync' | 'notConfigured' | 'unsupported';
  matchingDomain?: string;
  missingIn?: Array<'certificate' | 'higress'>;
  reason?: string;
};

const CustomAccessDrawer = ({
  publicDomain,
  customDomain,
  onClose,
  onSuccess
}: CustomAccessDrawerParams & { onClose: () => void; onSuccess: (e: string) => void }) => {
  const ref = useRef<HTMLInputElement>(null);
  const t = useTranslations();
  const { env } = useEnvStore();
  const [isLoading, setIsLoading] = useState(false);
  const [coverage, setCoverage] = useState<CertificateCoverage | null>(null);
  const isCertificateMode = env.customDomainMode === 'certificate';

  const getCertificateCoverageMessage = (result: CertificateCoverage | null) => {
    if (!result) {
      return t('custom_domain_certificate_runtime_tip');
    }

    if (result.status === 'covered') {
      return t('custom_domain_certificate_match_tip', {
        domain: result.matchingDomain || result.customDomain
      });
    }

    if (result.status === 'pendingSync') {
      return t('custom_domain_certificate_pending_sync', {
        customDomain: result.customDomain
      });
    }

    if (result.status === 'unsupported') {
      return t('custom_domain_certificate_unavailable');
    }

    return t('custom_domain_certificate_not_configured', {
      customDomain: result.customDomain
    });
  };

  const authDomain = async () => {
    const val = normalizeDomainName(ref.current?.value || '');
    if (!val) {
      toast.error(t('Input your custom domain'));
      return;
    }

    if (val.endsWith(`.${env.ingressDomain}`) || val.endsWith(`.${env.sealosDomain}`)) {
      toast.error(t('cannot_use_internal_domain'));
      return;
    }

    setIsLoading(true);
    try {
      if (isCertificateMode) {
        const result = await checkCustomDomainCertificateCoverage({
          customDomain: val
        });
        setCoverage(result);

        if (result.status !== 'covered') {
          toast.error(t('custom_domain_certificate_check_failed'), {
            description: getCertificateCoverageMessage(result)
          });
          return;
        }

        return val;
      }

      try {
        await postAuthCname({
          publicDomain,
          customDomain: val
        });
        return val;
      } catch (cnameError) {
        try {
          const challengeResult = await postAuthDomainChallenge({
            customDomain: val
          });

          if (challengeResult?.verified) {
            return val;
          } else {
            throw cnameError;
          }
        } catch (challengeError) {
          throw cnameError;
        }
      }
    } catch (error) {
      const errorMessage = getErrText(error, 'custom_domain_verify_failed');
      const errorKey = getCustomDomainErrorKey(errorMessage);
      toast.error(t('custom_domain_verify_failed'), {
        description: errorKey ? t(errorKey) : errorMessage
      });
      return;
    } finally {
      setIsLoading(false);
    }
  };

  const handleConfirm = async () => {
    const verifiedDomain = await authDomain();
    if (!verifiedDomain) {
      return;
    }

    onSuccess(verifiedDomain);
    toast.success(t('custom_domain_verified'), {
      description: t('custom_domain_save_tip')
    });
  };

  return (
    <Drawer open onOpenChange={() => onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{t('Custom Domain')}</DrawerTitle>
        </DrawerHeader>
        <div className="px-4 py-2">
          {!isCertificateMode && (
            <>
              <div className="mb-2 font-semibold">CNAME</div>
              <div className="flex h-9 items-center rounded-lg border bg-zinc-50 px-4 select-all">
                {publicDomain}
              </div>
            </>
          )}

          <div className={isCertificateMode ? 'mb-2 font-semibold' : 'mt-7 mb-2 font-semibold'}>
            {t('Custom Domain')}
          </div>
          <Input
            ref={ref}
            defaultValue={customDomain}
            className="bg-zinc-50"
            placeholder={t('Input your custom domain') || 'Input your custom domain'}
            onChange={() => setCoverage(null)}
          />

          {isCertificateMode ? (
            <div className="mt-3 rounded-md border border-amber-200 bg-amber-50 px-3 py-2 text-sm text-amber-800">
              <div className="font-medium">{t('custom_domain_certificate_mode_title')}</div>
              <div className="mt-1">{getCertificateCoverageMessage(coverage)}</div>
            </div>
          ) : (
            <div className="mt-3 flex items-start gap-2 text-sm text-muted-foreground">
              <InfoIcon className="mt-0.5 h-4 w-4 shrink-0" />
              <span className="whitespace-pre-wrap">
                {t('CNAME Tips', { domain: publicDomain })}
              </span>
            </div>
          )}
        </div>
        <DrawerFooter>
          {customDomain && (
            <Button
              variant="outline"
              className="w-20"
              disabled={isLoading}
              onClick={() => {
                onSuccess('');
                toast.success(t('custom_domain_cleared'), {
                  description: t('custom_domain_save_tip')
                });
              }}
            >
              {t('clear')}
            </Button>
          )}
          <Button className="w-20" disabled={isLoading} onClick={handleConfirm}>
            {t('confirm')}
          </Button>
        </DrawerFooter>
      </DrawerContent>
    </Drawer>
  );
};

export default CustomAccessDrawer;
