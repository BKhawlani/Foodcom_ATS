import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto'
import { promisify } from 'node:util'

const derive = promisify(scrypt)
const parameters = { N: 131072, r: 8, p: 1, maxmem: 160 * 1024 * 1024 }
const format = /^scrypt:v1:([a-f0-9]{32}):([a-f0-9]{64})$/

export function validPasswordHash(hash) {
  return typeof hash === 'string' && format.test(hash)
}

export async function hashPassword(password) {
  if (typeof password !== 'string' || password.length < 16 || Buffer.byteLength(password) > 256) {
    throw new Error('Use at least 16 characters and at most 256 UTF-8 bytes')
  }
  const salt = randomBytes(16)
  const hash = await derive(password, salt, 32, parameters)
  return `scrypt:v1:${salt.toString('hex')}:${hash.toString('hex')}`
}

export async function verifyPassword(password, encoded) {
  const parts = format.exec(encoded)
  if (!parts || Buffer.byteLength(password) > 256) return false
  const actual = await derive(password, Buffer.from(parts[1], 'hex'), 32, parameters)
  return timingSafeEqual(actual, Buffer.from(parts[2], 'hex'))
}
