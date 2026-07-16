import Image from 'next/image';
import { debounce } from 'lodash';
import { useTranslations } from 'next-intl';
import { ArrowUpRight, OctagonAlert, Settings } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, useMemo } from 'react';

import { Button } from '@labring/sealos-ui/button';
import { Separator } from '@labring/sealos-ui/separator';
import { ScrollArea } from '@labring/sealos-ui/scroll-area';
import { SSHConnectionData } from '@/components/IDEButton';
import SshConnectDrawer from '@/components/drawers/SshConnectDrawer';
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from '@labring/sealos-ui/drawer';
import { Stepper, Step, StepIndicator } from '@labring/sealos-ui/stepper';

import { cn } from '@labring/sealos-ui';
import { execCommandInDevboxPod, getJetBrainsReleases } from '@/api/devbox';

const JETBRAINS_READY_MARKER = '__JETBRAINS_IDE_READY__';
const JETBRAINS_OFFLINE_DOWNLOAD_HOST = 'data.services.jetbrains.com';
const WGET_PROGRESS_PATTERN = /\s+(\d+)%\[/g;

interface JetBrainsGuideDrawerProps {
  open: boolean;
  onSuccess: () => void;
  onClose: () => void;
  sshConnectionData: SSHConnectionData;
}

const shellQuote = (value: string) => `'${value.replace(/'/g, "'\\''")}'`;

const getErrorMessage = (error: unknown) => {
  if (!error) return '';
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (typeof error === 'object' && 'message' in error) {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }

  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
};

const parseJetBrainsDownloadProgress = (text: string) => {
  const progressMatch = text.match(WGET_PROGRESS_PATTERN);
  if (!progressMatch) return null;

  const progress = Number.parseInt(progressMatch[progressMatch.length - 1].split('%')[0], 10);
  return Number.isFinite(progress) ? progress : null;
};

const shouldSkipJetBrainsDownloadCertificateCheck = (downloadLink: string) => {
  try {
    return new URL(downloadLink).hostname === JETBRAINS_OFFLINE_DOWNLOAD_HOST;
  } catch {
    return false;
  }
};

const JetBrainsGuideDrawer = ({ open, onClose, sshConnectionData }: JetBrainsGuideDrawerProps) => {
  const t = useTranslations();

  const controllerRef = useRef<AbortController | null>(null);

  const recommendIDE = runtimeTypeToIDEType(sshConnectionData.runtimeType);

  const [progress, setProgress] = useState(0);
  const [selectedIDE, setSelectedIDE] = useState<JetbrainsIDEObj>(recommendIDE);
  const [onConnecting, setOnConnecting] = useState(false);
  const [onOpenSSHConnectDrawer, setOnOpenSSHConnectDrawer] = useState(false);

  const connectIDE = useCallback(
    async (idePathName: string, version: string) => {
      window.open(
        `jetbrains-gateway://connect#host=${
          sshConnectionData.configHost
        }&type=ssh&deploy=false&projectPath=${encodeURIComponent(
          sshConnectionData.workingDir
        )}&user=${encodeURIComponent(sshConnectionData.userName)}&port=${encodeURIComponent(
          sshConnectionData.port
        )}&idePath=%2Fhome%2Fdevbox%2F.cache%2FJetBrains%2F${idePathName}${version}`,
        '_blank'
      );
    },
    [sshConnectionData]
  );

  const handleConnectIDE = useCallback(async () => {
    setOnConnecting(true);

    const controller = new AbortController();
    controllerRef.current = controller;

    let version = '';
    let idePathName = '';

    try {
      const data = await getJetBrainsReleases(selectedIDE.productCode);

      version = data[selectedIDE.productCode][0].version;
      const downloadLink = data[selectedIDE.productCode][0].downloads['linux']['link'];
      idePathName = selectedIDE.value;

      // NOTE: workingDir /home/devbox/project -> /home/devbox, workingDir maybe change in the future
      const basePath = sshConnectionData.workingDir.split('/').slice(0, -1).join('/');
      const ideDir = `${basePath}/.cache/JetBrains/${idePathName}${version}`;
      const cacheDir = `${basePath}/.cache`;
      const binPath = `${ideDir}/bin/${selectedIDE.binName}`;
      const wgetCertificateArgs = shouldSkipJetBrainsDownloadCertificateCheck(downloadLink)
        ? '--no-check-certificate '
        : '';

      const execDownloadCommand = `
    set -e;
    IDE_DIR=${shellQuote(ideDir)};
    BIN_PATH=${shellQuote(binPath)};
    CACHE_DIR=${shellQuote(cacheDir)};
    DOWNLOAD_URL=${shellQuote(downloadLink)};
    TMP_ARCHIVE="$IDE_DIR.tar.gz.part";
    trap 'rm -f "$TMP_ARCHIVE"' EXIT;
    if [ -d "$IDE_DIR" ] && [ ! -f "$BIN_PATH" ]; then
      rm -rf "$IDE_DIR";
    fi;
    if [ ! -f "$BIN_PATH" ]; then
      mkdir -p "$IDE_DIR";
      wget ${wgetCertificateArgs}-q --show-progress --progress=bar:force -O "$TMP_ARCHIVE" "$DOWNLOAD_URL";
      tar -xzf "$TMP_ARCHIVE" -C "$IDE_DIR" --strip-components=1;
      chmod -R 776 "$CACHE_DIR";
      chown -R devbox:devbox "$CACHE_DIR";
    fi;
    test -f "$BIN_PATH";
    echo ${JETBRAINS_READY_MARKER}`;

      await execCommandInDevboxPod({
        devboxName: sshConnectionData.devboxName,
        command: execDownloadCommand,
        idePath: ideDir,
        onDownloadProgress: (progressEvent) => {
          const text = String(progressEvent.event.target.response ?? '');
          const progress = parseJetBrainsDownloadProgress(text);

          if (text.includes(JETBRAINS_READY_MARKER)) {
            setProgress(100);
          } else if (progress !== null) {
            setProgress(progress);
          }
        },
        signal: controller.signal
      });
      if (idePathName && version) {
        connectIDE(idePathName, version);
      }
    } catch (error: any) {
      const errorMessage = getErrorMessage(error);
      if (
        !controller.signal.aborted &&
        (errorMessage.includes(JETBRAINS_READY_MARKER) ||
          errorMessage.startsWith('nvidia driver modules are not yet loaded, invoking runc directly'))
      ) {
        if (idePathName && version) {
          connectIDE(idePathName, version);
        }
      }
    } finally {
      setProgress(0);
      setOnConnecting(false);
      controllerRef.current = null;
    }
  }, [selectedIDE, sshConnectionData.devboxName, connectIDE, sshConnectionData.workingDir]);

  const debouncedHandleConnectIDE = useMemo(
    () => debounce(handleConnectIDE, 3000),
    [handleConnectIDE]
  );

  useEffect(() => {
    return () => {
      debouncedHandleConnectIDE.cancel();
    };
  }, [debouncedHandleConnectIDE]);

  return (
    <Drawer open={open} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent>
        <DrawerHeader>
          <DrawerTitle>{t('use_jetbrains')}</DrawerTitle>
        </DrawerHeader>
        <ScrollArea className="pr-2">
          <div className="flex h-full flex-col gap-5 p-6">
            {/* prepare */}
            <div className="flex flex-col gap-5">
              <span className="leading-6 font-semibold">{t('jetbrains_guide_prepare')}</span>
              <Stepper orientation="vertical">
                <Step>
                  <StepIndicator>1</StepIndicator>
                  <div className="flex flex-col gap-3">
                    <div className="text-sm">
                      {t.rich('jetbrains_guide_prepare_install', {
                        blue: (chunks) => (
                          <span className="font-medium text-blue-600">{chunks}</span>
                        )
                      })}
                    </div>
                    <Button
                      variant="outline"
                      className="w-fit"
                      onClick={() => {
                        window.open('https://code-with-me.jetbrains.com/remoteDev', '_blank');
                      }}
                    >
                      <ArrowUpRight className="h-4 w-4" />
                      JetBrains Gateway
                    </Button>
                  </div>
                </Step>

                <Step>
                  <StepIndicator>2</StepIndicator>
                  <div className="flex flex-col gap-3">
                    <div className="text-sm">
                      {t.rich('jetbrains_guide_click_to_config', {
                        blue: (chunks) => (
                          <span className="font-medium text-blue-600">{chunks}</span>
                        )
                      })}
                    </div>
                    <Button
                      variant="outline"
                      className="w-fit"
                      onClick={() => setOnOpenSSHConnectDrawer(true)}
                    >
                      <Settings className="h-4 w-4" />
                      {t('jetbrains_guide_config_ssh')}
                    </Button>
                  </div>
                </Step>
              </Stepper>
            </div>
            <Separator />
            {/* get started */}
            <div className="flex flex-col gap-2">
              <span className="leading-6 font-semibold">{t('jetbrains_guide_start_to_use')}</span>
              <span className="text-sm font-normal">{t('jetbrains_guide_select_ide')}</span>
              <div className="grid grid-cols-3 gap-3">
                {Object.values(jetbrainsIDEObj).map((ideType: any) => (
                  <div
                    className={cn(
                      'relative flex h-20 cursor-pointer flex-col items-center justify-center rounded-lg border bg-white px-6 hover:bg-zinc-50',
                      selectedIDE === ideType && 'border-zinc-900',
                      onConnecting && 'pointer-events-none cursor-not-allowed opacity-50'
                    )}
                    onClick={() => {
                      if (!onConnecting) {
                        setSelectedIDE(ideType);
                      }
                    }}
                    key={ideType.value}
                  >
                    <Image
                      src={`/images/ide/${ideType.value}.svg`}
                      alt={ideType.label}
                      width={32}
                      height={32}
                    />
                    <span className="w-full truncate text-center text-xs text-zinc-900">
                      {ideType.label}
                    </span>
                    {recommendIDE === ideType && (
                      <div className="absolute top-1.5 left-0 rounded-r bg-blue-100 px-1 py-px text-xs text-blue-600">
                        {t('recommend')}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
            {/* connect button */}
            <div className="flex w-full flex-col items-center gap-3">
              <Button
                variant="outline"
                onClick={!onConnecting ? debouncedHandleConnectIDE : undefined}
                className={cn(
                  'w-full',
                  onConnecting && 'pointer-events-none cursor-not-allowed hover:bg-white'
                )}
                size="lg"
              >
                {onConnecting ? (
                  <div className="pointer-events-auto relative flex w-full items-center justify-center">
                    {t.rich('jetbrains_guide_connecting', {
                      process: progress
                    })}
                    <button
                      className="ml-6 text-blue-600 hover:underline"
                      onClick={(e) => {
                        e.stopPropagation();
                        controllerRef.current?.abort();
                        controllerRef.current = null;
                        setProgress(0);
                        setOnConnecting(false);
                      }}
                    >
                      {t('cancel')}
                    </button>
                  </div>
                ) : (
                  t('jetbrains_guide_start_to_connect')
                )}
              </Button>
              <p className="flex items-center text-sm text-zinc-600">
                <OctagonAlert className="mr-1 h-4 w-4 text-zinc-600" />
                {t.rich('jetbrains_guide_connect_tip', {
                  blue: (chunks) => <span className="text-blue-600">{chunks}</span>
                })}
              </p>
            </div>
            {/* Learn more */}
            <Separator />
            <div className="flex flex-col gap-2">
              <span className="leading-6 font-semibold">{t('jetbrains_guide_learn_more')}</span>
              <p className="text-sm text-zinc-900">{t('jetbrains_guide_learn_more_desc')}</p>
              {/* TODO: add user guide url */}
              <Button variant="outline" className="w-fit">
                <ArrowUpRight className="h-4 w-4" />
                {t('jetbrains_guide_user_guide')}
              </Button>
            </div>
          </div>
        </ScrollArea>
      </DrawerContent>

      <SshConnectDrawer
        open={onOpenSSHConnectDrawer}
        onClose={() => setOnOpenSSHConnectDrawer(false)}
        onSuccess={() => {}}
        sshConnectionData={sshConnectionData}
      />
    </Drawer>
  );
};

// TODO: abstract all this kind data to a new file
interface JetbrainsIDEObj {
  label: string;
  value: string;
  binName: string;
  productCode: string;
}
const jetbrainsIDEObj: { [key: string]: JetbrainsIDEObj } = {
  IntelliJ: {
    label: 'IntelliJ IDEA',
    value: 'intellij',
    binName: 'idea.sh',
    productCode: 'IIU'
  },
  PyCharm: {
    label: 'PyCharm',
    value: 'pycharm',
    binName: 'pycharm.sh',
    productCode: 'PCP'
  },
  WebStorm: {
    label: 'WebStorm',
    value: 'webstorm',
    binName: 'webstorm.sh',
    productCode: 'WS'
  },
  Rider: {
    label: 'Rider',
    value: 'rider',
    binName: 'rider.sh',
    productCode: 'RD'
  },
  CLion: {
    label: 'CLion',
    value: 'clion',
    binName: 'clion.sh',
    productCode: 'CL'
  },
  GoLand: {
    label: 'GoLand',
    value: 'goland',
    binName: 'goland.sh',
    productCode: 'GO'
  },
  RubyMine: {
    label: 'RubyMine',
    value: 'rubymine',
    binName: 'rubymine.sh',
    productCode: 'RM'
  },
  PhpStorm: {
    label: 'PhpStorm',
    value: 'phpstorm',
    binName: 'phpstorm.sh',
    productCode: 'PS'
  },
  RustRover: {
    label: 'RustRover',
    value: 'rustrover',
    binName: 'rustrover.sh',
    productCode: 'RR'
  }
};

const runtimeTypeToIDEType = (runtimeType: string): any => {
  switch (runtimeType) {
    // Python
    case 'python':
    case 'django':
    case 'flask':
      return jetbrainsIDEObj.PyCharm;

    // Go
    case 'go':
    case 'gin':
    case 'echo':
    case 'hertz':
    case 'iris':
    case 'chi':
      return jetbrainsIDEObj.GoLand;

    // Frontend and nodejs
    case 'angular':
    case 'ant-design':
    case 'astro':
    case 'chakra-ui':
    case 'express.js':
    case 'react':
    case 'vue':
    case 'react':
    case 'hexo':
    case 'hugo':
    case 'sealaf':
    case 'nuxt3':
    case 'svelte':
    case 'umi':
    case 'vitepress':
    case 'next.js':
    case 'nest.js':
    case 'node.js':
    case 'docusaurus':
      return jetbrainsIDEObj.WebStorm;

    // C/C++
    case 'c':
    case 'cpp':
      return jetbrainsIDEObj.CLion;

    // Java
    case 'java':
    case 'quarkus':
    case 'vert.x':
    case 'spring-boot':
      return jetbrainsIDEObj.IntelliJ;

    // PHP
    case 'php':
    case 'laravel':
      return jetbrainsIDEObj.PhpStorm;

    // Ruby
    case 'ruby':
    case 'rails':
      return jetbrainsIDEObj.RubyMine;

    // Rust
    case 'rust':
    case 'rocket':
      return jetbrainsIDEObj.RustRover;

    // other
    case 'debian-ssh':
    case 'custom':
    default:
      return jetbrainsIDEObj.IntelliJ;
  }
};

export default JetBrainsGuideDrawer;
