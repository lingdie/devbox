import Image from 'next/image';
import { toast } from 'sonner';
import { useTranslations } from 'next-intl';
import { Check, ChevronDown } from 'lucide-react';
import { useCallback, useState, useEffect, useMemo } from 'react';
import { memo } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@labring/sealos-ui/dropdown-menu';
import { Button } from '@labring/sealos-ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@labring/sealos-ui/tooltip';

import { cn } from '@labring/sealos-ui';
import { checkReady } from '@/api/platform';
import { useEnvStore } from '@/stores/env';
import { useGuideStore } from '@/stores/guide';
import { IDEType, useIDEStore } from '@/stores/ide';
import { getSSHConnectionInfo, getDevboxPorts, updateDevboxWebIDEPort } from '@/api/devbox';
import { DevboxStatusMapType } from '@/types/devbox';
import { destroyDriver, startDriver, startConnectIDE } from '@/hooks/driver';

import ToolboxDrawer from './drawers/ToolboxDrawer';
import ZedDrawer from './drawers/ZedDrawer';
import JetBrainsGuideDrawer from './drawers/JetbrainsGuideDrawer';
import { useClientSideValue } from '@/hooks/useClientSideValue';
import { usePathname } from '@/i18n';
import { track } from '@labring/sealos-gtm-sdk';
import { useConfirm } from '@/hooks/useConfirm';
import { isSSHPortReady } from '@/utils/ssh';
import { getWebIDEHost, getWebIDEUrl, isWebIDEReady, WebIDEPortTarget } from '@/utils/webide';

export interface SSHConnectionData {
  devboxName: string;
  runtimeType: string;
  privateKey: string;
  userName: string;
  token: string;
  workingDir: string;
  host: string;
  port: string;
  configHost: string;
}

interface MenuItem {
  value: IDEType | string;
  menuLabel: string;
  group?: string;
  options?: { value: IDEType; menuLabel: string }[];
}

interface IDEButtonProps {
  devboxName: string;
  runtimeType: string;
  sshPort: number;
  status: DevboxStatusMapType;
  leftButtonProps?: React.ComponentProps<typeof Button>;
  rightButtonProps?: React.ComponentProps<typeof Button>;
  isGuide?: boolean;
  className?: string;
}

const WEBIDE_READY_MAX_ATTEMPTS = 15;
const WEBIDE_READY_DELAY_MS = 2000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const closeWebIDEWindow = (webIDEWindow?: Window | null) => {
  if (webIDEWindow && !webIDEWindow.closed) {
    webIDEWindow.close();
  }
};

const navigateWebIDEWindow = (webIDEWindow: Window | null | undefined, webIDEUrl: string) => {
  if (webIDEWindow && !webIDEWindow.closed) {
    webIDEWindow.location.href = webIDEUrl;
    return;
  }

  window.open(webIDEUrl, '_blank');
};

const IDEButton = memo(
  ({
    devboxName,
    runtimeType,
    sshPort,
    status,
    leftButtonProps = {},
    rightButtonProps = {},
    isGuide = false,
    className
  }: IDEButtonProps) => {
    const t = useTranslations();

    const { env } = useEnvStore();
    const { getDevboxIDEByDevboxName, updateDevboxIDE } = useIDEStore();

    const [loading, setLoading] = useState(false);
    const [onOpenToolboxDrawer, setOnOpenToolboxDrawer] = useState(false);
    const [onOpenZedDrawer, setOnOpenZedDrawer] = useState(false);
    const [onOpenJetbrainsModal, setOnOpenJetbrainsModal] = useState(false);
    const [sshConnectionData, setSSHConnectionData] = useState<SSHConnectionData>();

    const currentIDE = getDevboxIDEByDevboxName(devboxName) as IDEType;
    const defaultLeftColumnItems = useMemo(
      () => getLeftColumnItems(env.currencySymbol),
      [env.currencySymbol]
    );
    const defaultRightColumnItems = useMemo(
      () => getRightColumnItems(env.currencySymbol, env.enableWebideFeature),
      [env.currencySymbol, env.enableWebideFeature]
    );
    const { leftColumnItems, rightColumnItems } = useMemo(
      () =>
        getVisibleIDEColumnItems({
          leftColumnItems: defaultLeftColumnItems,
          rightColumnItems: defaultRightColumnItems,
          enabledIDEs: env.enabledIDEs
        }),
      [defaultLeftColumnItems, defaultRightColumnItems, env.enabledIDEs]
    );
    const visibleIDEValues = useMemo(
      () => getMenuItemIDEValues([...leftColumnItems, ...rightColumnItems]),
      [leftColumnItems, rightColumnItems]
    );
    const selectedIDE = visibleIDEValues.includes(currentIDE)
      ? currentIDE
      : visibleIDEValues[0] || DEFAULT_IDE;
    const showLeftColumn = leftColumnItems.length > 0;
    const showRightColumn = rightColumnItems.length > 0;
    const { guideIDE, setGuideIDE } = useGuideStore();

    const { openConfirm, ConfirmChild } = useConfirm({
      title: 'prompt',
      content: 'webide_fee_warning',
      contentParams: { port: env.webIdePort },
      confirmText: 'confirm',
      cancelText: 'cancel'
    });

    const waitForWebIDEReady = useCallback(
      async (host: string) => {
        for (let attempt = 0; attempt < WEBIDE_READY_MAX_ATTEMPTS; attempt += 1) {
          try {
            const readyResults = await checkReady(devboxName);
            if (isWebIDEReady(readyResults, host)) {
              return true;
            }
          } catch (error) {
            console.error('Failed to check Web IDE readiness:', error);
          }

          if (attempt < WEBIDE_READY_MAX_ATTEMPTS - 1) {
            await sleep(WEBIDE_READY_DELAY_MS);
          }
        }

        return false;
      },
      [devboxName]
    );

    const openWebIDEWhenReady = useCallback(
      async (target: WebIDEPortTarget, pendingWindow?: Window | null) => {
        const webIDEHost = getWebIDEHost(target, env.ingressDomain);
        const webIDEUrl = getWebIDEUrl(target, env.ingressDomain);
        const webIDEWindow = pendingWindow ?? window.open('', '_blank');

        if (!webIDEHost || !webIDEUrl) {
          closeWebIDEWindow(webIDEWindow);
          toast.error('Failed to create Web IDE network');
          return;
        }

        toast.info('Preparing Web IDE...');
        const ready = await waitForWebIDEReady(webIDEHost);
        if (!ready) {
          closeWebIDEWindow(webIDEWindow);
          toast.error('Web IDE is still preparing. Please try again later.');
          return;
        }

        navigateWebIDEWindow(webIDEWindow, webIDEUrl);
      },
      [env.ingressDomain, waitForWebIDEReady]
    );

    const handleGotoIDE = useCallback(
      async (currentIDE: IDEType = 'cursor') => {
        track({
          event: 'deployment_action',
          event_type: 'ide_open',
          module: 'devbox',
          context: 'app',
          method: currentIDE
        } as any);
        setGuideIDE(true);
        destroyDriver();

        setLoading(true);

        try {
          if (currentIDE === 'webide') {
            const portsResponse = await getDevboxPorts(devboxName);
            const existingPorts = portsResponse.ports || [];
            const webIdePortConfig = existingPorts.find((p) => p.number === env.webIdePort);

            if (
              webIdePortConfig &&
              webIdePortConfig.exposesPublicDomain &&
              webIdePortConfig.publicDomain
            ) {
              await openWebIDEWhenReady(webIdePortConfig);
              return;
            }

            const executeWebIDE = async () => {
              const pendingWindow = window.open('', '_blank');

              try {
                toast.info('Creating Web IDE network...');
                const response = await updateDevboxWebIDEPort(devboxName, env.webIdePort);

                if (response.publicDomain) {
                  await openWebIDEWhenReady(
                    {
                      exposesPublicDomain: true,
                      publicDomain: response.publicDomain
                    },
                    pendingWindow
                  );
                } else {
                  closeWebIDEWindow(pendingWindow);
                  toast.error('Failed to create Web IDE network');
                }
              } catch (error: any) {
                console.error(error, '==');
                closeWebIDEWindow(pendingWindow);
                toast.error(error?.message || 'Failed to create Web IDE network');
              }
            };

            openConfirm(executeWebIDE)();
            return;
          }

          if (!isSSHPortReady(sshPort)) {
            toast.error(t('ssh_port_not_ready'));
            return;
          }

          if (currentIDE !== 'gateway' && currentIDE !== 'toolbox' && currentIDE !== 'zed') {
            toast.info(t('opening_ide'));
          }

          const { base64PrivateKey, userName, workingDir, token } = await getSSHConnectionInfo({
            devboxName
          });
          const sshPrivateKey = Buffer.from(base64PrivateKey, 'base64').toString('utf-8');

          setSSHConnectionData({
            devboxName,
            runtimeType,
            privateKey: sshPrivateKey,
            userName,
            token,
            workingDir,
            host: env.sshDomain,
            port: sshPort.toString(),
            configHost: `${env.sshDomain}_${env.namespace}_${devboxName}`
          });

          if (currentIDE === 'gateway') {
            setOnOpenJetbrainsModal(true);
            return;
          } else if (currentIDE === 'toolbox') {
            setOnOpenToolboxDrawer(true);
            return;
          } else if (currentIDE === 'zed') {
            setOnOpenZedDrawer(true);
            return;
          }

          const idePrefix = ideObj[currentIDE].prefix;
          const fullUri = `${idePrefix}labring.devbox-aio?sshDomain=${encodeURIComponent(
            `${userName}@${env.sshDomain}`
          )}&sshPort=${encodeURIComponent(sshPort)}&base64PrivateKey=${encodeURIComponent(
            base64PrivateKey
          )}&sshHostLabel=${encodeURIComponent(
            `${env.sshDomain}_${env.namespace}_${devboxName}`
          )}&workingDir=${encodeURIComponent(workingDir)}&token=${encodeURIComponent(token)}`;
          window.location.href = fullUri;
        } catch (error: any) {
          console.error(error, '==');
          toast.error(error?.message || 'Failed to open IDE');
        } finally {
          setLoading(false);
        }
      },
      [
        t,
        devboxName,
        runtimeType,
        env.sshDomain,
        env.namespace,
        env.webIdePort,
        sshPort,
        setGuideIDE,
        openConfirm,
        openWebIDEWhenReady
      ]
    );

    const [isMenuOpen, setIsMenuOpen] = useState(false);

    const isClientSide = useClientSideValue(true);
    const pathname = usePathname();
    useEffect(() => {
      if (!guideIDE && isClientSide && pathname.includes('/devbox/detail')) {
        startDriver(startConnectIDE(t, () => handleGotoIDE(selectedIDE)));
      }
    }, [guideIDE, isClientSide, t, pathname, handleGotoIDE, selectedIDE]);

    return (
      <div className="!overflow-visible">
        <div className={cn('ide-button flex min-w-fit', className)}>
          {/* left button */}
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                variant="secondary"
                className="w-32 rounded-r-none px-2"
                onClick={() => handleGotoIDE(selectedIDE)}
                disabled={status.value !== 'Running' || loading}
                {...leftButtonProps}
              >
                <div className="flex w-full items-center justify-center gap-1.5">
                  <Image
                    width={18}
                    height={18}
                    alt={selectedIDE}
                    src={`/images/ide/${selectedIDE}.svg`}
                  />
                  <span>{ideObj[selectedIDE]?.label}</span>
                </div>
              </Button>
            </TooltipTrigger>
            <TooltipContent side="bottom">
              <p>{t('ide_tooltip')}</p>
            </TooltipContent>
          </Tooltip>

          {/* right button */}
          <DropdownMenu open={isGuide || isMenuOpen} onOpenChange={setIsMenuOpen}>
            <DropdownMenuTrigger asChild>
              <Button
                variant="secondary"
                className="rounded-l-none"
                disabled={status.value !== 'Running' || loading}
                {...rightButtonProps}
              >
                <ChevronDown className="h-4 w-4" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="p-1.5" align="end">
              <div className="flex">
                {/* left column */}
                {showLeftColumn && (
                  <div
                    className={cn(
                      'space-y-1',
                      env.currencySymbol === 'usd' ? 'w-[160px]' : 'w-[230px]'
                    )}
                  >
                    {leftColumnItems.map((item) =>
                      item.group ? (
                        <div key={item.value} className="flex gap-1">
                          {item.options?.map((option, index) => (
                            <div key={option.value} className="flex items-center">
                              <DropdownMenuItem
                                className={cn(
                                  index === 0 ? 'w-[140px]' : 'w-[80px]',
                                  'text-zinc-600',
                                  index === 0 && 'pl-2 pr-1',
                                  index === 1 && 'pr-2 text-zinc-600',
                                  selectedIDE === option.value && 'text-zinc-900'
                                )}
                                onClick={() => {
                                  updateDevboxIDE(option.value, devboxName);
                                  handleGotoIDE(option.value);
                                }}
                              >
                                <div className="flex items-center gap-1.5">
                                  <Image
                                    width={18}
                                    height={18}
                                    alt={option.value}
                                    src={`/images/ide/${option.value}.svg`}
                                  />
                                  <span className="whitespace-nowrap text-sm">
                                    {option.menuLabel}
                                  </span>
                                  {selectedIDE === option.value && (
                                    <Check className="h-4 w-4 text-blue-600" />
                                  )}
                                </div>
                              </DropdownMenuItem>
                              {index === 0 && <div className="ml-1 h-3 w-0.5 bg-gray-200"></div>}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <DropdownMenuItem
                          key={item.value}
                          className={cn(
                            'h-9 justify-between text-zinc-600',
                            selectedIDE === item.value && 'text-zinc-900'
                          )}
                          onClick={() => {
                            updateDevboxIDE(item.value as IDEType, devboxName);
                            handleGotoIDE(item.value as IDEType);
                          }}
                        >
                          <div className="flex items-center gap-1.5">
                            <Image
                              width={18}
                              height={18}
                              alt={item.value}
                              src={`/images/ide/${item.value}.svg`}
                            />
                            <span>{item?.menuLabel}</span>
                          </div>
                          {selectedIDE === item.value && (
                            <Check className="h-4 w-4 text-blue-600" />
                          )}
                        </DropdownMenuItem>
                      )
                    )}
                  </div>
                )}
                {/* vertical divider */}
                {showLeftColumn && showRightColumn && (
                  <div className="mx-1.5 w-px bg-gray-200"></div>
                )}
                {/* right column */}
                {showRightColumn && (
                  <div className="w-[230px] space-y-1">
                    {rightColumnItems.map((item) =>
                      item.group ? (
                        <div key={item.value} className="flex gap-1">
                          {item.options?.map((option, index) => (
                            <div key={option.value} className="flex items-center">
                              <DropdownMenuItem
                                className={cn(
                                  'w-[110px] text-zinc-600',
                                  index === 0 && 'pl-2 pr-1',
                                  index === 1 && 'pr-2 text-zinc-600',
                                  selectedIDE === option.value && 'text-zinc-900'
                                )}
                                onClick={() => {
                                  updateDevboxIDE(option.value, devboxName);
                                  handleGotoIDE(option.value);
                                }}
                              >
                                <div className="flex items-center gap-1.5">
                                  <Image
                                    width={18}
                                    height={18}
                                    alt={option.value}
                                    src={`/images/ide/${option.value}.svg`}
                                  />
                                  <span className="whitespace-nowrap">{option.menuLabel}</span>
                                  {selectedIDE === option.value && (
                                    <Check className="h-4 w-4 text-blue-600" />
                                  )}
                                </div>
                              </DropdownMenuItem>
                              {index === 0 && <div className="ml-1 h-3 w-0.5 bg-gray-200"></div>}
                            </div>
                          ))}
                        </div>
                      ) : (
                        <DropdownMenuItem
                          key={item.value}
                          className={cn(
                            'h-9 justify-between text-zinc-600',
                            selectedIDE === item.value && 'text-zinc-900'
                          )}
                          onClick={() => {
                            updateDevboxIDE(item.value as IDEType, devboxName);
                            handleGotoIDE(item.value as IDEType);
                          }}
                        >
                          <div className="flex items-center gap-1.5">
                            <Image
                              width={18}
                              height={18}
                              alt={item.value}
                              src={`/images/ide/${item.value}.svg`}
                            />
                            <span>{item?.menuLabel}</span>
                          </div>
                          {selectedIDE === item.value && (
                            <Check className="h-4 w-4 text-blue-600" />
                          )}
                        </DropdownMenuItem>
                      )
                    )}
                  </div>
                )}
              </div>
            </DropdownMenuContent>
          </DropdownMenu>

          {!!sshConnectionData && (
            <JetBrainsGuideDrawer
              open={onOpenJetbrainsModal}
              onSuccess={() => {}}
              onClose={() => setOnOpenJetbrainsModal(false)}
              sshConnectionData={sshConnectionData}
            />
          )}
          {!!sshConnectionData && (
            <ToolboxDrawer
              open={onOpenToolboxDrawer}
              onClose={() => setOnOpenToolboxDrawer(false)}
              sshConnectionData={sshConnectionData}
            />
          )}
          {!!sshConnectionData && (
            <ZedDrawer
              open={onOpenZedDrawer}
              onClose={() => setOnOpenZedDrawer(false)}
              sshConnectionData={sshConnectionData}
            />
          )}
        </div>
        <ConfirmChild />
      </div>
    );
  },
  (prevProps, nextProps) => {
    // Only re-render if these props change
    return (
      prevProps.devboxName === nextProps.devboxName &&
      prevProps.runtimeType === nextProps.runtimeType &&
      prevProps.sshPort === nextProps.sshPort &&
      prevProps.status.value === nextProps.status.value &&
      prevProps.isGuide === nextProps.isGuide
    );
  }
);

// Add display name for debugging purposes
IDEButton.displayName = 'IDEButton';

export const ideObj = {
  vscode: {
    label: 'VSCode',
    prefix: 'vscode://'
  },
  webide: {
    label: 'Online',
    prefix: '-'
  },
  vscodeInsiders: {
    label: 'Insiders',
    prefix: 'vscode-insiders://'
  },
  cursor: {
    label: 'Cursor',
    prefix: 'cursor://'
  },
  windsurf: {
    label: 'Windsurf',
    prefix: 'windsurf://'
  },
  kiro: {
    label: 'Kiro',
    prefix: 'kiro://'
  },
  qoder: {
    label: 'Qoder',
    prefix: 'qoder://'
  },
  codebuddy: {
    label: 'CodeBuddy',
    prefix: 'codebuddy://'
  },
  codebuddyCN: {
    label: 'CodeBuddy CN',
    prefix: 'codebuddycn://'
  },
  lingma: {
    label: 'Lingma',
    prefix: 'lingma://'
  },
  trae: {
    label: 'Trae',
    prefix: 'trae://'
  },
  traeCN: {
    label: 'Trae CN',
    prefix: 'trae-cn://'
  },
  toolbox: {
    label: 'Toolbox',
    prefix: '-'
  },
  gateway: {
    label: 'Gateway',
    prefix: '-'
  },
  zed: {
    label: 'Zed',
    prefix: 'zed://'
  },
  antigravity: {
    label: 'Antigravity',
    prefix: 'antigravity://'
  }
} as const;

const DEFAULT_IDE: IDEType = 'vscode';
const allIDEValues = Object.keys(ideObj) as IDEType[];
const ideValueMap = new Map(allIDEValues.map((value) => [value.toLowerCase(), value]));

const parseEnabledIDEs = (enabledIDEs?: string): Set<IDEType> | undefined => {
  const values = (enabledIDEs || '')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);

  if (values.length === 0) {
    return undefined;
  }

  const ideValues = values
    .map((value) => ideValueMap.get(value.toLowerCase()))
    .filter((value): value is IDEType => Boolean(value));

  return ideValues.length > 0 ? new Set(ideValues) : undefined;
};

const filterMenuItemsByIDEValues = (
  items: MenuItem[],
  enabledIDEValues: Set<IDEType> | undefined
): MenuItem[] => {
  if (!enabledIDEValues) {
    return items;
  }

  return items.flatMap((item) => {
    if (item.options) {
      const options = item.options.filter((option) => enabledIDEValues.has(option.value));

      if (options.length === 0) {
        return [];
      }

      if (options.length === 1) {
        return {
          value: options[0].value,
          menuLabel: options[0].menuLabel
        };
      }

      return {
        ...item,
        options
      };
    }

    return enabledIDEValues.has(item.value as IDEType) ? item : [];
  });
};

const getVisibleIDEColumnItems = ({
  leftColumnItems,
  rightColumnItems,
  enabledIDEs
}: {
  leftColumnItems: MenuItem[];
  rightColumnItems: MenuItem[];
  enabledIDEs?: string;
}): { leftColumnItems: MenuItem[]; rightColumnItems: MenuItem[] } => {
  const enabledIDEValues = parseEnabledIDEs(enabledIDEs);
  const filteredLeftColumnItems = filterMenuItemsByIDEValues(leftColumnItems, enabledIDEValues);
  const filteredRightColumnItems = filterMenuItemsByIDEValues(rightColumnItems, enabledIDEValues);

  if (filteredLeftColumnItems.length === 0 && filteredRightColumnItems.length === 0) {
    return { leftColumnItems, rightColumnItems };
  }

  return {
    leftColumnItems: filteredLeftColumnItems,
    rightColumnItems: filteredRightColumnItems
  };
};

const getMenuItemIDEValues = (items: MenuItem[]): IDEType[] =>
  items.flatMap((item) => item.options?.map((option) => option.value) || [item.value as IDEType]);

const getLeftColumnItems = (currencySymbol: string): MenuItem[] => {
  if (currencySymbol === 'usd') {
    return [
      { value: 'zed', menuLabel: 'Zed' },
      { value: 'antigravity', menuLabel: 'Antigravity' },
      { value: 'kiro', menuLabel: 'Kiro' },
      { value: 'windsurf', menuLabel: 'Windsurf' }
    ];
  }

  return [
    { value: 'zed', menuLabel: 'Zed' },
    { value: 'antigravity', menuLabel: 'Antigravity' },
    { value: 'kiro', menuLabel: 'Kiro' },
    { value: 'qoder', menuLabel: 'Qoder' },
    {
      value: 'trae-group',
      menuLabel: 'Trae',
      group: 'trae',
      options: [
        { value: 'trae' as IDEType, menuLabel: 'Trae' },
        { value: 'traeCN' as IDEType, menuLabel: 'CN' }
      ]
    },
    {
      value: 'codebuddy-group',
      menuLabel: 'CodeBuddy',
      group: 'codebuddy',
      options: [
        { value: 'codebuddy' as IDEType, menuLabel: 'CodeBuddy' },
        { value: 'codebuddyCN' as IDEType, menuLabel: 'CN' }
      ]
    }
  ];
};
const getRightColumnItems = (currencySymbol: string, enableWebideFeature: string): MenuItem[] => {
  if (currencySymbol === 'usd') {
    return [
      { value: 'cursor', menuLabel: 'Cursor' },
      { value: 'vscode', menuLabel: 'VS Code' },
      { value: 'vscodeInsiders', menuLabel: 'Insiders' },
      {
        value: 'jetbrains-group',
        menuLabel: 'JetBrains',
        group: 'jetbrains',
        options: [
          { value: 'toolbox' as IDEType, menuLabel: 'Toolbox' },
          { value: 'gateway' as IDEType, menuLabel: 'Gateway' }
        ]
      }
    ];
  }

  const vscodeGroup: MenuItem = {
    value: 'vscode-group',
    menuLabel: 'VSCode',
    group: 'vscode',
    options:
      enableWebideFeature === 'true'
        ? [
            { value: 'vscode' as IDEType, menuLabel: 'VS Code' },
            { value: 'webide' as IDEType, menuLabel: 'Online' }
          ]
        : [{ value: 'vscode' as IDEType, menuLabel: 'VS Code' }]
  };

  const items: MenuItem[] = [
    { value: 'cursor', menuLabel: 'Cursor' },
    vscodeGroup,
    { value: 'vscodeInsiders', menuLabel: 'Insiders' },
    { value: 'lingma', menuLabel: 'Lingma' },
    { value: 'windsurf', menuLabel: 'Windsurf' },
    {
      value: 'jetbrains-group',
      menuLabel: 'JetBrains',
      group: 'jetbrains',
      options: [
        { value: 'toolbox' as IDEType, menuLabel: 'Toolbox' },
        { value: 'gateway' as IDEType, menuLabel: 'Gateway' }
      ]
    }
  ];

  return items.map((item) => {
    if (item.options && item.options.length === 1) {
      return {
        value: item.options[0].value,
        menuLabel: item.options[0].menuLabel
      };
    }
    return item;
  });
};

export default IDEButton;
