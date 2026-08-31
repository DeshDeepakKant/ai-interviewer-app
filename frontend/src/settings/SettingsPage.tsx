import { useOutletContext } from 'react-router'
import type { User } from '../api/types'
import { isCandidate } from '../auth/useSession'
import { PageHeader, Section } from '../components/Section'
import { label } from '../lib/format'
import { Appearance } from './Appearance'
import { DeleteData } from './DeleteData'
import { GitEmails } from './GitEmails'

export function SettingsPage() {
  const user = useOutletContext<User>()
  return (
    <>
      <PageHeader title="Settings" />
      <div className="max-w-3xl space-y-5">
        <Section title="Account">
          <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-2">
            <div className="min-w-0">
              <dt className="text-sm text-muted">Email</dt>
              <dd className="font-[550]">{user.email}</dd>
            </div>
            <div>
              <dt className="text-sm text-muted">Role</dt>
              <dd className="font-[550]">{label(user.role)}</dd>
            </div>
          </dl>
        </Section>
        <Section title="Appearance" note="Saved in this browser. System follows your device.">
          <Appearance />
        </Section>
        {isCandidate(user) && (
          <>
            <Section
              title="Commit emails"
              note="They show which code you wrote, so you are asked about your own work. They are never scored. After a change here, analyse your projects again."
            >
              <GitEmails user={user} />
            </Section>
            <Section title="Your data" note="Delete it whenever you like. Your account stays.">
              <DeleteData />
            </Section>
          </>
        )}
      </div>
    </>
  )
}
