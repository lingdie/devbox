export type SliderMark = {
  label: string | number;
  value: number;
};

type NumericSliderMarkOptions = {
  raw?: string;
  fallback: SliderMark[];
  valueScale?: number;
  formatLabel?: (value: number) => string | number;
};

export const parseNumericSliderMarks = ({
  raw,
  fallback,
  valueScale = 1,
  formatLabel = String
}: NumericSliderMarkOptions): SliderMark[] => {
  if (!raw?.trim()) {
    return fallback;
  }

  const values = raw
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0);

  if (values.length === 0) {
    return fallback;
  }

  return values.map((value) => ({
    label: formatLabel(value),
    value: value * valueScale
  }));
};
