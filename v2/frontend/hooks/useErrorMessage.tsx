import { useCallback } from 'react';
import { useTranslations } from 'next-intl';
import { getErrText } from '@/utils/tools';

const isRecord = (value: unknown): value is Record<string, any> =>
  typeof value === 'object' && value !== null;

export const normalizeErrorPayload = (error: any) => {
  if (!isRecord(error)) {
    return error;
  }

  const responseData = error.response?.data;
  if (isRecord(responseData) || typeof responseData === 'string') {
    return responseData;
  }

  return error;
};

const toNumericErrorCode = (value: unknown) =>
  typeof value === 'number' && Number.isInteger(value) ? value : undefined;

export const getNormalizedErrorText = (error: any, defaultMsg: string) =>
  getErrText(normalizeErrorPayload(error), defaultMsg);

export const getErrorCodeFromError = (error: any): number | undefined => {
  if (isRecord(error)) {
    return (
      toNumericErrorCode(error.code) ??
      toNumericErrorCode(error.response?.data?.code) ??
      toNumericErrorCode(error.response?.status) ??
      toNumericErrorCode(error.status)
    );
  }
  return undefined;
};

/**
 * Hook to get translated error messages
 * @returns getErrorMessage function that translates error messages
 */
export const useErrorMessage = () => {
  const t = useTranslations();

  const getErrorMessage = useCallback(
    (error: any, defaultMsg: string) => {
      const normalizedError = normalizeErrorPayload(error);
      const errText = getNormalizedErrorText(error, defaultMsg);
      const translated = t(errText);
      return translated !== errText
        ? translated
        : typeof normalizedError === 'string'
          ? normalizedError
          : errText || t(defaultMsg);
    },
    [t]
  );

  /**
   * Get error code from error object
   * @param error - Error object
   * @returns Error code or undefined
   */
  const getErrorCode = useCallback(getErrorCodeFromError, []);

  return { getErrorMessage, getErrorCode };
};
