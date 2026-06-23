export const DEFAULT_APP_BRAND_NAME = 'DevBox';

const RESERVED_MESSAGE_CHARS = /[{}<>]/g;
const CJK_CHARACTER = /[\u3400-\u9fff\uf900-\ufaff]/u;
const CJK_BRAND_LEFT_BOUNDARY = /([\u3400-\u9fff\uf900-\ufaff])\s+\{brandName\}/gu;
const CJK_BRAND_RIGHT_BOUNDARY = /\{brandName\}\s+([\u3400-\u9fff\uf900-\ufaff])/gu;

export const normalizeAppBrandName = (value?: string | null) => {
  const brandName = value?.trim().replace(RESERVED_MESSAGE_CHARS, '');
  return brandName || DEFAULT_APP_BRAND_NAME;
};

export const getAppBrandNameFromEnv = () => normalizeAppBrandName(process.env.APP_BRAND_NAME);

const shouldTightenCjkBrandSpacing = (brandName: string, locale?: string) =>
  locale?.toLowerCase().startsWith('zh') && CJK_CHARACTER.test(brandName);

const applyBrandNameToMessage = (message: string, brandName: string, locale?: string) => {
  const formattedMessage = shouldTightenCjkBrandSpacing(brandName, locale)
    ? message
        .replace(CJK_BRAND_LEFT_BOUNDARY, '$1{brandName}')
        .replace(CJK_BRAND_RIGHT_BOUNDARY, '{brandName}$1')
    : message;

  return formattedMessage.replaceAll('{brandName}', brandName);
};

export const applyBrandNameToMessages = <T>(messages: T, brandName: string, locale?: string): T => {
  if (typeof messages === 'string') {
    return applyBrandNameToMessage(messages, brandName, locale) as T;
  }

  if (!messages || typeof messages !== 'object') {
    return messages;
  }

  if (Array.isArray(messages)) {
    return messages.map((item) => applyBrandNameToMessages(item, brandName, locale)) as T;
  }

  return Object.fromEntries(
    Object.entries(messages).map(([key, value]) => [
      key,
      applyBrandNameToMessages(value, brandName, locale)
    ])
  ) as T;
};
