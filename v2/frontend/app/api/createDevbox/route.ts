import { NextRequest } from 'next/server';

import { authSession } from '@/services/backend/auth';
import { getK8s } from '@/services/backend/kubernetes';
import { jsonRes } from '@/services/backend/response';
import { devboxDB } from '@/services/db/init';
import {
  json2Devbox,
  json2Ingress,
  json2Service,
  json2ConfigMap,
  json2PVC
} from '@/utils/json2Yaml';
import { getRuntimeTemplateConfig, getTemplateDefaults } from '@/utils/templateConfig';
import { RequestSchema } from './schema';
import { KBDevboxTypeV2 } from '@/types/k8s';
import { waitForDeletingDevboxBeforeCreate } from '@/services/backend/devboxDeletion';
import { validateDevboxNetworkAccess } from '@/services/backend/networkAccessValidation';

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

    const devboxForm = validationResult.data;
    const hasExplicitEnvs = Object.prototype.hasOwnProperty.call(body, 'envs');
    const hasExplicitConfigMaps = Object.prototype.hasOwnProperty.call(body, 'configMaps');
    const headerList = req.headers;

    const { apiClient, applyYamlList, k8sCustomObjects, k8sNetworkingApp, namespace } = await getK8s({
      kubeconfig: await authSession(headerList)
    });

    const availability = await waitForDeletingDevboxBeforeCreate(
      k8sCustomObjects,
      namespace,
      devboxForm.name
    );

    if (availability === 'deleting-timeout') {
      return jsonRes({
        code: 408,
        message:
          'Devbox deletion is still in progress. Please refresh and try again in a few seconds.'
      });
    }

    if (availability !== 'available') {
      return jsonRes({
        code: 409,
        message: 'Devbox already exists'
      });
    }

    const template = await devboxDB.template.findUnique({
      where: {
        uid: devboxForm.templateUid,
        isDeleted: false
      },
      include: {
        templateRepository: {
          select: {
            uid: true
          }
        }
      }
    });

    if (!template) {
      return jsonRes({
        code: 404,
        message: 'Template not found'
      });
    }

    const {
      INGRESS_SECRET,
      DEVBOX_AFFINITY_ENABLE,
      STORAGE_LIMIT,
      DEVBOX_RUNTIME_CLASS_NAME,
      NFS_STORAGE_CLASS_NAME,
      GPU_SCHEDULER_MODE,
      INGRESS_DOMAIN,
      CUSTOM_DOMAIN_MODE,
      CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
      CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
    } = process.env;
    const templateDefaults = getTemplateDefaults(template.config);
    const finalDevboxForm = {
      ...devboxForm,
      templateConfig: getRuntimeTemplateConfig(devboxForm.templateConfig),
      envs: hasExplicitEnvs ? devboxForm.envs : templateDefaults.envs || [],
      configMaps:
        hasExplicitConfigMaps ? devboxForm.configMaps : templateDefaults.configMaps || []
    };
    const validatedDevboxForm = await validateDevboxNetworkAccess(finalDevboxForm, {
      k8sNetworkingApp,
      apiClient,
      namespace,
      ingressDomain: INGRESS_DOMAIN,
      customDomainMode: CUSTOM_DOMAIN_MODE,
      customDomainCertificateSecretName: CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
      customPublicDomainPrefixEnabled: CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED,
      devboxName: finalDevboxForm.name
    });

    // Create PVC first (if volumes exist)
    const pvc = json2PVC(validatedDevboxForm, NFS_STORAGE_CLASS_NAME || 'nfs-csi');

    // Create ConfigMap (if configMaps exist)
    const configMap = json2ConfigMap(validatedDevboxForm);

    // Create Devbox, Service, and Ingress
    const devbox = json2Devbox(
      validatedDevboxForm,
      DEVBOX_AFFINITY_ENABLE,
      STORAGE_LIMIT,
      GPU_SCHEDULER_MODE,
      DEVBOX_RUNTIME_CLASS_NAME
    );
    const service = json2Service(validatedDevboxForm);
    const ingress = json2Ingress(validatedDevboxForm, INGRESS_SECRET as string, {
      ingressDomain: INGRESS_DOMAIN,
      customDomainMode: CUSTOM_DOMAIN_MODE,
      customDomainCertificateSecretName: CUSTOM_DOMAIN_CERTIFICATE_SECRET_NAME,
      customPublicDomainPrefixEnabled: CUSTOM_PUBLIC_DOMAIN_PREFIX_ENABLED
    });

    // Apply all YAMLs in order: PVC -> ConfigMap -> Devbox -> Service -> Ingress
    const yamlList = [pvc, configMap, devbox, service, ingress].filter((yaml) => yaml !== '');
    await applyYamlList(yamlList, 'create');

    // Increment template repository usage count after successful devbox creation
    try {
      await devboxDB.templateRepository.update({
        where: {
          uid: template.templateRepository.uid,
          isDeleted: false
        },
        data: {
          usageCount: {
            increment: 1
          }
        }
      });
    } catch (usageError) {
      console.log(usageError);
      // Log the error but don't fail the devbox creation
      console.error('Failed to increment template usage count:', usageError);
    }

    return jsonRes({
      data: 'success create devbox'
    });
  } catch (err: any) {
    console.log(err);
    const isAlreadyExists = err?.body?.reason === 'AlreadyExists' || err?.statusCode === 409;

    if (isAlreadyExists) {
      return jsonRes({
        code: 409,
        message: 'Devbox already exists'
      });
    }

    return jsonRes({
      code: 500,
      message: err?.message || 'Internal server error',
      error: err
    });
  }
}
