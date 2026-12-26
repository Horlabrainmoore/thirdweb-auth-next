import { createHash } from "node:crypto";

const BASE58_ALPHABET = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
const BECH32_ALPHABET = "qpzry9x8gf2tvdw0s3jn54khce6mua7l";
const BECH32_CONST = 1;
const BECH32M_CONST = 0x2bc830a3;
const MAX_ADDRESS_LENGTH = 90;
const INVALID_ADDRESS_MESSAGE = "Enter a valid Bitcoin mainnet address.";

export class BitcoinAddressError extends Error {}

function decodeBase58(value: string): number[] | null {
  let number = 0n;
  for (const character of value) {
    const digit = BASE58_ALPHABET.indexOf(character);
    if (digit === -1) return null;
    number = number * 58n + BigInt(digit);
  }

  const bytes: number[] = [];
  while (number > 0n) {
    bytes.unshift(Number(number & 0xffn));
    number >>= 8n;
  }
  for (const character of value) {
    if (character !== "1") break;
    bytes.unshift(0);
  }
  return bytes;
}

function doubleSha256(bytes: number[]) {
  const first = createHash("sha256").update(Buffer.from(bytes)).digest();
  return createHash("sha256").update(first).digest();
}

function isValidBase58Address(value: string) {
  if (value.length < 26 || value.length > 35) return false;
  const bytes = decodeBase58(value);
  if (!bytes || bytes.length !== 25) return false;

  const payload = bytes.slice(0, 21);
  const checksum = bytes.slice(21);
  const digest = doubleSha256(payload);
  for (let index = 0; index < 4; index += 1) {
    if (checksum[index] !== digest[index]) return false;
  }

  return payload[0] === 0x00 || payload[0] === 0x05;
}

function bech32Polymod(values: number[]) {
  const generators = [0x3b6a57b2, 0x26508e6d, 0x1ea119fa, 0x3d4233dd, 0x2a1462b3];
  let checksum = 1;
  for (const value of values) {
    const top = checksum >>> 25;
    checksum = ((checksum & 0x1ffffff) << 5) ^ value;
    for (let index = 0; index < generators.length; index += 1) {
      if ((top >>> index) & 1) checksum = (checksum ^ generators[index]) >>> 0;
    }
  }
  return checksum >>> 0;
}

function expandHrp(hrp: string) {
  const expanded: number[] = [];
  for (const character of hrp) expanded.push(character.charCodeAt(0) >> 5);
  expanded.push(0);
  for (const character of hrp) expanded.push(character.charCodeAt(0) & 31);
  return expanded;
}

function convertBits(values: number[], from: number, to: number, pad: boolean) {
  let accumulator = 0;
  let bits = 0;
  const result: number[] = [];
  const maxValue = (1 << to) - 1;

  for (const value of values) {
    if (value < 0 || value >> from !== 0) return null;
    accumulator = (accumulator << from) | value;
    bits += from;
    while (bits >= to) {
      bits -= to;
      result.push((accumulator >> bits) & maxValue);
    }
  }

  if (pad) {
    if (bits > 0) result.push((accumulator << (to - bits)) & maxValue);
  } else if (bits >= from || ((accumulator << (to - bits)) & maxValue) !== 0) {
    return null;
  }

  return result;
}

function isValidBech32Address(value: string) {
  if (value.length < 14 || value.length > MAX_ADDRESS_LENGTH) return false;
  if (value !== value.toLowerCase() && value !== value.toUpperCase()) return false;

  const normalized = value.toLowerCase();
  const separator = normalized.lastIndexOf("1");
  if (separator < 1 || separator + 7 > normalized.length) return false;

  const hrp = normalized.slice(0, separator);
  if (hrp !== "bc") return false;

  const data = normalized.slice(separator + 1);
  const words: number[] = [];
  for (const character of data) {
    const index = BECH32_ALPHABET.indexOf(character);
    if (index === -1) return false;
    words.push(index);
  }

  const polymod = bech32Polymod([...expandHrp(hrp), ...words]);
  if (polymod !== BECH32_CONST && polymod !== BECH32M_CONST) return false;

  const payload = words.slice(0, -6);
  if (payload.length < 2) return false;

  const witnessVersion = payload[0];
  if (witnessVersion > 16) return false;

  const program = convertBits(payload.slice(1), 5, 8, false);
  if (!program || program.length < 2 || program.length > 40) return false;

  if (witnessVersion === 0) {
    return polymod === BECH32_CONST && (program.length === 20 || program.length === 32);
  }

  return polymod === BECH32M_CONST;
}

export function normalizeBitcoinAddress(input: string) {
  const value = input.trim();
  if (!value || value.length > MAX_ADDRESS_LENGTH || /\s/.test(value)) {
    throw new BitcoinAddressError(INVALID_ADDRESS_MESSAGE);
  }

  if (/^bc1/i.test(value)) {
    if (!isValidBech32Address(value)) throw new BitcoinAddressError(INVALID_ADDRESS_MESSAGE);
    return value.toLowerCase();
  }

  if ((value.startsWith("1") || value.startsWith("3")) && isValidBase58Address(value)) {
    return value;
  }

  throw new BitcoinAddressError(INVALID_ADDRESS_MESSAGE);
}
