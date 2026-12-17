import { bytesToHex, concatBytes, hexToBytes } from '@noble/hashes/utils'
import { bech32 } from '@scure/base'

export const utf8Decoder: TextDecoder = new TextDecoder('utf-8')
export const utf8Encoder: TextEncoder = new TextEncoder()


export type Noffer = `noffer1${string}`
export type Ndebit = `ndebit1${string}`
export type Nmanage = `nmanage1${string}`

/* const NostrTypeGuard = {
  isNoffer: (value?: string | null): value is Noffer => /^noffer1[a-z\d]+$/.test(value || ''),
  isNdebit: (value?: string | null): value is Ndebit => /^ndebit1[a-z\d]+$/.test(value || ''),
} */

export const Bech32MaxSize = 5000

/**
 * Bech32 regex.
 * @see https://github.com/bitcoin/bips/blob/master/bip-0173.mediawiki#bech32
 */
export const BECH32_REGEX = /[\x21-\x7E]{1,83}1[023456789acdefghjklmnpqrstuvwxyz]{6,}/

function encodeUnsignedInt(number: number, label: string, min: number = 0): Uint8Array {
  if (!Number.isSafeInteger(number) || number < min) {
    const kind = min === 1 ? 'positive' : 'nonnegative'
    throw new Error(`${label} must be a ${kind} safe integer`)
  }
  const hex = BigInt(number).toString(16)
  // Preserve shipped four-byte encodings, widening only when necessary.
  return hexToBytes(hex.padStart(Math.max(8, hex.length + hex.length % 2), '0'))
}

function decodeUnsignedInt(raw: Uint8Array, label: string, min: number = 0): number {
  if (raw.length === 0) throw new Error(`${label} TLV must not be empty`)
  const integer = BigInt(`0x${bytesToHex(raw)}`)
  if (integer < BigInt(min) || integer > BigInt(Number.MAX_SAFE_INTEGER)) {
    const kind = min === 1 ? 'positive' : 'nonnegative'
    throw new Error(`${label} must be a ${kind} safe integer`)
  }
  return Number(integer)
}

export type ManagePointer = {
  pubkey: string,
  relay: string,
  pointer?: string,
}

export type OfferPointer = {
  pubkey: string,
  relay: string,
  offer: string
  priceType: OfferPriceType,
  price?: number
  /** TLV 5 — ISO-style currency code. Requires Variable price type and excludes TLV 4. */
  currency?: string
}
export enum OfferPriceType {
  Fixed = 0,
  Variable = 1,
  Spontaneous = 2,
}

export type DebitPointer = {
  pubkey: string,
  relay: string,
  pointer?: string,
  /** Session id (32-byte lowercase hex) — encoded as TLV type 3 when present. */
  k1?: string,
  /** Session amount in whole satoshis — encoded as TLV type 4 when present; requires k1. */
  amount?: number,
}

type Prefixes = {
  noffer: OfferPointer
  ndebit: DebitPointer
  nmanage: ManagePointer
}

type DecodeValue<Prefix extends keyof Prefixes> = {
  type: Prefix
  data: Prefixes[Prefix]
}

export type DecodeResult = {
  [P in keyof Prefixes]: DecodeValue<P>
}[keyof Prefixes]

export function decodeBech32<Prefix extends keyof Prefixes>(nip19: `${Prefix}1${string}`): DecodeValue<Prefix>
export function decodeBech32(nip19: string): DecodeResult
export function decodeBech32(nip19: string): DecodeResult {
  let { prefix, words } = bech32.decode(nip19 as `${string}1${string}`, Bech32MaxSize)
  let data = new Uint8Array(bech32.fromWords(words))

  switch (prefix) {
    case 'noffer':
      return { type: 'noffer', data: decodeNofferTlv(parseTLV(data)) }
    case 'ndebit':
      return { type: 'ndebit', data: decodeNdebitTlv(parseTLV(data)) }
    case 'nmanage': {
      const tlv = parseTLV(data)
      if (!tlv[0]?.[0]) throw new Error('missing TLV 0 for nmanage')
      if (tlv[0][0].length !== 32) throw new Error('TLV 0 should be 32 bytes')
      if (!tlv[1]?.[0]) throw new Error('missing TLV 1 for nmanage')
      return {
        type: 'nmanage',
        data: {
          pubkey: bytesToHex(tlv[0][0]),
          relay: utf8Decoder.decode(tlv[1][0]),
          pointer: tlv[2] ? utf8Decoder.decode(tlv[2][0]) : undefined
        }
      }
    }
    default:
      throw new Error(`unknown prefix ${prefix}`)
  }
}

type TLV = { [t: number]: Uint8Array[] }

const tlvValue = (tlv: TLV, tag: number): Uint8Array | undefined => tlv[tag]?.[0]

const requireTlv = (tlv: TLV, tag: number, kind: string, length?: number): Uint8Array => {
  const value = tlvValue(tlv, tag)
  if (!value) throw new Error(`missing TLV ${tag} for ${kind}`)
  if (length !== undefined && value.length !== length) throw new Error(`TLV ${tag} should be ${length} bytes`)
  return value
}

const optionalUtf8 = (tlv: TLV, tag: number): string | undefined => {
  const value = tlvValue(tlv, tag)
  return value ? utf8Decoder.decode(value) : undefined
}

const nofferPriceType = (tlv: TLV, price?: number, currency?: string): OfferPriceType => {
  const raw = tlvValue(tlv, 3)
  if (raw) {
    if (raw.length !== 1) throw new Error('TLV 3 should be 1 byte')
    const flag = raw[0]
    if (flag !== OfferPriceType.Fixed && flag !== OfferPriceType.Variable && flag !== OfferPriceType.Spontaneous) {
      throw new Error('TLV 3 must be 0, 1, or 2')
    }
    return flag
  }
  if (currency !== undefined) return OfferPriceType.Variable
  if (price !== undefined) return OfferPriceType.Fixed
  return OfferPriceType.Spontaneous
}

const decodeNofferTlv = (tlv: TLV): OfferPointer => {
  const pubkey = requireTlv(tlv, 0, 'noffer', 32)
  const relay = requireTlv(tlv, 1, 'noffer')
  const offer = requireTlv(tlv, 2, 'noffer')
  const priceRaw = tlvValue(tlv, 4)
  const price = priceRaw !== undefined ? decodeUnsignedInt(priceRaw, 'noffer price', 0) : undefined
  const currency = optionalUtf8(tlv, 5)
  if (currency !== undefined && price !== undefined) throw new Error('noffer currency excludes price')
  const priceType = nofferPriceType(tlv, price, currency)
  if (currency !== undefined && priceType !== OfferPriceType.Variable) {
    throw new Error('noffer currency requires variable price type')
  }
  const data: OfferPointer = {
    pubkey: bytesToHex(pubkey),
    relay: utf8Decoder.decode(relay),
    offer: utf8Decoder.decode(offer),
    priceType,
    price,
  }
  if (currency !== undefined) data.currency = currency
  return data
}

const decodeNdebitTlv = (tlv: TLV): DebitPointer => {
  const pubkey = requireTlv(tlv, 0, 'ndebit', 32)
  const relay = requireTlv(tlv, 1, 'ndebit')
  const k1Raw = tlvValue(tlv, 3)
  if (k1Raw && k1Raw.length !== 32) throw new Error('TLV 3 should be 32 bytes if present')
  const amountRaw = tlvValue(tlv, 4)
  let amount: number | undefined
  if (amountRaw !== undefined) {
    if (!k1Raw) throw new Error('ndebit amount requires k1')
    amount = decodeUnsignedInt(amountRaw, 'ndebit amount', 1)
  }
  const data: DebitPointer = {
    pubkey: bytesToHex(pubkey),
    relay: utf8Decoder.decode(relay),
    pointer: optionalUtf8(tlv, 2),
    k1: k1Raw ? bytesToHex(k1Raw) : undefined,
  }
  if (amount !== undefined) data.amount = amount
  return data
}

function parseTLV(data: Uint8Array): TLV {
  let result: TLV = {}
  let rest = data
  while (rest.length > 0) {
    if (rest.length < 2) throw new Error(`not enough data to read on TLV ${rest[0]}`)
    let t = rest[0]
    let l = rest[1]
    let v = rest.slice(2, 2 + l)
    rest = rest.slice(2 + l)
    if (v.length < l) throw new Error(`not enough data to read on TLV ${t}`)
    result[t] = result[t] || []
    result[t].push(v)
  }
  return result
}


export const nofferEncode = (offer: OfferPointer): string => {
  const pubkey = hexToBytes(offer.pubkey)
  if (pubkey.length !== 32) throw new Error('raw pubkey buffer should be 32 bytes')
  if (offer.currency !== undefined) {
    if (offer.priceType !== OfferPriceType.Variable) {
      throw new Error('noffer currency requires variable price type')
    }
    if (offer.price !== undefined) {
      throw new Error('noffer currency excludes price')
    }
  }
  const o: TLV = {
    0: [pubkey],
    1: [utf8Encoder.encode(offer.relay)],
    2: [utf8Encoder.encode(offer.offer)],
    3: [new Uint8Array([Number(offer.priceType)])],
  }
  if (offer.price !== undefined) {
    o[4] = [encodeUnsignedInt(offer.price, 'noffer price', 0)]
  }
  if (offer.currency !== undefined) {
    o[5] = [utf8Encoder.encode(offer.currency)]
  }
  const data = encodeTLV(o)
  const words = bech32.toWords(data)
  return bech32.encode('noffer', words, 5000)
}

export const ndebitEncode = (debit: DebitPointer): string => {
  const pubkey = hexToBytes(debit.pubkey)
  if (pubkey.length !== 32) throw new Error('raw pubkey buffer should be 32 bytes')
  if (debit.amount !== undefined && !debit.k1) {
    throw new Error('ndebit amount requires k1')
  }
  const o: TLV = {
    0: [pubkey],
    1: [utf8Encoder.encode(debit.relay)],
  }
  if (debit.pointer) {
    o[2] = [utf8Encoder.encode(debit.pointer)]
  }
  if (debit.k1) {
    const k1 = hexToBytes(debit.k1)
    if (k1.length !== 32) throw new Error('raw K1 buffer should be 32 bytes')
    o[3] = [k1]
  }
  if (debit.amount !== undefined) {
    o[4] = [encodeUnsignedInt(debit.amount, 'ndebit amount', 1)]
  }
  const data = encodeTLV(o)
  const words = bech32.toWords(data)
  return bech32.encode('ndebit', words, 5000)
}

export const nmanageEncode = (manage: ManagePointer): string => {
  const pubkey = hexToBytes(manage.pubkey)
  if (pubkey.length !== 32) throw new Error('raw pubkey buffer should be 32 bytes')
  const o: TLV = {
    0: [pubkey],
    1: [utf8Encoder.encode(manage.relay)],
  }
  if (manage.pointer) {
    o[2] = [utf8Encoder.encode(manage.pointer)]
  }
  const data = encodeTLV(o)
  const words = bech32.toWords(data)
  return bech32.encode('nmanage', words, 5000)
}

function encodeTLV(tlv: TLV): Uint8Array {
  let entries: Uint8Array[] = []

  Object.entries(tlv)
    .reverse()
    .forEach(([t, vs]) => {
      vs.forEach(v => {
        if (v.length > 255) throw new Error(`TLV ${t} value exceeds 255 bytes`)
        let entry = new Uint8Array(v.length + 2)
        entry.set([parseInt(t)], 0)
        entry.set([v.length], 1)
        entry.set(v, 2)
        entries.push(entry)
      })
    })

  return concatBytes(...entries)
}
