export const formatBytes = (bytes?: number) => {
  if (bytes === undefined || !Number.isFinite(bytes) || bytes < 0) return '--';
  if (bytes === 0) return '0 B';

  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
  const exponent = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / 1024 ** exponent;
  const maximumFractionDigits = value >= 10 || exponent === 0 ? 0 : 1;

  return `${value.toFixed(maximumFractionDigits)} ${units[exponent]}`;
};
