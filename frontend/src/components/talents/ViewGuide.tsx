import type { TalentView } from '@/api/talents'

// Every view uses the same 72-unit frame. Draw the close-up at its native size
// so zooming into the face doesn't also enlarge the stroke.
const shoulders = <path d="M14 60c1-8 15-7 15-13M43 47c0 6 14 5 15 13" />

function GuideSubject({ view }: { view: TalentView }) {
  switch (view) {
    case '3q_left':
    case '3q_right':
      return <>
        {shoulders}
        <path d="M29 47v-1.3M43 47v-5c5-3 9-8 9-15 0-9-7-15-16-15-10 0-16 6-16 16 0 9 5 18 11 18 5 0 10-5 11-10 6 0 6-10 0-7" />
        <path d="M20 27q7-2 9-8c3 5 9 6 13 10M25 31v1m10-1v1m-8 7q3 1 6 0" />
      </>
    case 'profile_left':
    case 'profile_right':
      return <>
        {shoulders}
        <path d="M29 47v-4h-5q-4 0-4-4v-4l-3-1q-1 0 0-2l4-6c1-9 7-14 16-14s16 6 16 15c0 7-5 10-10 14v6" />
        <path d="M21 26q6-2 8-7c2 5 8 6 8 10 6-4 9 6 2 7M25 29v1m-5 9h3" />
      </>
    case 'back':
      return <>
        {shoulders}
        <path d="M29 47v-5c-2-1-4-3-5-6-5 0-6-9-2-8 0-10 5-16 14-16s14 6 14 16c4-1 3 8-2 8-1 3-3 5-5 6v5" />
        <path d="M22 28l2 8m26-8-2 8M29 42q7-2 14 0M23 21q3-4 10-4" />
      </>
    case 'full_body':
      return <>
        <circle cx="36" cy="16" r="5.5" />
        <path d="M30 25q6-2 12 0c4 1 5 3 6 7l3 9a2.4 2.4 0 0 1-4.5 1.5L42 32v9l1 19a2.5 2.5 0 0 1-5 0l-2-15-2 15a2.5 2.5 0 0 1-5 0l1-19v-9l-4.5 10.5A2.4 2.4 0 0 1 21 41l3-9c1-4 2-6 6-7Z" />
      </>
    case 'face_closeup':
      return <>
        <path d="M13 34c0-15 9-24 23-24s23 9 23 24v3c0 13-13 25-23 25S13 50 13 37Zm0-2c7-1 11-5 14-11 6 7 17 11 32 11" />
        <path d="M27 38v2m18-2v2m-14 10q5 2 10 0" />
      </>
    default:
      return <>
        {shoulders}
        <path d="M29 47v-3m14 3v-3M20 28c0-10 6-16 16-16s16 6 16 16v2c0 9-9 16-16 16S20 39 20 30Zm0-1q7-1 10-8c4 5 12 8 22 8" />
        {view === 'smile'
          ? <path d="M26 32q3-4 6 0m8 0q3-4 6 0m-16 5q6 7 12 0" />
          : <path d="M30 31v1m12-1v1m-9 6q3 1 6 0" />}
      </>
  }
}

export function ViewGuide({ view }: { view: TalentView }) {
  return (
    <svg aria-hidden="true" viewBox="0 0 72 72" className="td-guide" stroke="currentColor" strokeWidth="2" fill="none" strokeLinecap="round" strokeLinejoin="round">
      <path opacity=".5" d="M5 16v-6a5 5 0 0 1 5-5h6m40 0h6a5 5 0 0 1 5 5v6m0 40v6a5 5 0 0 1-5 5h-6m-40 0h-6a5 5 0 0 1-5-5v-6" />
      <g transform={view.endsWith('_right') ? 'translate(72 0) scale(-1 1)' : undefined}>
        <GuideSubject view={view} />
      </g>
    </svg>
  )
}
