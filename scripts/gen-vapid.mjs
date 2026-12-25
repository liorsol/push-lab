import { execFileSync } from 'node:child_process'
import { generateKeyPairSync } from 'node:crypto'

const service = 'push-lab-vapid-private-jwk'
const exists = (() => {
  try {
    execFileSync('security', ['find-generic-password', '-s', service], { stdio: 'ignore' })
    return true
  } catch {
    return false
  }
})()
if (exists) {
  console.error(`Keychain item ${service} already exists; refusing to overwrite it.`)
  process.exit(1)
}

const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
const jwk = privateKey.export({ format: 'jwk' })
const raw = publicKey.export({ format: 'jwk' })
const publicRaw = Buffer.concat([Buffer.from([4]), Buffer.from(raw.x, 'base64url'), Buffer.from(raw.y, 'base64url')])

execFileSync('security', ['add-generic-password', '-a', process.env.USER, '-s', service, '-w', JSON.stringify(jwk)])
console.log(publicRaw.toString('base64url'))
