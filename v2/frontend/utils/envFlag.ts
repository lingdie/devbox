export const isEnvFlagDisabled = (value: string | undefined) =>
  value?.trim().toLowerCase() === 'false';
