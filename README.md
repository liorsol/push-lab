# push-lab

Playground for web push: a public PWA (`/app/`) that subscribes phones, and a private admin page (`/admin`, behind authenticationSol) that sends test notifications and records the results.

- `npm install`
- `npm test`
- `npm run dev` (serves on http://push.localhost:8790)

## Local run

Sign-in is faked by `test/auth-stub/`, a stand-in `auth` Worker that is never deployed.

1. `cp .dev.vars.example .dev.vars` and fill in a throwaway VAPID key pair (never the production one). This prints both lines:
   `node -e 'const j=require("crypto").generateKeyPairSync("ec",{namedCurve:"P-256"}).privateKey.export({format:"jwk"});console.log("VAPID_PUBLIC_KEY="+Buffer.concat([Buffer.from([4]),Buffer.from(j.x,"base64url"),Buffer.from(j.y,"base64url")]).toString("base64url")+"\nVAPID_PRIVATE_JWK="+JSON.stringify(j))'`
2. `npx wrangler d1 migrations apply general --local`
3. In one terminal: `npx wrangler dev -c test/auth-stub/wrangler.jsonc`
4. In another: `npm run dev`

The app is at http://push.localhost:8790/app/ and the admin at http://push.localhost:8790/admin/. Two processes are needed: with both configs in one `wrangler dev`, only the first Worker gets a port, and the sign-in page needs its own.

Design: [docs/superpowers/specs/2026-12-24-push-lab-design.md](docs/superpowers/specs/2026-12-24-push-lab-design.md)
