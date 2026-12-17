import { PageHeader } from '../ui/Parts'
import { AccountAdmin } from './AccountAdmin'

/** People who can sign in. Admin only (route guard is cosmetic; the hooks enforce it). CORE FILE. */
export function AccountsPage() {
  return (
    <>
      <PageHeader title="Accounts" lead="People who can sign in. Invite, change roles, suspend or remove." />
      <AccountAdmin />
    </>
  )
}
