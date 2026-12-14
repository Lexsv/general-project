// Routing accounts in nanodollars. Parse the decimal form used by JSON so
// binary multiplication cannot change which side of a monetary boundary wins.
const places = 9;
function decimal(value: number) {
  if (!Number.isFinite(value) || value < 0)
    throw new RangeError("Invalid USD amount.");
  const [mantissa, exponent = "0"] = value.toString().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  return {
    digits: BigInt(whole + fraction),
    power: Number(exponent) - fraction.length,
  };
}
function scaled(digits: bigint, power: number, roundUp: boolean) {
  if (power >= 0) return digits * 10n ** BigInt(power);
  const divisor = 10n ** BigInt(-power);
  return (digits + (roundUp ? divisor - 1n : 0n)) / divisor;
}
export function moneyUnits(usd: number, rounding: "charge" | "cap" = "charge") {
  const { digits, power } = decimal(usd);
  return scaled(digits, power + places, rounding === "charge");
}
export function unitsToUsd(units: bigint) {
  return Number(units.toString() + "e-" + places);
}
export function remainingUsd(cap: number, consumed: number) {
  const remaining = moneyUnits(cap, "cap") - moneyUnits(consumed);
  return unitsToUsd(remaining > 0n ? remaining : 0n);
}
export function compareQuotes(a: number | undefined, b: number | undefined) {
  if (a === b) return 0;
  if (a === undefined) return 1;
  if (b === undefined) return -1;
  const difference = moneyUnits(a) - moneyUnits(b);
  return difference < 0n ? -1 : difference > 0n ? 1 : 0;
}
// Rates are USD per million tokens. Combine both decimal products before
// rounding the complete quote upward once. Fail closed on a lossy JSON quote.
export function quoteUsd(
  input: number,
  inputRate: number,
  output: number,
  outputRate: number,
) {
  const a = decimal(inputRate),
    b = decimal(outputRate);
  const power = Math.min(a.power, b.power);
  const numerator =
    BigInt(input) * a.digits * 10n ** BigInt(a.power - power) +
    BigInt(output) * b.digits * 10n ** BigInt(b.power - power);
  const units = scaled(numerator, power + places - 6, true);
  const usd = unitsToUsd(units);
  return Number.isFinite(usd) && moneyUnits(usd) === units ? usd : undefined;
}
