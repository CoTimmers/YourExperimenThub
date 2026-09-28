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

/**
 * `PREFIX-SUFFIX` where the suffix is 6 unbiased characters from a 32-symbol
 * alphabet (30 bits). The server still rejects collisions with 409; callers
 * regenerate and retry once (see CreateExperimentPage).
 */
export function createExperimentCode(name: string): string {
  const prefix = name
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '')
    .slice(0, 4)
    .padEnd(4, 'X')
  return `${prefix}-${randomToken(6)}`
}
