export type CustomScript = {
  src: string;
};

function isCustomScript(value: unknown): value is CustomScript {
  return (
    typeof value === 'object' &&
    value !== null &&
    !Array.isArray(value) &&
    typeof (value as { src?: unknown }).src === 'string' &&
    (value as { src: string }).src.trim().length > 0
  );
}

export function parseCustomScripts(rawValue: string | undefined): CustomScript[] {
  const value = rawValue?.trim();
  if (!value) {
    return [];
  }

  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed.filter(isCustomScript) : [];
  } catch (error) {
    console.error('Invalid CUSTOM_SCRIPTS configuration:', error);
    return [];
  }
}
