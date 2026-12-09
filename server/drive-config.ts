import { createPrivateKey } from 'node:crypto'
import { closeSync, fstatSync, openSync, readSync } from 'node:fs'
import { z } from 'zod'

const schema = z.object({
  type: z.literal('service_account'),
  client_email: z.email().max(254),
  private_key: z.string().max(8192),
})
export type DriveIdentity = Pick<z.infer<typeof schema>, 'client_email' | 'private_key'>

export function readDriveIdentity(path: string): DriveIdentity {
  try {
    const fd = openSync(path, 'r')
    try {
      const info = fstatSync(fd)
      if (!info.isFile() || info.size > 32768 || info.size === 0) throw new Error()
      const bytes = Buffer.alloc(32769)
      let length = 0
      while (length < bytes.length) {
        const read = readSync(fd, bytes, length, bytes.length - length, null)
        if (!read) break
        length += read
      }
      if (length > 32768) throw new Error()
      const { client_email, private_key } = schema.parse(JSON.parse(bytes.subarray(0, length).toString('utf8')))
      const rsa = createPrivateKey(private_key)
      if (rsa.asymmetricKeyType !== 'rsa' || (rsa.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error()
      return { client_email, private_key }
    } finally { closeSync(fd) }
  } catch {
    throw new Error('Invalid Google Drive service account configuration')
  }
}
