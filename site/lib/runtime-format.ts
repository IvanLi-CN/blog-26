const runtimeUnits = [
  { threshold: 1_000_000_000_000, suffix: "T" },
  { threshold: 1_000_000_000, suffix: "B" },
  { threshold: 1_000_000, suffix: "M" },
  { threshold: 1_000, suffix: "K" },
] as const;

const plainNumberFormatter = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 3,
  useGrouping: false,
});

const formatPlainValue = (value: number, maximumFractionDigits: number) =>
  new Intl.NumberFormat("en-US", {
    maximumFractionDigits,
    useGrouping: false,
  }).format(value);

const formatScaledValue = (value: number, unitIndex: number, maximumFractionDigits: number) => {
  const unit = runtimeUnits[unitIndex];
  const scaledValue = unit ? value / unit.threshold : value;
  const formattedValue = new Intl.NumberFormat("en-US", {
    maximumFractionDigits,
    useGrouping: false,
  }).format(scaledValue);
  return `${formattedValue}${unit?.suffix ?? ""}`;
};

export function splitRuntimeValue(
  value: number
): { significand: string; exponent: string; unit: string } | null {
  if (!Number.isFinite(value)) return null;

  const absoluteValue = Math.abs(value);
  let unitIndex = runtimeUnits.findIndex(({ threshold }) => absoluteValue >= threshold);
  if (unitIndex < 0) return null;

  while (unitIndex > 0) {
    const unit = runtimeUnits[unitIndex];
    const scaledValue = unit ? absoluteValue / unit.threshold : absoluteValue;
    if (Number(scaledValue.toFixed(2)) < 1000) break;
    unitIndex -= 1;
  }

  const formatted = formatScaledValue(Math.abs(value), unitIndex, 2);
  const unit = runtimeUnits[unitIndex].suffix;
  const significand =
    value < 0 ? `-${formatted.slice(0, -unit.length)}` : formatted.slice(0, -unit.length);
  return { significand, exponent: unit, unit };
}

export function formatRuntimeValue(value: number): string {
  if (!Number.isFinite(value)) return "0";

  const absoluteValue = Math.abs(value);
  let unitIndex = runtimeUnits.findIndex(({ threshold }) => absoluteValue >= threshold);
  if (unitIndex < 0) unitIndex = runtimeUnits.length;

  while (unitIndex > 0) {
    const unit = runtimeUnits[unitIndex];
    const scaledValue = unit ? absoluteValue / unit.threshold : absoluteValue;
    if (Number(scaledValue.toFixed(2)) < 1000) break;
    unitIndex -= 1;
  }

  const formattedValue =
    unitIndex === runtimeUnits.length
      ? plainNumberFormatter.format(value)
      : formatScaledValue(Math.abs(value) * (value < 0 ? -1 : 1), unitIndex, 2);
  return value < 0 && !formattedValue.startsWith("-") ? `-${formattedValue}` : formattedValue;
}

export function getRuntimeValueCandidates(value: number): string[] {
  if (!Number.isFinite(value)) return ["0"];

  const absoluteValue = Math.abs(value);
  const baseUnitIndex = runtimeUnits.findIndex(({ threshold }) => absoluteValue >= threshold);
  const normalizedBaseUnitIndex = baseUnitIndex < 0 ? runtimeUnits.length : baseUnitIndex;
  const unitIndexes = [
    normalizedBaseUnitIndex,
    ...Array.from(
      { length: normalizedBaseUnitIndex },
      (_, index) => normalizedBaseUnitIndex - index - 1
    ),
  ];
  const candidates: string[] = [];

  for (const unitIndex of unitIndexes) {
    const unit = runtimeUnits[unitIndex];
    const scaledValue = unit ? absoluteValue / unit.threshold : absoluteValue;
    const precisions = unitIndex === runtimeUnits.length ? [3, 2, 1, 0] : [2, 1, 0];
    for (const maximumFractionDigits of precisions) {
      const roundedValue = Number(scaledValue.toFixed(maximumFractionDigits));
      if (unit && roundedValue >= 1000) continue;
      if (unit && unitIndex < normalizedBaseUnitIndex && roundedValue < 1) continue;
      const formattedValue =
        unitIndex === runtimeUnits.length
          ? formatPlainValue(value, maximumFractionDigits)
          : formatScaledValue(
              Math.abs(value) * (value < 0 ? -1 : 1),
              unitIndex,
              maximumFractionDigits
            );
      const candidate =
        value < 0 && !formattedValue.startsWith("-") ? `-${formattedValue}` : formattedValue;
      if (!candidates.includes(candidate)) candidates.push(candidate);
    }
  }

  return candidates.length ? candidates : [formatRuntimeValue(value)];
}
