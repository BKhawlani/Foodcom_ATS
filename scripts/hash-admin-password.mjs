import { createInterface } from 'node:readline'
import { Writable } from 'node:stream'
import { hashPassword } from '../server/password.mjs'

if (!process.stdin.isTTY) {
  console.error('Run this command in an interactive terminal.')
  process.exitCode = 1
} else {
  const muted = new Writable({ write(_chunk, _encoding, done) { done() } })
  const input = createInterface({ input: process.stdin, output: muted, terminal: true, historySize: 0 })
  try {
    const password = await new Promise((resolve, reject) => {
      input.once('close', () => reject(new Error('Password entry cancelled')))
      process.stderr.write('Admin password (hidden): ')
      input.question('', resolve)
    })
    process.stderr.write('\n')
    console.log(await hashPassword(password))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  } finally {
    input.close()
  }
}
