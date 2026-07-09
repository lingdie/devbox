import { devboxKey } from '@/constants/devbox';
import { MockDevboxDetail } from '@/constants/mock';
import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { getGpuAliasMap } from '@/services/backend/gpu';
import { jsonRes } from '@/services/backend/response';
import { devboxDB } from '@/services/db/init';
import { ProtocolType } from '@/types/devbox';
import { PortInfos } from '@/types/ingress';
import { KBDevboxTypeV2 } from '@/types/k8s';
import { adaptDevboxDetailV2 } from '@/utils/adapt';
import { buildFallbackTemplateDetail, isValidTemplateID } from '@/utils/devboxTemplate';
import { adaptIngressToNetwork } from '@/utils/ingressNetwork';
import { NextRequest } from 'next/server';

export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  try {
    const headerList = req.headers;

    const { searchParams } = req.nextUrl;
    const devboxName = searchParams.get('devboxName') as string;
    const mock = searchParams.get('mock') === 'true';

    if (mock) {
      return jsonRes({
        data: MockDevboxDetail
      });
    }

    if (!devboxName) {
      return jsonRes({
        code: 400,
        error: 'devboxName is required'
      });
    }

    const { k8sCustomObjects, namespace, k8sCore, k8sNetworkingApp } = await getK8s({
      kubeconfig: await authSession(headerList)
    });

    const { body: devboxBody } = (await k8sCustomObjects.getNamespacedCustomObject(
      'devbox.sealos.io',
      'v1alpha2',
      namespace,
      'devboxes',
      devboxName
    )) as { body: KBDevboxTypeV2 };
    const templateID = devboxBody.spec.templateID;
    const template = isValidTemplateID(templateID)
      ? await devboxDB.template.findUnique({
          where: {
            uid: templateID
          },
          select: {
            templateRepository: {
              select: {
                uid: true,
                iconId: true,
                name: true,
                kind: true,
                description: true
              }
            },
            uid: true,
            image: true,
            name: true
          }
        })
      : null;
    const resolvedTemplate =
      template || buildFallbackTemplateDetail(templateID, devboxBody.spec.image || '');
    const label = `${devboxKey}=${devboxName}`;
    // get ingresses, service, configmaps, and pvcs
    const [ingressesResponse, serviceResponse, configMapsResponse, pvcsResponse] =
      await Promise.all([
        k8sNetworkingApp
          .listNamespacedIngress(namespace, undefined, undefined, undefined, undefined, label)
          .catch((error) => {
            console.log(error);
            return null;
          }),
        k8sCore.readNamespacedService(devboxName, namespace, undefined).catch((error) => {
          console.log(error);
          return null;
        }),
        k8sCore
          .listNamespacedConfigMap(namespace, undefined, undefined, undefined, undefined, label)
          .catch((error) => {
            console.log(error);
            return null;
          }),
        k8sCore
          .listNamespacedPersistentVolumeClaim(
            namespace,
            undefined,
            undefined,
            undefined,
            undefined,
            label
          )
          .catch((error) => {
            console.log(error);
            return null;
          })
      ]);
    const ingresses = ingressesResponse?.body.items || [];
    const service = serviceResponse?.body;
    const configMaps = configMapsResponse?.body.items || [];
    const pvcs = pvcsResponse?.body.items || [];

    const ingressList = ingresses.map((item) =>
      adaptIngressToNetwork(item, {
        fallbackDomain: process.env.INGRESS_DOMAIN || '',
        customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
      })
    );

    const portInfos: PortInfos =
      service?.spec?.ports?.map((svcport) => {
        const ingressInfo = ingressList.find((ingress) => ingress.port === svcport.port);
        return {
          portName: svcport.name!,
          port: svcport.port,
          protocol: ingressInfo?.protocol as ProtocolType,
          networkName: ingressInfo?.networkName,
          openPublicDomain: !!ingressInfo?.openPublicDomain,
          publicDomain: ingressInfo?.publicDomain,
          domain: ingressInfo?.domain,
          customDomain: ingressInfo?.customDomain,
          routes: ingressInfo?.routes
        };
      }) || [];

    const gpuAliasMap = await getGpuAliasMap();
    const data = adaptDevboxDetailV2(
      [devboxBody, portInfos, resolvedTemplate, configMaps, pvcs],
      gpuAliasMap
    );

    return jsonRes({ data });
  } catch (err: any) {
    console.log(err);
    return jsonRes({
      code: 500,
      error: err
    });
  }
}
