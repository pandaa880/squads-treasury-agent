/**
 * The one place where prices meet amounts. Everything is exact integer maths on `bigint`:
 * token amounts are base units, USD values are micro-dollars (1e-6 USD), shares are basis points.
 * Prices arrive as decimal strings (CoinGecko) and are parsed exactly, never through a float.
 * Divisions round down, so derived values never exceed what the inputs support; the `Ceil`
 * conversion rounds up on purpose, for amounts that must cover a need (callers cap by balance).
 */

export type Decimal = { units: bigint; scale: number };

const MICRO = 1_000_000n;
const BPS = 10_000n;
/**
 * Digits kept after the decimal point. CoinGecko sends prices with 60+ fraction digits (see the JUP
 * fixture); digits past this are dropped (rounded down), which is far below any amount we move.
 */
const MAX_SCALE = 40;
/** Bounds untrusted input length (observed: prices ~65 characters, `total_reserve_in_usd` ~150). */
const MAX_INPUT_LENGTH = 256;
const DECIMAL_RE = /^(\d*)(?:\.(\d*))?(?:[eE]([+-]?\d+))?$/;

/**
 * Parses a non-negative decimal string (plain or exponent form) into units / 10^scale.
 * More than MAX_SCALE fraction digits are truncated (rounded down); values above 10^MAX_SCALE throw.
 */
export function parseDecimal(input: string): Decimal {
  if (typeof input !== "string") throw new Error("not a decimal: expected a string");
  if (input.length > MAX_INPUT_LENGTH)
    throw new Error(`decimal out of range: "${input.trim().slice(0, 20)}…"`);
  const text = input.trim();
  const match = DECIMAL_RE.exec(text);
  const [, whole = "", fraction = "", exponent = "0"] = match ?? [];
  if (!match || whole + fraction === "") throw new Error(`not a decimal: "${input}"`);
  const digits = BigInt(whole + fraction);
  const scale = fraction.length - Number(exponent);
  if (scale < -MAX_SCALE) throw new Error(`decimal out of range: "${input}"`);
  return checkMagnitude(truncate(digits, scale, whole.length + fraction.length), input);
}

/** units / 10^scale → at most MAX_SCALE fraction digits, rounded down. */
function truncate(digits: bigint, scale: number, digitCount: number): Decimal {
  if (scale < 0) return { units: digits * pow10(-scale), scale: 0 };
  if (scale <= MAX_SCALE) return { units: digits, scale };
  const excess = scale - MAX_SCALE;
  // Dropping more digits than the number has leaves 0 (also covers huge negative exponents).
  if (excess > digitCount) return { units: 0n, scale: MAX_SCALE };
  // excess <= digitCount <= MAX_INPUT_LENGTH, so this power is bounded.
  return { units: digits / 10n ** BigInt(excess), scale: MAX_SCALE };
}

/** Rejects values above 10^MAX_SCALE: no real price or amount is that large. */
function checkMagnitude(value: Decimal, input: string): Decimal {
  if (value.units > pow10(MAX_SCALE + value.scale))
    throw new Error(`decimal out of range: "${input.trim().slice(0, 20)}…"`);
  return value;
}

/** Exact comparison of two decimal strings: -1, 0 or 1. */
export function compareDecimal(a: string, b: string): -1 | 0 | 1 {
  const x = parseDecimal(a);
  const y = parseDecimal(b);
  const left = x.units * pow10(MAX_SCALE - x.scale);
  const right = y.units * pow10(MAX_SCALE - y.scale);
  return left === right ? 0 : left > right ? 1 : -1;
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

/**
 * Token base units worth at least `microUsd` at `priceUsd`, rounded up. Used where an amount must
 * cover a need (a runway shortfall, an excess to move); callers cap it by the available balance.
 */
export function microUsdToBaseUnitsCeil(
  microUsd: bigint,
  decimals: number,
  priceUsd: string,
): bigint {
  if (microUsd < 0n) throw new Error("value must not be negative");
  const price = parseDecimal(priceUsd);
  if (price.units === 0n) throw new Error("price must be positive");
  return ceilDiv(microUsd * pow10(decimals) * pow10(price.scale), MICRO * price.units);
}

/** ceil(numerator / denominator) for numerator >= 0, denominator > 0. */
export function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  if (numerator < 0n || denominator <= 0n) throw new Error("ceilDiv needs n >= 0 and d > 0");
  return (numerator + denominator - 1n) / denominator;
}

/**
 * Share of `part` in `total` in basis points (10000 = 100%), rounded down. Policy breaches report
 * shares rounded up (`ceilDiv`) instead, so a breach never reads as "at" the cap.
 */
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

/** Significant fraction digits a displayed price keeps (display only; maths uses the exact string). */
export const PRICE_DISPLAY_DIGITS = 8;

/**
 * A price for display: exact decimal text cut (rounded down) to 8 significant fraction digits,
 * counted after the fraction's leading zeros. "0.00002345678912" → "0.000023456789";
 * "1.123456789" → "1.12345678"; trailing zeros dropped.
 */
export function formatPrice(price: string): string {
  const { units, scale } = parseDecimal(price);
  const text = units.toString().padStart(scale + 1, "0");
  const whole = text.slice(0, text.length - scale);
  const fraction = text.slice(text.length - scale);
  const leadingZeros = /^0*/.exec(fraction)![0].length;
  const kept = fraction.slice(0, leadingZeros + PRICE_DISPLAY_DIGITS).replace(/0+$/, "");
  return kept ? `${groupThousands(BigInt(whole))}.${kept}` : groupThousands(BigInt(whole));
}

/** Basis points as a percentage: 3000n → "30.00%", 1n → "0.01%". */
export function formatBps(bps: bigint): string {
  if (bps < 0n) throw new Error("bps must not be negative");
  return `${groupThousands(bps / 100n)}.${(bps % 100n).toString().padStart(2, "0")}%`;
}

/**
 * A decimal basis-point string as a percentage to two places. Rounded half up to the nearest
 * basis point (remainder ≥ half of the dropped fraction rounds away from zero), then `formatBps`.
 * "3112.9" → "31.13%", "3112.5" → "31.13%", "3112.4" → "31.12%", "1000" → "10.00%".
 */
export function formatBpsDecimal(bps: string): string {
  const { units, scale } = parseDecimal(bps);
  return formatBps(roundHalfUp(units, scale));
}

/** Nearest integer; a remainder of at least half rounds away from zero. `scale` is ≥ 0. */
function roundHalfUp(units: bigint, scale: number): bigint {
  if (scale === 0) return units;
  const base = pow10(scale);
  const whole = units / base;
  const remainder = units % base;
  return remainder * 2n >= base ? whole + 1n : whole;
}

/** Base units as a human token amount: "1,000", "1.5", "0.00005". */
export function formatUnits(amount: bigint, decimals: number): string {
  if (amount < 0n) throw new Error("amount must not be negative");
  const base = pow10(decimals);
  const fraction = (amount % base).toString().padStart(decimals, "0").replace(/0+$/, "");
  const whole = groupThousands(amount / base);
  return fraction ? `${whole}.${fraction}` : whole;
}

/** A human token amount ("2000", "1.5") as base units; exact, rejects more fraction digits than `decimals`. */
export function parseUnits(text: string, decimals: number): bigint {
  const base = pow10(decimals); // validates decimals: integer 0..255
  const match = /^(\d+)(?:\.(\d+))?$/.exec(text.trim());
  if (!match) throw new Error(`not a token amount: "${text}"`);
  const [, whole = "", fraction = ""] = match;
  if (fraction.length > decimals) throw new Error(`more than ${decimals} decimals: "${text}"`);
  return BigInt(whole) * base + BigInt(fraction.padEnd(decimals, "0") || "0");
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
