const CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'

function randomToken(length: number, alphabet = CODE_ALPHABET): string {
  const values = new Uint32Array(length)
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(values)
  } else {
    for (let index = 0; index < length; index += 1) values[index] = Math.floor(Math.random() * 0xffffffff)
  }
  let token = ''
  for (let index = 0; index < length; index += 1) token += alphabet[values[index]! % alphabet.length]
  return token
}

export function createId(): string {
  return randomToken(12, 'abcdefghijklmnopqrstuvwxyz0123456789')
}

/** Latin letters that do not decompose into a base letter plus accents. */
const LETTER_SPELLINGS: Readonly<Record<string, string>> = {
  Æ: 'AE', æ: 'AE', Œ: 'OE', œ: 'OE', Ø: 'O', ø: 'O', Ł: 'L', ł: 'L', Đ: 'D', đ: 'D', Ð: 'D', ð: 'D', Þ: 'TH', þ: 'TH', ı: 'I',
}

/**
 * The study name in the code's alphabet: accents dropped (É → E), letters
 * spelled out where they have no base letter (Æ → AE, ß → SS), anything
 * else removed.
 */
export function codeLetters(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/\p{M}+/gu, '')
    .replace(/[ÆæŒœØøŁłĐđÐðÞþı]/g, (letter) => LETTER_SPELLINGS[letter] ?? '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
}

/**
 * `PREFIX-SUFFIX` where the prefix is the first four letters of the name
 * (`codeLetters`, padded with X) and the suffix 6 unbiased characters from a
 * 32-symbol alphabet (30 bits). The server still rejects collisions with 409;
 * callers regenerate and retry once (see CreateExperimentPage).
 */
export function createExperimentCode(name: string): string {
  const prefix = codeLetters(name.trim()).slice(0, 4).padEnd(4, 'X')
  return `${prefix}-${randomToken(6)}`
}
