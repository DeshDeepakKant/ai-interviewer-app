import { PageHeader, Section } from '../components/Section'
import { DeleteData } from './DeleteData'
import { GitEmails } from './GitEmails'
import { InterviewList } from './InterviewList'
import { ProjectList } from './ProjectList'
import { ResumeUpload } from './ResumeUpload'
import { StartInterview } from './StartInterview'

export function CandidateHome() {
  return (
    <>
      <PageHeader title="Your projects and interviews" documentTitle="My projects">
        <p className="mt-3 max-w-prose text-lg text-muted">
          Link the code behind your projects, let it be read, then talk about it.
        </p>
      </PageHeader>
      <StartInterview />
      <div className="grid gap-x-8 gap-y-8 pt-8 lg:grid-cols-[18.5rem_minmax(0,1fr)]">
        <div className="space-y-10">
          <Section on="ground" title="Resume" note="Optional. Projects and claims are read from it.">
            <ResumeUpload />
          </Section>
          <Section
            on="ground"
            title="Your commit emails"
            note="Used to find which code you wrote, so you are asked about your own work. Never scored."
          >
            <GitEmails />
          </Section>
        </div>
        <div className="min-w-0 space-y-6">
          <Section title="Projects" note="The code is read, never run.">
            <ProjectList />
          </Section>
          <Section title="Past interviews">
            <InterviewList />
          </Section>
        </div>
      </div>
      <Section on="ground" title="Your data" className="pt-12">
        <DeleteData />
      </Section>
    </>
  )
}
