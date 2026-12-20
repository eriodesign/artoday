# Team App Collaboration

> **English** · [简体中文](zh-CN/team-work.md)

In an Artoday team workspace, a work item can start from the very first step of using an app. One work item holds the brief, assignee, multiple apps or canvases, parameters and outputs from every run, comments, and delivery records. Personal spaces continue using the original app and task history.

## Account Types and Enterprise Roles

Public sign-up offers **Personal** and **Enterprise** accounts, both verified by email code. Choosing **Enterprise** always creates a new enterprise, and the registrant automatically becomes its first Enterprise Manager and enters **Enterprise Admin** to provision subordinate accounts. Members of an existing enterprise join via a supervisor invite link or direct provisioning by a manager.

First-time self-service personal and enterprise sign-ups share a one-time 20-credit welcome grant. Accounts provisioned by a manager or BM, or registered through a supervisor invite link, start with zero credits and receive transfers from a manager afterward. Existing users who accept an invitation keep their existing credits.

Personal accounts can use apps and canvases independently; they have no team entry points and cannot create collaborative workspaces, invite colleagues, accept collaboration invitations, or send/receive targeted app authorizations. Public community and read-only links continue to follow existing rules.

| Role | Entry Point | Permissions |
|---|---|---|
| BM | `/bm/enterprises` | Create enterprises, provision and appoint/remove multiple Enterprise Managers, and manage members. Continues issuing credits from **Top-ups and adjustments** |
| Enterprise Manager | `/enterprise` | Manage the enterprise shared workspace, team and subordinate workspaces, supervisors, and employees; transfer credits from personal available balance |
| Supervisor | All-Staff Shared → Team activity | Assign work, assist, comment, and review according to reporting lines, groups, and work permissions |
| Employee | Own workspace or All-Staff Shared | Create independently, work on assigned items, submit for review, and collaborate with colleagues in authorized workspaces |

### Provisioning and Handover

1. Beyond self-service sign-up, a BM can create an enterprise and provision its first Enterprise Manager. Admin provisioning uses an unregistered email and starts with zero credits. A BM can also use **Bind existing account** with an already-registered email, preserving the existing password, credits, and personal history. Only Enterprise Managers may serve in multiple enterprises with the same account. Switching enterprises at the top of **Enterprise Admin** scopes the admin page to the selected enterprise's members and work. Different enterprises draw from the same manager's available credit balance. A BM can add more managers or promote an existing enterprise member to manager. At least one active manager must remain when demoting or removing a manager.
2. Enterprise Managers open **Members & Credits** to provision supervisors and employees and optionally assign a direct manager. Supervisors report to an Enterprise Manager; employees may report to either a supervisor or an Enterprise Manager. Everyone automatically joins **All-Staff Shared**, collaborating there according to enterprise reporting lines. Each person also has a default personal workspace that opens to other regular colleagues only by invitation.
3. Enterprise Managers transfer integer credits to supervisors or employees; frozen credits cannot be transferred. Both ledger histories, balances, and audit records update atomically. Every generation run is still billed to the actual initiator.
4. In **Workspace**, Enterprise Managers select workspaces by enterprise, team, and member to follow subordinates' work items, canvases, app runs, and assets without per-item sharing or submission. Enterprise Managers' personal workspaces are not visible to one another. **All-Staff Shared** holds only company-wide collaborative items. Legacy standalone workspaces remain accessible under **Settings → Workspaces → Legacy standalone workspaces**.
5. Removing a member immediately revokes their enterprise permissions and active login sessions while preserving work items, workspaces, credits, and history. A user who also serves as an Enterprise Manager in another enterprise can sign back in to manage the remaining enterprises; an account with no other enterprise role is deactivated. Remaining managers can still enter and manage the former workspace, and transferred credits are not clawed back automatically. When removing or demoting the owner of **All-Staff Shared**, the system transfers ownership of that workspace to another Enterprise Manager.

## Supervisor Inviting Employees

1. When a BM or Enterprise Manager provisions a supervisor account and specifies a team name, the system simultaneously creates a business group inside **All-Staff Shared** and a standalone team workspace. The supervisor becomes that group's lead and the team workspace owner. An Enterprise Manager can also assign an existing supervisor as a group lead inside **All-Staff Shared**.
2. The supervisor opens **Invite employees** in the sidebar or **Settings → Team Members**, selects a group they lead, enters the employee's email, clicks **Generate invite link**, and sends it privately. The system does not send emails automatically. Each link is locked to that email, valid for 7 days, single-use, and revocable. Generating a new link by the same supervisor for the same email revokes the previous link.
3. The employee opens the link, signs in with the designated email or registers after email verification, verifies the enterprise, team, direct manager, and visibility scope, and clicks **Confirm & join**. The system automatically sets their direct manager and primary group, adding them to **All-Staff Shared** and that group's linked team workspace. Accounts already belonging to another enterprise or primary group cannot be reassigned through this flow.
4. Prior personal canvases remain accessible under **My Projects → Legacy personal projects**. Tasks, canvases, and assets created before joining default to private. Historical materials explicitly confirmed as belonging to the enterprise are exposed within member and record bounds to the employee and enterprise managers, with managers having read-only access to the original canvases. Newly created enterprise projects, work items, and app runs are isolated by enterprise.

In-app help provides illustrated step-by-step guides for inviting employees (`/help?topic=team&lesson=join`) and enterprise management (`/help?topic=team&lesson=manage`). A **workspace invite** between colleagues in the same enterprise authorizes only a single workspace; see below.

## Finding Team Entry Points

Enterprise accounts open **Workspace** or **Team activity** from **Team collaboration** in the sidebar. Click the workspace name in the top bar or above the Workspace header to pick an enterprise first, then expand a team to enter member workspaces. Search matches enterprise, team, and workspace names together. Only authorized workspaces appear; unauthorized parent teams are hidden. See `/help?topic=team` for illustrated guides on delegation, commenting, and review submission.

Both the asset library page and image pickers in apps and canvases open **My library** first. In workspaces with a team, **Team library** sits between **My library** and **Inspiration Gallery**. Personal assets are never automatically listed in **Team library**. Uploading directly to **Team library** or sharing from work assets requires confirmation, and viewers can select shared assets. Enterprise workspaces retain team collaboration entry points even when only the owner remains.

## Invite Permissions and Reporting Lines

Under **Settings → Team Members**, **Members and invites** manages membership, roles, and departures, while **Org chart** displays formal reporting lines. Members and direct managers of **All-Staff Shared** are maintained centrally on the Enterprise Admin page. Other workspaces may invite colleagues from the same enterprise and configure workspace-local reporting lines independently, though Enterprise Managers cannot be removed or have their permissions altered there. The following example applies to a workspace where colleagues are invited directly.

Suppose Zhang San and Li Si both report to you, and Li Si manages two colleagues. Complete these steps within the same workspace:

1. The owner invites Zhang San as an editor. After Zhang San accepts, the owner opens **Settings** next to Zhang San, enables **Allow invitations**, and saves.
2. Zhang San can now invite Li Si as an editor. Li Si's inviter shows as Zhang San while their direct manager remains unassigned. An authorized viewer who has joined can invite only other viewers; an authorized editor can invite both roles. Only the owner can change roles, assign direct managers, or grant invite permission.
3. The owner sets you as the direct manager of both Zhang San and Li Si, and sets Li Si as the direct manager of Wang Wu and Zhao Liu. You may be either the owner or a joined editor.
4. In **Team activity**, select **My direct reports** to view Zhang San and Li Si, or **All my reports** to view all four. You can also click the headcount next to Li Si in **Org chart** to view the two colleagues reporting to them. Filtering by business group narrows the view further.

```text
You
├─ Zhang San (invited Li Si)
└─ Li Si
   ├─ Wang Wu
   └─ Zhao Liu
```

Members who join via standard workspace invites have no default manager. Each member has at most one direct manager. The owner sits at the top of the org tree, and a direct manager must be a joined editor or owner in the same workspace. A member cannot be set as their own manager or assigned to report to a subordinate. Unassigned members are listed separately and may still manage their own reports. Groups and direct reporting lines can be used simultaneously. Legacy teams without reporting lines continue using existing group permissions.

- **Reassignment and review submission.** You can assign work directly to Wang Wu or help edit it; when review is required, it routes to Li Si by default, though another reviewer may be chosen. Assigned work for someone without a direct manager routes to the assigner by default; independent creations allow choosing a manager upon submission. Indirect managers can assist across levels, while approval authority is still evaluated by designated reviewer, group lead, and owner. A submitter cannot review their own submission. If a direct manager submits on a report's behalf, review defaults to the workspace owner. If the owner submits their own work, they must select another reviewer.
- **Changing managers.** When Li Si changes managers, their subordinates move with them. When Wang Wu changes managers, pending reviews automatically assigned to the previous manager are returned while preserving historical decisions, and resubmission routes to the new manager by default. Manually designated reviewers and completed versions remain unchanged. Someone moved out of a reporting branch retains any independent permissions held as an explicit collaborator or group lead.
- **Leaving, removal, or demotion to viewer.** Direct reports move to **No direct manager**, while reporting lines among subordinates remain intact. Prior invite permission is revoked, and any unaccepted invitations sent on their behalf are withdrawn. Disabling invite permission alone also withdraws pending invitations without affecting already-joined members.
- **Canvas work.** Click **Team work** at the top of a team project to link an existing work item or create and link a new one. Selecting a node allows placing anchored comments. Click **Save canvas snapshot** to preserve the current state; actual deliverables must be added to the work item separately. See `/help?topic=canvas&lesson=snapshot`. The org-chart walkthrough is at `/help?topic=team&lesson=reporting`.

## Three Common Flows

| Actor | Where to Start | How It Works |
|---|---|---|
| Employee creating independently | Switch to team workspace → App Center | Open an app and modify parameters or assets. The first save automatically creates a team work item. From the top bar, jump back to work details, save versions, resolve comments, and complete independently or submit for review |
| Supervisor assigning and tracking | Team activity `/team/overview` → New work | Choose assignee, group, app, brief, and deadline. Work assigned to others requires review by default (toggleable per work item). View active app and title, last save, generation progress, blockers, and pending reviews filtered by direct reports, all reports, or group |
| Supervisor helping revise outputs | Work detail `/works/:workId` → App card or specific output | Open the same app to tweak parameters or swap images. To revise only item #5, launch single-item redo from that output, verify the quote, and generate. The other 11 outputs and full batch form remain untouched. Everyone can comment, and editors temporarily lacking main-draft edit rights can create a separate proposal |

### Switching Workspaces and Handling Deliverables in Workspace

**Workspace** (`/workspace`) displays all work items in the current workspace by default. Switching workspaces keeps the active tab while resetting selected campaign, member, filters, and open detail panels. Below the work list, other accessible workspaces in the same enterprise show their work count and pending-review count, prioritizing workspaces with pending reviews. Clicking a count or **Task history** switches directly to that workspace and tab.

| Tab | Usage |
|---|---|
| All work | Switchable to **My work**; filter by assignee, group, app, status, or campaign. Click a title to inspect outputs, versions, and discussions directly. The clock icon opens the corresponding task history |
| Campaigns | Shared between a team workspace and accessible member workspaces. The default campaign `<Team Name> · Daily Work` collects new work items and standalone tasks without a specified campaign. Members with edit rights can create campaigns by site and click **New sub-campaign** to add categories. Sub-campaigns follow the `Site / Category` path format; counts reflect only the current workspace and campaign without rolling upward |
| Canvases | View canvases in the current workspace, open the editor, locate linked work, or create linked work. Campaigns and canvases are managed separately |
| Apps | View app instances linked to work items and jump back to the work item or source app. Users can create work from their own published apps. Private drafts are never shared automatically |
| Assets, Talents, Prompts | After switching into a member's workspace, search and preview by name or content. Assets filter by generated vs. uploaded. Real-person talent entries display only authorized, approved generated views—never original photos or consent documents |
| Task history | One run may contain multiple outputs. Filter by operator, campaign, and status, or click an app name to filter by the same app. Click thumbnails directly to view images. Select **Changes needed** to find runs that still have images needing revision; clicking **View image** opens the image needing changes first |
| Pending Review | Toggle between **All pending reviews** and **Awaiting my review**. Click **View review** to act on the currently submitted version. View-only access never grants approval authority |

#### Per-Image Feedback in Task History

1. An Enterprise Manager enters a member's workspace and opens an image in **Task history**. Clicking a spot on the image places a marker; clicking again moves it. Switch images via thumbnails or left/right arrow keys.
2. Click **Send feedback** for advice only. When rework is needed, write the reason and click **Request changes**. When satisfied, click **Approve** directly. Only that single image's status changes; all other outputs remain untouched. Replying does not automatically clear a change request.
3. The creator clicks the notification in **Message Center** to jump back to the image and replies below or beside it. Managers participating in that image's feedback receive the reply. Regular collaborators cannot see manager-creator per-image feedback even if they can view a deliverable copy.
4. Feedback creates no work ticket, generates no new images, and deducts no credits. Existing work items still follow standard formal sign-off; approving a single image does not complete a work item.

For completed standalone runs with deliverables that other colleagues need to join, click **Save as work**, verify the target workspace and campaign, and confirm. Members can view the deliverable copies, while raw parameters, billing records, and the original run are not shared with the work copy. Submitting the same run again returns the existing work item. Unauthorized collaborators can view only runs linked to shared work items.

Legacy routes `/works`, `/reviews`, `/campaigns/:campaignId`, and `/team/members/:memberId` remain accessible. Personal **Tasks** continues showing the user's own runs.

**All-Staff Shared** includes everyone automatically; other workspaces rely on invitations from the owner or authorized members. Joined colleagues can be organized into groups at `/settings/groups`. Each member can belong to multiple groups, with a primary group serving as default attribution; if unset, the first assigned group is used, or the member stays ungrouped. **Team activity** reports activity only within that team. When a page moves to the background or goes offline, recent saves and work status remain readable while live online indicators expire.

## Who Can Change What

| Role | View & Comment | Proposal | Main Draft & Redo | Assign & Review |
|---|---|---|---|---|
| Joined viewer | Whole workspace | None | None | None |
| Regular editor | Whole workspace | Own independent branch | Can create own work | May submit own work for review |
| Explicit collaborator | Whole workspace | Yes | Linked work | Can submit for review; cannot complete directly on assignee's behalf |
| Assignee | Whole workspace | Yes | Assigned work; can designate collaborators | Can withdraw review, complete no-review work, reopen, or archive |
| Direct or indirect manager | Whole workspace | Yes | Work assigned to subordinates at any level | Can assign or reassign to subordinates at any level; direct manager is default reviewer when present |
| Group lead | Whole workspace | Yes | Group work | Group assignment, reassignment, review settings, and review |
| Workspace owner or Enterprise Manager | Whole workspace | Yes | Whole workspace | Group management and workspace-wide work management |
| Designated reviewer | Whole workspace | Per base role | Per base role | Can review assigned work items |

- Groups exist for delegation and filtering. Users with pending invitations, departed members, or removed members cannot read work items. Demotion to viewer revokes supervisor/lead and collaborator rights. When an assignee leaves or loses edit access, unfinished work transfers to the workspace owner, affected reviews are returned, and historical attribution is preserved.
- The main draft is locked while under review, completed, or archived. To make edits, the assignee or a manager must withdraw review or reopen the work item. Nobody may review a round they submitted themselves. Regular members may post suggestions, while assignees, managers, and reviewers can mark comments as blocking (must-resolve).
- Comments can anchor to the entire work item, a form field, a table row, a canvas node, a specific output, an image point or region, a video time range, or a text span. Replies continue the same thread, and batch comments bind to exact output versions. Generating a newer version preserves original comments on older versions.
- Generation, single-item redo, and initiating generation after confirming copy are billed to the personal credits of whoever clicks to trigger the new run. Enterprise Managers can view balances of supervisors and employees in their enterprise; ordinary collaboration roles never expose personal billing.

## Saving, Rework, and Delivery

1. Self-initiated work starts in `active`; assigned work starts in `todo`. Clicking **Start work** or saving the main draft moves it into active progress. Reporting a blocker requires entering a reason and sends in-app notifications to the assignee, relevant managers, and stakeholders. Upcoming deadlines, mentions, assigned comments, run completions, and review decisions also trigger in-app notifications.
2. Each app instance separately stores the main draft, per-user proposal drafts, and single-output redo drafts. Autosave normally triggers 1 second after typing stops and at most roughly once every 10 seconds during continuous editing. Undelivered drafts are cached in the current browser keyed by account, workspace, app, work item, and branch. Non-overlapping fields merge automatically; same-field conflicts let the user keep local changes, adopt cloud changes, or save as a proposal. Taking over from another person preserves their previously unsaved parameters.
3. Saving versions, generating, adopting outputs, and removing outputs are all logged. Every work version records its parameters plus a manifest mapping logical outputs to specific output versions. Users can diff history, restore parameters only, adopt selected outputs, or restore a complete manifest. Concurrent edits to distinct outputs merge cleanly; concurrent edits to the same output keep the later version as a proposal.
4. Submitting for review requires deliverable outputs, synchronized main-draft runs, and all must-resolve comments closed. Every review decision binds to that round's output versions. If 17 of 20 items are approved and 3 are returned, the 17 approved items stay approved; fixing only the 3 returned items means the next round reviews only those 3. Editing an already-approved item requires re-reviewing that item as well.
5. Once all reviewable outputs are approved—or when a no-review work item is completed directly—the current delivery version is pinned. Downloading the ZIP includes the files and `manifest.json`. While reopened, the previous finalized delivery remains downloadable until the next completion.

## Data Boundaries and Integration Scope

- Built-in app forms, media tools, multi-image model swap, and template apps integrate [AppWorkBar](../frontend/src/components/work/AppWorkBar.tsx). Author-built custom apps must be published first, after which the author confirms copying that version's flow, parameters, and assets to the team. Subsequent upgrades or deletion of the source app do not automatically overwrite the team copy. Apps accessible only via third-party run authorization, personal talent libraries, and canvas-only definitions retain their existing scope. When private talents are involved, collaborators must re-select talents they are authorized to use.
- Legacy personal runs do not convert automatically into team work. Eligible completed personal app runs can choose a target team from the result page and copy over after confirming asset shareability. The team receives outputs, needed asset references, and a restorable form, while the original run and its charges stay in the personal space.
- Shared files register per-team references, preventing direct deletion of the source file from a personal asset library while referenced. Team file URLs are short-lived signed URLs accessible to holders while valid, with the server verifying on every request that the signed member still has team access. Never treat download URLs as permanent references or public external links. Team revocation cannot claw back already-downloaded files.
- Existing team canvases can link to work and save snapshots from **Team work** in the top bar. Live canvas editing permissions still follow project rules. Work review locks the work version while the standalone canvas remains editable. Deliverables must be added explicitly to the work manifest. Once a project enters the trash, its snapshots can no longer be opened from work items. Canvas MCP pairing and authorization scopes continue under their existing rules.
- App collaboration uses autosave, optimistic revision validation, and change notifications. It records no keystrokes, screens, or work hours and does not provide character-by-character collaborative cursors. Browser offline persistence relies on local storage availability. Cached or downloaded files should be handled under the team's device-management policies.

## Development and Rollout

The server entry point is the [Go collaboration service](../backend/internal/collab/service.go), and the frontend entry point is [TeamWorkspace](../frontend/src/views/TeamWorkspace.tsx). [Migration 000052](../backend/database/migrations/2026_12_15_000052_workspace_work.sql) adds group, campaign, work, version, asset, comment, review, event, and notification tables, and adds nullable team references, idempotency keys, and sync indexes to `ai_flow_runs`. Existing personal runs retain null team links.

[Migration 000054](../backend/database/migrations/2026_12_15_000054_team_reporting.sql) adds `manager_id` and `can_invite` on members and `reviewer_auto` on work items. Historical members default to null direct manager and disabled invite permission, and reviewers designated on existing work items stay intact. Run migrations before deploying the Go service and frontend. Keep the new columns and indexes in place if rolling back binaries.

[Migration 000058](../backend/database/migrations/2026_12_16_000058_enterprises.sql) adds enterprises, enterprise accounts, workspace ownership, and managed-member flags. Pre-upgrade teams with joined members (their owners and joined members) and owners of workspaces with existing team work retain the **Legacy collaborative workspace** identity. The migration never infers employers from historical invites, grants manager rights, or merges into a new enterprise. This compatibility identity continues collaborating within its prior scope without creating enterprise workspaces or new invites. Ordinary accounts holding only pending invitations remain personal accounts. Before production rollout, verify legacy memberships, work ownership, and personal data isolation on a copy.

[Migration 000059](../backend/database/migrations/2026_12_16_000059_enterprise_memberships.sql) changes account uniqueness to `(user, enterprise)` and records group-linked team workspaces, supervisor invites, and enterprise attribution for new generation runs not tied to a work item. Cross-enterprise membership is available only to Enterprise Managers. Keep both migrations and apply them in numbered order during deployment.

1. Configure MySQL 8, Redis, existing JWT settings, and storage signing keys for the target environment. Back up the database first, dry-run migrations on a staging copy, and verify index creation time on large tables. The Go server also applies unapplied migrations on startup.
2. Set `APP_ENV` and `WORKSPACE_COLLAB` in the backend environment. `off` disables collaboration; a comma-separated list of workspace public IDs enables only those teams; `*` enables all teams. An empty value enables collaboration by default only in `local / development / test`. Set `APP_ENV=production` explicitly in production. Full enterprise collaboration requires `WORKSPACE_COLLAB=*` to cover auto-created member workspaces. Keep configuration and signing keys identical across replicas.
3. Roll out database and backend updates before the frontend. Ensure reverse proxies route `/api/team/events`, `/storage/private/team/`, and download paths to the Go service, disable buffering for SSE, and disable shared caching for private files and work responses. Verify MySQL and Redis via `/api/health`, then confirm `GET /api/workspaces` returns `collaboration: true` for target workspaces.
4. Run the verification checklist below on a pilot workspace before expanding. For rollback, stop new submissions first, allow in-flight runs to finish and confirm `work_synced_at`, then remove the workspace ID or set `WORKSPACE_COLLAB=off`, restart the service, and refresh workspace lists. Disabling stops team entry points, reads, signed files, and background sync while keeping tables, history, and file references intact so re-enabling can resume catch-up sync. No backfilling of personal records is needed.

```sh
cd backend
go run ./cmd/migrate
go run ./cmd/server
```

### Workspace Desk Upgrades

[Migration 000063](../backend/database/migrations/2026_12_16_000063_image_feedback.sql) adds the per-image feedback table tracked by workspace, run, and original output index. Feedback, events, and inbox notifications write within one transaction with no migration of historical runs required. Back up before deploying, and retain the new table on rollback.

[Migration 000062](../backend/database/migrations/2026_12_16_000062_member_libraries.sql) records asset start markers for active members and manager personal-workspace markers, and creates default campaigns for empty teams. The upgrade itself never exposes existing members' older private materials. Historical authorization sets asset start markers and run/canvas upper bounds only for confirmed employment relationships without mutating original records. Access on member onboarding, role changes, and offboarding is enforced server-side from active memberships.

[Migration 000061](../backend/database/migrations/2026_12_16_000061_workspace_results.sql) creates the mapping table between standalone runs and deliverable copies, deduplicated per run. Back up before migrating; upgrading does not bulk-copy historical runs. Keep the mapping table and created work items on application rollback. The [workspace desk integration suite](../scripts/test-workspace-desk.mjs) is strictly for local isolated databases and mock generation environments.

### Per-Image Feedback Verification

The local [workspace desk integration script](../scripts/test-workspace-desk.mjs) verifies multiple images within one run, pin markers, concurrent deduplication, stale operations, unauthorized rejections, cross-workspace notifications, replies, filters, saving deliverable copies, and formal sign-off. Desktop manager and mobile member accounts completed end-to-end browser verification from pin annotation to reply using isolated accounts.

### Acceptance Testing

Run integration scripts only against disposable local databases—they create test accounts, teams, and assets. The backend must run with a registrable JWT environment, `AI_PROVIDER=mock`, `WORKSPACE_COLLAB='*'`, empty platform generation keys, and isolated storage. Client-side variables only guard the scripts; verify that the backend server itself is running in mock mode before executing. Match the URL port to your local Go server. Point `BM_PASSWORD_FILE` to a local test BM password file outside the repository. On a fresh migrated test database, run `go run ./cmd/bm -password-file "$BM_PASSWORD_FILE"` once inside `backend/` to create the test BM.

```sh
(cd backend && go test -p 1 ./... && go vet ./internal/collab ./internal/flowrun ./internal/handlers)
(cd frontend && npm run typecheck && node --test --test-concurrency=1 tests/*.test.mjs && npm run build)
AI_PROVIDER=mock WORK_TEST_URL=http://127.0.0.1:8788 node scripts/test-enterprises.mjs
AI_PROVIDER=mock WORK_TEST_URL=http://127.0.0.1:8788 node scripts/test-team-work.mjs
AI_PROVIDER=mock WORK_TEST_URL=http://127.0.0.1:8788 node scripts/test-team-reporting.mjs
```

- After starting Vite locally, run `node frontend/scripts/check-help-library.mjs http://127.0.0.1:5173` in a Node environment with Playwright installed. The script talks only to localhost and uses stubbed responses to verify menu order, illustrations, filters, and app image pickers across personal, solo-workspace, team, and mobile views.
- The [enterprise acceptance script](../scripts/test-enterprises.mjs) requires a local HTTPS mock mail service writing 6-digit verification codes by recipient address into `TEST_MAIL_DIR`, restricted to `@example.test`. Never connect to a real mail provider. It covers sign-up credit grants, new enterprise managers, personal-account isolation, cross-enterprise denials, multi-manager visibility, canvas links, trash, must-resolve comments, concurrent credit transfers, demotion, and offboarding handover.
- The [multi-account script](../scripts/test-team-work.mjs) covers pending invitations, last-member departure, team library sharing and search, privacy boundaries, in-group/out-of-group permissions, reassignment and review, concurrent saves, proposals, redoing item #5, batch tables, 17+3 re-review, delivery ZIPs, canvas revisions, signed-URL revocation, template copies, and importing personal results.
- The [reporting-hierarchy script](../scripts/test-team-reporting.mjs) covers delegated and revoked invites, cross-workspace isolation, multi-level assignment, manager changes, cross-group assistance, default and explicit reviewers, concurrent cycle checks, and departure/re-entry. It must only run in a local mock environment.
- With two separate browser accounts, verify employee saves synchronizing into the supervisor view, edit the same field offline and reconnect, and confirm original-draft backup. Browser tests covering paid-app quoting and generation must point to an isolated local mock model service; empty platform keys reject quoting requests that require live models as expected.
- When troubleshooting, check workspace selection, role, work status, and revision first, then inspect running jobs and sync timestamps. Reload the current version on single-output conflicts to avoid triggering duplicate generations. Never log JWTs, full signed URLs, raw forms, or assets.

See also [HTTP API](api.md#team-work), [Updates and reconnection](collab-protocol.md#team-work-events), [Job synchronization](async-worker.md#team-app-jobs), and [Canvas snapshots](canvas-schema.md#team-work-snapshots).

### 2026-12-15 Local Acceptance Record

Verified empty-database migration, idempotent re-migration, health checks, and 11 multi-account API scenarios against isolated MySQL 8, Redis, and mock model environments. Full Go tests, `go vet ./...`, 384 frontend tests, typecheck, production build, and app language/catalog checks passed. Desktop browsers verified supervisor reassignment, cross-account image swaps with backups, offline reconnection, proposals, image annotations, reviews, single-item redo, and instant team permission switches. Mobile viewports verified team activity, work details, and image comments. Help docs and asset-source labels were checked across all seven UI locales (Simplified Chinese, English, Japanese, Korean, Spanish, French, German). Browser tests covered the first colleague joining, the last member leaving, single selection in apps, and cross-library multi-selection on the canvas. No external paid models were called.

Additionally, with 100 members and 10,000 synthetic work items locally, each endpoint was warmed once and sampled serially 25 times. P95 latencies for a 30-item work list, team statistics, and member activity were roughly 3 ms, 9 ms, and 26 ms respectively. This benchmark is meant only to catch local query issues; production capacity must also factor in network latency, concurrent online users, and generation frequency.

### 2026-12-15 Org Chart and Tutorials Local Acceptance

Upgraded existing members and pending reviews from migration 000052 to 000054; original inviters, designated reviewers, and pending review states were preserved while existing members kept null direct managers and no extra invite permissions. Re-running migrations produced no further changes. Passed 388 frontend tests, typecheck, production build, seven-locale checks, full Go tests, and `go vet` on an isolated copy. All 11 existing scenarios plus 5 new multi-account scenarios passed. Browser testing verified org-tree search and collapse, invite-permission and reassignment sync, direct/all-reports filtering, supervisor assignment, and 8 new illustrated tutorials.

### 2026-12-16 Enterprise Accounts Local Acceptance

Executed migration 000058 on isolated MySQL 8 and Redis. Verified legacy team samples covering joined members, historical work owners, pending invitations, and BMs without automatically assigning enterprise ownership or manager roles. Passed full Go tests and `go vet`, 501 frontend tests, typecheck, production build, and 17 multi-account scenarios covering two managers viewing an employee's new and legacy workspaces, cross-enterprise denials, protected manager roles, unlinked generation outputs, canvas permissions, trash, must-resolve comments, credit reservations, duplicate requests, concurrent transfers, and post-offboarding assignment blocks. Browser checks covered BM provisioning, manager credit transfers, comments, personal entry points, and narrow viewports using the mock generation service.

### 2026-12-16 Workspace Desk and Navigation Local Acceptance

Tested in an isolated environment with real MySQL and Redis and mock generation. Verified cross-workspace manager follow-up, viewer comment vs. approval isolation, non-member and cross-enterprise isolation, concurrent saves on the same output, and viewing comments on the prior version after single-item redo. Desktop and mobile checks verified workspace switching, campaign and canvas links, apps, task history, and illustrated help guides. Only deliverables from standalone enterprise runs can be saved as work items; intermediate steps such as slicing are excluded from deliverables.
