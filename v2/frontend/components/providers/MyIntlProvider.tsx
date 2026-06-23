import React from 'react';
import { getMessages } from 'next-intl/server';
import { NextIntlClientProvider } from 'next-intl';

import { applyBrandNameToMessages, getAppBrandNameFromEnv } from '@/utils/brand';

const IntlProvider = async ({
  children,
  locale
}: {
  children: React.ReactNode;
  locale: string;
}) => {
  const messages = applyBrandNameToMessages(
    await getMessages(),
    getAppBrandNameFromEnv(),
    locale
  );
  return <NextIntlClientProvider messages={messages}>{children}</NextIntlClientProvider>;
};

export default IntlProvider;
