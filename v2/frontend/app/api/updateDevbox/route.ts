import { NextRequest } from 'next/server';
import { infoLog } from '@labring/sealos-desktop-sdk';
import { PatchUtils } from '@kubernetes/client-node';

import { YamlKindEnum } from '@/constants/devbox';
import { jsonRes } from '@/services/backend/response';
import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { validateIngressPatchNetworkAccess } from '@/services/backend/networkAccessValidation';
import type { DevboxPatchPropsType } from '@/types/devbox';
import { splitCreateActionsByPatchDependency } from '@/utils/devboxUpdateOrder';
import { preserveExistingRuntimeClassName } from '@/utils/runtimeClassName';

export const dynamic = 'force-dynamic';

export async function POST(req: NextRequest) {
  try {
    const { patch, devboxName } = (await req.json()) as {
      patch: DevboxPatchPropsType;
      devboxName: string;
    };
    if (!patch || patch.length === 0 || !devboxName) {
      return jsonRes({
        code: 500,
        error: 'params error'
      });
    }

    const headerList = req.headers;

    const { apiClient, applyYamlList, k8sCore, k8sNetworkingApp, k8sCustomObjects, namespace } = await getK8s({
      kubeconfig: await authSession(headerList)
    });

    await validateIngressPatchNetworkAccess({
      patch,
      devboxName,
      apiClient,
      k8sNetworkingApp,
      namespace,
      ingressDomain: process.env.INGRESS_DOMAIN,
      customDomainMode: process.env.CUSTOM_DOMAIN_MODE,
      customDomainCertificateSecretName: process.env.CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
      customPublicDomainPrefixEnabled: process.env.CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
    });

    const crMap: Record<
      `${YamlKindEnum}`,
      {
        patch: (jsonPatch: Object) => Promise<any>;
        delete: (name: string) => Promise<any>;
      }
    > = {
      [YamlKindEnum.Devbox]: {
        patch: async (jsonPatch: Record<string, any>) => {
          // @ts-ignore
          const name = jsonPatch?.metadata?.name;
          const safePatch = await preserveExistingRuntimeClassName({
            jsonPatch,
            k8sCustomObjects,
            namespace
          });
          return k8sCustomObjects.patchNamespacedCustomObject(
            'devbox.sealos.io',
            'v1alpha2',
            namespace,
            'devboxes',
            name,
            safePatch,
            undefined,
            undefined,
            undefined,
            { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
          );
        },
        delete: (name) =>
          k8sCustomObjects.deleteNamespacedCustomObject(
            'devbox.sealos.io',
            'v1alpha2',
            namespace,
            'devboxes',
            name
          )
      },
      [YamlKindEnum.Service]: {
        patch: (jsonPatch: Object) =>
          k8sCore.replaceNamespacedService(devboxName, namespace, jsonPatch),
        delete: (name) => k8sCore.deleteNamespacedService(name, namespace)
      },
      [YamlKindEnum.Ingress]: {
        patch: (jsonPatch: any) =>
          k8sNetworkingApp.patchNamespacedIngress(
            jsonPatch?.metadata?.name,
            namespace,
            jsonPatch,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
          ),
        delete: (name) => k8sNetworkingApp.deleteNamespacedIngress(name, namespace)
      },
      [YamlKindEnum.Issuer]: {
        patch: (jsonPatch: Object) => {
          // @ts-ignore
          const name = jsonPatch?.metadata?.name;
          return k8sCustomObjects.patchNamespacedCustomObject(
            'cert-manager.io',
            'v1',
            namespace,
            'issuers',
            name,
            jsonPatch,
            undefined,
            undefined,
            undefined,
            { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
          );
        },
        delete: (name) =>
          k8sCustomObjects.deleteNamespacedCustomObject(
            'cert-manager.io',
            'v1',
            namespace,
            'issuers',
            name
          )
      },
      [YamlKindEnum.Certificate]: {
        patch: (jsonPatch: Object) => {
          // @ts-ignore
          const name = jsonPatch?.metadata?.name;
          return k8sCustomObjects.patchNamespacedCustomObject(
            'cert-manager.io',
            'v1',
            namespace,
            'certificates',
            name,
            jsonPatch,
            undefined,
            undefined,
            undefined,
            { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
          );
        },
        delete: (name) =>
          k8sCustomObjects.deleteNamespacedCustomObject(
            'cert-manager.io',
            'v1',
            namespace,
            'certificates',
            name
          )
      },
      [YamlKindEnum.ConfigMap]: {
        patch: (jsonPatch: Object) => {
          // @ts-ignore
          const name = jsonPatch?.metadata?.name;
          return k8sCore.patchNamespacedConfigMap(
            name,
            namespace,
            jsonPatch,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
          );
        },
        delete: (name) => k8sCore.deleteNamespacedConfigMap(name, namespace)
      },
      [YamlKindEnum.PersistentVolumeClaim]: {
        patch: (jsonPatch: Object) => {
          // @ts-ignore
          const name = jsonPatch?.metadata?.name;
          return k8sCore.patchNamespacedPersistentVolumeClaim(
            name,
            namespace,
            jsonPatch,
            undefined,
            undefined,
            undefined,
            undefined,
            undefined,
            { headers: { 'Content-type': PatchUtils.PATCH_FORMAT_JSON_MERGE_PATCH } }
          );
        },
        delete: (name) => k8sCore.deleteNamespacedPersistentVolumeClaim(name, namespace)
      }
    };

    const { prePatchCreateActions, postPatchCreateActions } =
      splitCreateActionsByPatchDependency(patch);

    // create Devbox dependencies first so the CR never references missing volumes/configs.
    const prePatchCreateYamlList = prePatchCreateActions
      .map((item) => {
        const cr = crMap[item.kind];
        if (!cr) {
          return;
        }
        return item.value;
      })
      .filter((item): item is string => !!item);
    if (prePatchCreateYamlList.length > 0) {
      await applyYamlList(prePatchCreateYamlList, 'create');
    }

    // patch
    await Promise.all(
      patch.map((item) => {
        const cr = crMap[item.kind];
        if (!cr || item.type !== 'patch' || !item.value?.metadata) {
          return;
        }
        infoLog('patch cr', { kind: item.kind, name: item.value?.metadata?.name });
        return cr.patch(item.value);
      })
    );

    // create resources that may depend on patched Service/Devbox state.
    const createYamlList = postPatchCreateActions
      .map((item) => {
        const cr = crMap[item.kind];
        if (!cr) {
          return;
        }
        return item.value;
      })
      .filter((item): item is string => !!item);
    if (createYamlList.length > 0) {
      await applyYamlList(createYamlList, 'create');
    }

    // delete
    await Promise.all(
      patch.map((item) => {
        const cr = crMap[item.kind];
        if (!cr || item.type !== 'delete' || !item?.name) {
          return;
        }
        infoLog('delete cr', { kind: item.kind, name: item?.name });
        return cr.delete(item.name);
      })
    );

    return jsonRes({
      data: 'success update devbox'
    });
  } catch (err: any) {
    console.log(err);
    return jsonRes({
      code: err?.statusCode || err?.response?.statusCode || 500,
      error: err
    });
  }
}
