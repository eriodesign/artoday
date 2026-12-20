import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'

// Used only after the calling script checks the loopback URL and mock provider.
export async function teamAccounts(api, accounts, names) {
  accounts.bm = await api(null, '/auth/login', { email: 'bm', password: readFileSync(process.env.BM_PASSWORD_FILE, 'utf8').trim() })
  const company = await api('bm', '/bm/enterprises', { name: '协作回归 ' + randomUUID() })
  for (const [role, name] of Object.entries(names)) {
    const email = randomUUID() + '@example.invalid'
    const password = randomUUID()
    const owner = role === 'owner'
    await api(owner ? 'bm' : 'owner', owner ? '/bm/enterprises/' + company.id : '/enterprise', {
      action: 'create', name, email, password, role: owner ? 'manager' : 'employee',
    })
    const account = await api(null, '/auth/login', { email, password })
    accounts[role] = { name, email, token: account.token, id: account.user.id }
    await api('bm', '/bm/credits', { kind: 'add', amount: 100, note: '协作测试', receipt: randomUUID(), user_id: account.user.id })
  }
}
