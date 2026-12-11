/**
 * The one place where prices meet amounts. Everything is exact integer maths on `bigint`:
 * token amounts are base units, USD values are micro-dollars (1e-6 USD), shares are basis points.
 * Prices arrive as decimal strings (CoinGecko) and are parsed exactly, never through a float.
 * All divisions round down, so derived amounts never exceed what the inputs support.
 */

export type Decimal = { units: bigint; scale: number };

const MICRO = 1_000_000n;
const BPS = 10_000n;
/** Bounds untrusted input: no real price or amount needs more than 40 digits of scale. */
const MAX_SCALE = 40;
const DECIMAL_RE = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/** Parses a non-negative decimal string (plain or exponent form) into units / 10^scale. */
export function parseDecimal(input: string): Decimal {
  if (typeof input !== "string") throw new Error("not a decimal: expected a string");
  if (input.length > 64) throw new Error(`decimal out of range: "${input.trim().slice(0, 20)}…"`);
  const text = input.trim();
  const match = DECIMAL_RE.exec(text);
  const [, whole = "", fraction = "", exponent = "0"] = match ?? [];
  if (!match || whole + fraction === "") throw new Error(`not a decimal: "${input}"`);
  const digits = BigInt(whole + fraction);
  const scale = fraction.length - Number(exponent);
  if (Math.abs(scale) > MAX_SCALE) throw new Error(`decimal out of range: "${input}"`);
  return scale >= 0 ? { units: digits, scale } : { units: digits * pow10(-scale), scale: 0 };
}

/** USD value of a token amount, in micro-dollars, rounded down. */
export function valueMicroUsd(amount: bigint, decimals: number, priceUsd: string): bigint {
  if (amount < 0n) throw new Error("amount must not be negative");
  const price = parseDecimal(priceUsd);
  return (amount * price.units * MICRO) / (pow10(decimals) * pow10(price.scale));
}

/** Token base units worth `microUsd` at `priceUsd`, rounded down. */
export function microUsdToBaseUnits(microUsd: bigint, decimals: number, priceUsd: string): bigint {
  if (microUsd < 0n) throw new Error("value must not be negative");
  const price = parseDecimal(priceUsd);
  if (price.units === 0n) throw new Error("price must be positive");
  return (microUsd * pow10(decimals) * pow10(price.scale)) / (MICRO * price.units);
}

/** Share of `part` in `total` in basis points (10000 = 100%), rounded down. */
export function shareBps(part: bigint, total: bigint): bigint {
  if (part < 0n || total < 0n || part > total) throw new Error("share needs 0 <= part <= total");
  return total === 0n ? 0n : (part * BPS) / total;
}

/** Parses a USD amount from config (e.g. "20000") into micro-dollars, rounded down. */
export function parseUsdToMicro(usd: string): bigint {
  const { units, scale } = parseDecimal(usd);
  return (units * MICRO) / pow10(scale);
}

/** "$1,234.56" (rounded down to the cent). */
export function formatMicroUsd(microUsd: bigint): string {
  if (microUsd < 0n) throw new Error("value must not be negative");
  const cents = microUsd / 10_000n;
  return `$${groupThousands(cents / 100n)}.${(cents % 100n).toString().padStart(2, "0")}`;
}

/** Base units as a human token amount: "1,000", "1.5", "0.00005". */
export function formatUnits(amount: bigint, decimals: number): string {
  if (amount < 0n) throw new Error("amount must not be negative");
  const base = pow10(decimals);
  const fraction = (amount % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const whole = groupThousands(amount / base);
  return fraction ? `${whole}.${fraction}` : whole;
}

function groupThousands(value: bigint): string {
  return value.toString().replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

/** Token decimals are a u8 on Solana; decimal scales are capped at MAX_SCALE. */
const MAX_POW10 = 255;

function pow10(exponent: number): bigint {
  if (!Number.isInteger(exponent) || exponent < 0 || exponent > MAX_POW10)
    throw new Error("exponent must be an integer 0..255");
  return 10n ** BigInt(exponent);
}
