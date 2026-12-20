# API Reference

> **English** · [简体中文](zh-CN/api.md)

Conventions:
- All responses share the unified envelope `{ "code": 0, "message": "ok", "data": ... }`, where `code != 0` indicates a business error.
- HTTP status codes: 4xx for client errors (invalid parameters / not found / validation failure), 5xx for server errors.
- Standard authentication uses Bearer JWT. Selecting a test user via `X-User-Id` is only supported in mock mode.

## Enterprises and Accounts

Registration requires email verification. The personal edition creates a personal account, while the enterprise edition creates a standalone enterprise with the registrant as its first manager. The user object returned by login and `GET /api/auth/me` includes `account_type` (`personal`, `enterprise`, or `bm`), along with `enterprise_id`, `enterprise_name`, `enterprise_role`, `home_workspace_id`, and `shared_workspace_id`. Enterprise roles are `manager`, `supervisor`, and `employee`. Pre-upgrade collaborators retain access to their original workspaces with an empty enterprise ID. See [Account and Rollout Guide](team-work.md).

| Method & Path | Permissions & Behavior |
|---|---|
| `GET /api/bm/enterprises`, `POST /api/bm/enterprises` | BM queries enterprises by `q, page` or creates an enterprise with `{name}` |
| `GET /api/bm/enterprises/{id}`, `POST /api/bm/enterprises/{id}` | BM inspects an enterprise and its members, manages accounts, and appoints/removes managers |
| `GET /api/enterprise`, `POST /api/enterprise` | Managers view and manage their own enterprise, including members, reporting lines, balances, and transferable credits. Cannot modify other managers |
| `GET /api/enterprise/activity` | Managers view enterprise-wide works, canvas projects, or app generation runs. Requires `kind=works`, `projects`, or `runs`; filterable by member ID `user`, title `q`, and `page`. Includes archived works, trashed projects, and records from removed members |
| `GET /api/enterprise/invitations` | Supervisors view the `groups` they lead and unexpired `pending` invitations |
| `POST /api/enterprise/invitations` | Supervisors create or revoke single-use invitations; invitees preview and accept them (see below) |
| `GET /api/enterprise/runs/{id}/results` | Managers view the final text and displayable outputs of enterprise app runs not linked to a work (supports `page`). Runs linked to a work use the standard work detail and comment endpoints |

When serving as manager of multiple enterprises, pass the query parameter `enterprise` with the enterprise public ID on `/api/enterprise` and `/api/enterprise/activity`. The server verifies the active role and defaults to the first valid manager role ordered by enterprise ID when omitted. Workspace responses include `enterprise_id`, `enterprise_name`, and the company-wide workspace flag `common`. When creating a workspace, pass `X-Workspace-ID` to specify a workspace under the current enterprise.

Paginated lists start at page 1 with 25 items per page. Management endpoints accept the following JSON actions, with all IDs represented as public strings:

- `{action:"rename",name}` renames the enterprise.
- `{action:"bind",email,role,lead_id?,team_name?}` binds an existing registered account (BM only). Holding roles across multiple enterprises is restricted to managers. Binding preserves existing credentials and credits, and does not share existing personal projects, historical runs, or assets by default. Passing `team_name` when creating or binding a supervisor also creates a team workspace and its corresponding primary group.
- `{action:"create",name,email,password,role,lead_id?,team_name?}` provisions a standalone enterprise account with zero initial balance. The email must not already be registered. The first manager is created by BM.
- `{action:"role",user_id,role,lead_id?}` sets the role and direct supervisor in the company-wide workspace. Omitting `lead_id` clears the supervisor. Supervisors can report to managers, and employees can also report to supervisors. Only BM can appoint or remove managers.
- `{action:"remove",user_id}` revokes access to the enterprise while retaining historical records. The user can log in again if they hold another enterprise identity; otherwise the account is disabled. Changing a role or removing a member invalidates existing login tokens. Demoting or removing the last active manager returns 409.
- `{action:"transfer",user_id,amount,receipt}` transfers available credits from a manager's own balance to an active supervisor or employee (managers only). `amount` must be an integer from 1 to 999999. `receipt` must be 6 to 48 characters of letters, digits, underscores, or hyphens. Insufficient balance returns 402; duplicate receipts do not debit again. Both ledger entries and the audit record are committed in a single transaction.

Supervisors submit `{action:"invite",group_id,email}` to `POST /api/enterprise/invitations` and may only choose groups they lead in an enterprise collaborative workspace. The `token` in the response is returned only once and should be shared privately via the URL fragment `/join#<token>`. Only its hash is stored in the database. Invitations expire after 7 days; re-inviting the same email revokes the previous link. Revoking uses `{action:"revoke",id}`. After signing in with the invited email, the invitee submits `{action:"preview",token}` to inspect the enterprise, team, and supervisor, then submits `{action:"accept",token}` to confirm. Binding, setting the supervisor and primary group, joining linked workspaces, and consuming the invitation execute in a single transaction. Cross-enterprise reassignment, reuse, and revoked invitations are rejected.

## Workspaces

| Method | Path | Body | Description |
|---|---|---|---|
| GET | /api/workspaces | - | Lists workspaces owned or joined by the current user, returning `role`, `collaboration`, and `pending_invites` |
| POST | /api/workspaces | `{name, description?}` | Enterprise members create a new workspace; enterprise managers are automatically added; returns workspace and collaboration status |
| PUT | /api/workspaces/{id} | `{name, description?}` | Workspace owner or enterprise manager updates the workspace |

Project listings, project trash, creating a project, and creating a project from a template accept `X-Workspace-ID`. When omitted, enterprise accounts default to their own enterprise workspace and personal accounts use their personal workspace. Duplicating a project keeps it in the original project's workspace. See [Workspace Collaboration](#workspace-collaboration) for project and canvas permissions among workspace members. When `collaboration` is true, [Team Work](#team-work) is enabled. Credits and private asset libraries remain bound to individual accounts.

## Project

| Method | Path | Body | Description |
|---|---|---|---|
| GET | /api/projects | - | Lists projects in the current workspace; `personal=1` returns only the user's own legacy personal projects not assigned to a team |
| POST | /api/projects | `{name, description?, width?, height?, folder_id?}` | Creates a project and automatically initializes an empty canvas |
| GET | /api/project-folders | - | Lists top-level folders for the current account and workspace |
| POST | /api/project-folders | `{name}` | Creates a folder (name must be 1 to 80 characters) |
| PUT | /api/project-folders/{id} | `{name}` | Renames a folder |
| DELETE | /api/project-folders/{id} | - | Deletes a folder, keeping its projects and moving them back to the workspace root |
| PUT | /api/projects/{id}/folder | `{folder_id}` | Moves a project into a folder in the same workspace; pass `null` to move back to root |
| GET | /api/projects/{id} | - | Project details |
| PUT | /api/projects/{id} | `{name?, description?, cover_asset_id?}` | Updates a project |
| DELETE | /api/projects/{id} | - | Soft-deletes a project |
| POST | /api/projects/{id}/duplicate | - | Duplicates a project (including its canvas and workflow shell) |

Folder operations as well as listing, creating, and moving projects accept `X-Workspace-ID` to target a workspace, defaulting to the account's default workspace. Project lists and details return `folder_id` (public ID or `null`). Duplicated projects inherit the source project's folder.

## Canvas

| Method | Path | Body | Description |
|---|---|---|---|
| GET | /api/projects/{projectId}/canvas | - | Returns the primary canvas `id`, `canvas_json`, and `revision`, creating the primary canvas if absent. Pass `canvas_id` to query a specific canvas |
| POST | /api/projects/{projectId}/canvas/save | `{canvas_id?, canvas_json, base_revision?}` | Persists the full canvas document; returns `id`, `saved`, and `revision` |
| POST | /api/canvas/{id}/export/png | `{data_url: "data:image/png;base64,..."}` | Persists a frontend-exported PNG and returns an Asset |

When Studio saves an existing canvas, it passes the `revision` returned by the last read or save verbatim as `base_revision`, together with the corresponding `canvas_id`. The revision value is the SHA-256 digest of the stored canvas JSON; clients do not compute it themselves. The server checks the revision within the same database update. Stale revisions return HTTP 409 with `canvas_conflict`; clients should pause automatic retries and offer a "save as copy" action. Resubmitting a document whose content is identical to the current revision succeeds. Legacy clients that omit `base_revision` can still overwrite. No extra database columns are required.

## Asset

| Method | Path | Body | Description |
|---|---|---|---|
| POST | /api/assets/upload | multipart `file`, `project_id?`, `group?`, `tags?` | Uploads images, videos, audio, PDF, TXT, and ZIP files to the personal asset library. Returns the storage URL, `mime_type`, and `file_size` (bytes). Tags use the same format as asset updates. |
| GET | /api/assets | `scope?`, `type?`, `group?`, `q?`, `before_id?`, `limit?` | When `type` is omitted, no file-type filter is applied. Supported values: `image`, `video`, `audio`, `pdf`, `other`. Pagination runs after filtering by type. PDFs are identified by MIME type or file extension even when stored as `other`. `other` includes TXT and ZIP but excludes PDF. Returns `items` and `next_before_id`; each item includes nullable `mime_type` and `file_size`. |
| GET | /api/projects/{projectId}/assets | - | Lists assets belonging to a project |
| DELETE | /api/assets/{id} | - | Deletes an asset (and removes its local file) |
| POST | /api/import/video-link | `{url, project_id?}` | Imports a TikTok, Instagram Reels, or direct video URL, returning `{asset_id, url, poster_url, platform, title, author, duration, width, height, transcript, transcript_cues, source_url, cached}`. Reused per account by video identifier; signed direct links preserve query parameters. Returns 422 prompting local upload for YouTube or Douyin when no reusable file exists, without making paid lookups. Verifies the video stream before fetching captions; maximum video size is 80 MiB. |
| POST | /api/video/trim | `{asset_id?, url?, start_sec, end_sec, project_id?}` | Trims an authorized video via FFmpeg, producing an MP4, poster image, and adjusted `transcript_cues`. Each `{start,end,text}` timestamp is offset from the trimmed clip start in seconds. Untimed full transcripts are not carried into trimmed clips. |

### Talent Image Previews

`GET /api/talents` and `GET /api/talents/{id}` display covers via `cover_display_url`, and talent details display generated images via `assets[].display_url`. In draft or active state, both AI talents and real talents with valid consent prefer generated first-party CDN images. When newly generated front candidates or standard views are already registered as stable user CDN images, the URL and dimensions are saved directly without downloading copies into the talent private directory. Legacy records can still fall back to signed copies via `cover_url` and `assets[].url`. When canvases or flows retrieve images via `views` or `talent_pack`, matching user CDN URLs are reused while unregistered legacy images remain signed inputs. Uploaded original photos, uploaded photos set as the front anchor, consent documents, and talent videos continue to require signed access.

### Talent Profiles and Reference Photo Generation

`PUT /api/talents/{id}` accepts the same `attributes` fields used on creation: `age`, `gender`, `heritage`, `skin_tone`, and `body_type`. Submissions replace the entire object, and the editor preserves unshown attributes. Editing profile fields never triggers automatic image generation or overwrites existing photos.

When calling `POST /api/talents/{id}/generate` with `kind=front_from_photos`, you may pass `reference_asset_id` to designate the primary source photo. Only approved original photos or uploaded front photos belonging to that talent profile with no generation record are accepted; invalid selections return 422. When omitted, the server prioritizes the uploaded photo set as the front anchor, then fills up to four photos in reverse upload order. By default, front candidates and standard views for both real and AI talents pull long hair into a low bun and comb short hair back so the forehead and ears are clearly visible; real talents retain their original hairline, hair color, and texture. A non-empty `base_hair` overrides this default hairstyle.

### Real Talent Likeness Consent

Creating a `source=real` profile via `POST /api/talents` requires `consent.third_party_ai_processing=true`; missing or false returns 422. Reconfirmation uses `PUT /api/talents/{id}` with the same `consent` object. The updated UI submits only the checkbox without requiring scope, expiration, or uploaded documentation. Open-ended consent returns `consent_expires_at=null`. Explicit expiration dates sent by legacy clients are still validated, and existing expiration dates remain enforced. Profiles with expired or missing consent cannot be used for generation or reading private photos until reconfirmed.

## AI

| Method | Path | Body | Description |
|---|---|---|---|
| POST | /api/ai/chat | `{prompt, project_id?}` | General chat; returns `{reply, suggestions[]}` |
| POST | /api/ai/generate-image | `{prompt, width?, height?, n?, project_id?}` | Generates images and automatically persists Assets |
| POST | /api/ai/design-plan | `{brief, project_id?, context?}` | Produces a structured design plan |

Example `suggestions` array showing the four suggestion types

```json
[
  { "type": "text", "title": "...", "content": "..." },
  { "type": "image_task", "title": "...", "prompt": "...", "count": 1, "size": "1080x1440" },
  { "type": "palette", "title": "...", "colors": ["#202712", "#FFFFFF"] },
  { "type": "design_plan_hint", "title": "...", "intent": "campaign_design" }
]
```

`design-plan` response schema:

```json
{
  "intent": "campaign_design",
  "deliverables": [{ "type": "poster", "platform": "xiaohongshu", "size": "1080x1440" }],
  "brand_direction": { "style": "...", "colors": ["..."], "font_style": "..." },
  "tasks": [{ "type": "copywriting", "title": "..." }]
}
```

## AI Runs

The `/api/ai/*` endpoints above execute synchronously, persisting one `ai_prompt_runs` record per call that can be queried via the two endpoints below.

| Method | Path | Description |
|---|---|---|
| GET | /api/ai/runs?project_id=&intent= | Lists runs for the current user (up to 50) |
| GET | /api/ai/runs/{id} | Single run including `status`, `output_json`, and `error_message` |

Allowed `intent` values: `chat`, `image`, `design_plan`.

## Workflow

| Method | Path | Body | Description |
|---|---|---|---|
| GET | /api/projects/{projectId}/workflow | - | Returns `{workflow, nodes[], edges[]}` |
| POST | /api/projects/{projectId}/workflow/save | `{name?, nodes, edges}` | Replaces all nodes and edges |
| POST | /api/workflow/{id}/run | - | Simulated topological execution; returns `{order, log[]}` |

Node structure:

```json
{
  "node_key": "abc12345",
  "type": "brief|copy|image_gen|export",
  "position_x": 120,
  "position_y": 200,
  "config_json": { "brief": "..." }
}
```

Edge structure:

```json
{
  "source_node_key": "...",
  "target_node_key": "...",
  "source_handle": null,
  "target_handle": null
}
```

## Artoday Canvas, Profile, and Trash Additions

The following endpoints reuse standard login authentication, public IDs, and the response envelope, scoped to the current user. Apply `2026_12_12_000032_profile.sql` before switching to a server release that queries the new profile fields.

| Method & Path | Request & Response |
| --- | --- |
| `GET /api/auth/me` | Adds `occupation` and `bio` to the user profile. |
| `PUT /api/auth/me` | Accepts `{name, occupation, bio, avatar_id?}` and returns the updated user. `name` is required; max lengths for the three text fields are 120, 80, and 500 characters respectively. Omitting `occupation` or `bio` clears them. `avatar_id` only accepts an uploaded image ID owned by the user; omitting it or passing an empty string preserves the current value. Validation errors return 422. |
| `GET /api/projects?scope=trash` | Lists the current user's soft-deleted projects. Regular project listings exclude soft-deleted projects. |
| `POST /api/projects/{id}/restore` | Clears a project's deletion timestamp and returns `{id, restored: true}`. Returns 404 if unauthorized, not found, or already restored. |
| `GET /api/assets?scope=trash` | Lists the current user's hidden assets. Restore via `PUT /api/assets/{id}` with `{"hidden":false}`, preserving the original file and canvas references. |
| `GET /api/canvas/{id}/versions/{versionId}` | Returns read-only `{canvas_json}`. The version must belong to the canvas and its parent project must remain accessible; returns 404 otherwise. |

"Open as Copy" in the version panel reads the snapshot, creates a new project, and calls the new project's canvas save endpoint. The legacy in-place restore endpoint remains available. Single-image comparison only changes the selection and viewport. Both paths continue to use the existing `BoardDoc` format.

## Viral Community

Authenticated users can browse all public works at `/community`. Regular users and back-office administrators share the read endpoint. Both works and projects use public IDs.

| Request | Behavior |
| --- | --- |
| `GET /api/community` | Sorted by newest published by default. Pass `id` to fetch a single item, `scope=mine/saved` for published or saved items, and combine filters `kind=image/video/text`, `source=user/system`, and `access=reference/free/paid/remix` (where `remix` covers all remixable works). `q` searches titles, bodies, author display names, and system translations. Paginate with the last item's `before` ID (up to 24 items per page); returns `{items,more}`. |
| `POST /api/community` | Publishes a user work; returns 201 and `{id}` on success. Source, author, and media kind are determined server-side. |
| `PUT /api/community/{id}/save` | Submit `{"saved":true}` to bookmark or `false` to remove; idempotent on repeat calls. |
| `POST /api/community/{id}/remix` | Pass `{expected_price}` to confirm the credits due; returns `{project_id,charged}`. First creation returns 201; an existing copy returns 200 with 0 charged. |
| `DELETE /api/community/{id}/snapshot` | Author permanently disables remixing, clearing the snapshot while keeping public display content and existing copies. |
| `DELETE /api/community/{id}` | Author unpublishes the work, stopping display and remix creation and removing the snapshot and its file references. |
| `POST /api/bm/community`, `DELETE /api/bm/community/{id}` | Back-office administrators only: publish system-curated works or remove community works, recorded in the admin audit log. |

Publishing requires `title` (1–100 characters), `access`, `consent: true`, and at least one of: `body` (up to 4000 characters), source `link` (HTTP(S), up to 1024 bytes), or public `preview` (ordered URLs of the user's own images or videos, up to 9 items). Items with video are classified as `video`, else images as `image`, else copy/links as `text`. Saving a source link does not trigger scraping. The collection form may explicitly call `POST /api/import/link` to extract images from public product pages or direct image URLs into the personal asset library, with editable title/body and individually selectable preview items. Videos can be uploaded or picked from the asset library. Reference-only posts use `access=reference` and do not read the canvas. Free remixes use `free`; both `reference` and `free` have `price` 0. Paid remixes use `paid` with an integer `price` from 1 to 100000. Remixable works additionally require the author's own `project_id` and primary canvas `revision`, and previews must come from that canvas revision.

List responses return only public display fields, `preview: [{type,url}]`, element and asset counts, save/remix statistics, and caller flags `mine/saved/unlocked/copy_id`. On remix, the server validates the [published snapshot](canvas-schema.md#community-remake-snapshots) and creates the personal project, asset records, unlock record, and credit charge in a single transaction. Authors remix their own works for free. Each user is charged at most once per work; unlocked users whose original copy is in the trash can recreate it for free while remixing remains enabled. Credits are collected by the platform with no author revenue split at this stage. Remixing does not invoke any model; subsequent executions follow standard billing rules.

Insufficient balance returns 402; no access, unpublished, or remix disabled returns 404; stale revision, price mismatch, or disabled credit settlement returns 409; missing share consent or invalid content/assets returns 422. Failed requests never deduct credits.

## Pinned Apps

After signing in, `GET /api/me/app-pins` returns the current account's pinned apps. `data.ids` is ordered with the most recently pinned items first, or an empty array if none exist. The home page, App Center, and sidebar read the same list across devices. Legacy URLs `/apps?tab=saved` and `/apps?tab=pinned` open the same view.

Legacy app favorites migrate per browser and account. After reading the server list successfully, the client deduplicates and backfills missing entries from `creator.market.favorites.<user_id>`. The local key is cleared only after the server confirms persistence; interrupted migrations retry on the next load. Prompt and work bookmarks remain separate.

Submit `{"id":"clone_detail","pinned":true}` via `PUT /api/me/app-pins`, or set `pinned` to `false` to unpin. Repeating the same state does not create duplicates or change order. The server updates a single entry per signed-in account and returns `data.pinned`. Identifiers may be app IDs, editor routes like `/apps/edit/ghost`, or video shortcuts like `video:ugc`. Missing boolean values, malformed IDs, or IDs exceeding 128 bytes return HTTP 400. The client resolves identifiers against the current available catalog rather than navigating blindly to stored strings.

See the [ai_app_pins migration](../backend/database/migrations/2026_12_15_000051_app_pins.sql) for table schema. During deployment, start the new Go service and confirm the migration succeeds before rolling out the frontend.

## Creation Defaults and Platform Engine

BM centrally manages the SuanXi API key at `/bm/engine`. Users purchase credits at `/settings/topup` and view history at `/settings/ledger`. Personal credential endpoints reject binding the platform engine. Production runs with `CREDITS_MODE=enforce`, reserving before settlement and returning `insufficient_credits` when the balance is insufficient.

The user object returned by login, registration, and `GET /api/auth/me` includes `is_admin`, `is_super_admin`, `admin_studio`, and `creation_defaults`. Only when `ADMIN_STUDIO` is enabled on a self-hosted instance is `admin_studio` true for super-admins, allowing switching between the creation workspace and the admin console; this field itself does not grant administrative permissions. `demo_mode` on the user object is true only when demo services are enabled and credit billing is disabled, causing the frontend to label quotes as simulated. Defaults are split into `personal` and `platform`, with write scope enforced server-side based on the account and endpoint.

| Method | Path | Behavior |
| --- | --- | --- |
| PUT | /api/me/creation-defaults | Replaces the current account's personal overrides |
| PUT | /api/admin/creation-defaults | BM only: replaces platform defaults |
| GET | /api/admin/engine-key | BM only: returns `configured`, `environment`, `version` |
| PUT | /api/admin/engine-key | BM only: sets the platform key by submitting `api_key` and passing the version in `If-Match` |
| DELETE | /api/admin/engine-key | BM only: removes the platform key, passing the version in `If-Match` |

Creation default requests and responses share the same format. Use `revision` 0 on the initial write, then adopt the new `revision` from each response. Omit a field to remove an override while retaining other entries. Supported model roles are `image`, `video`, `text`, `vision`, and `agent`. Version conflicts return 409, unauthorized requests return 403, and parameters violating node definitions return 422.

```json
{
  "revision": 0,
  "models": { "image": "nano-banana-3" },
  "nodes": { "generate_image": { "count": 2, "raw": false } }
}
```

## BM Operations and Top-Up Requests

Run `cd backend && go run ./cmd/migrate` to apply migrations 000034 and 000035. Only database-bound super-admins in JWT mode may access `/api/bm/*`. User and order IDs use public IDs. Paginated lists return `items` and `more`, starting at `page=1` with at most 25 items per page.

| Endpoint | Description |
| --- | --- |
| `GET /api/bm/overview` | Users, negative balances, monthly top-ups and usage, unreleased reservations, billing mode, and credit conversion rate |
| `GET /api/bm/users` | `q` searches email and display name; `filter` supports `active`, `disabled`, `negative`; `user` filters to a specific account |
| `PUT /api/bm/users/{id}` | Submit exactly one of `disabled` or `plan_id`. Disabling an account rejects logins and authenticated requests |
| `GET /api/bm/plans`, `PUT /api/bm/plans/{id}` | Reads and maintains existing plans. `price` is in cents, `credits` is an integer, `active` controls availability |
| `GET /api/me/topups`, `POST /api/me/topups` | Reads the current user's requests, or submits `plan_id`, `price`, and `credits`. Validates the active listed price; returns 201 on success, or 409 if the price changed or a duplicate request exists |
| `DELETE /api/me/topups/{id}` | Withdraws the current user's pending top-up request |
| `GET /api/bm/topups`, `DELETE /api/bm/topups/{id}` | Reads pending verification requests in submission order, or rejects a request |
| `POST /api/bm/credits` | Submits `user_id`, `kind`, `amount`, `receipt`, and `note`. `kind` is `topup`, `add`, or `subtract`; `amount` is positive with up to two decimal places. Fulfilling a request requires `order_id` with `kind=topup`, and target user and amount must match the original request |
| `GET /api/bm/ledger` | `q` searches users or receipts; `user` limits to one account; `filter` supports ledger types and `manual`. `delta` is the balance change and `credits` is the ledger credit amount |
| `GET /api/bm/audit` | Actor, target, timestamp, note, and receipt. Plaintext platform keys are never logged |
| `GET /api/bm/models` | Platform catalog, disabled status, and price source. Always fetches quotes using the platform key; `refresh=1` forces a refresh. Responses never include keys |
| `PUT /api/bm/models` | `modality`, `model`, and `enabled` to enable or disable associated routes by modality and model ID |

Receipts must be 6 to 64 characters of letters, digits, underscores, or hyphens. Fulfilling a request, recording the receipt, updating the balance, and writing the ledger entry happen in a single transaction. Duplicate receipts or already-processed requests return 409. Manual deductions exceeding available credits return 422. This workflow uses offline confirmation and does not integrate a payment gateway.

### Engine Pricing

`/api/engine/models` returns the catalog for the active credentials, cached per credential for 5 minutes. `price_source` is either `account` or `public`. Images are estimated by resolution tier (`pricing.image`) and count, with reference images priced separately via `pricing.ref`. Videos multiply the `pricing.second` tier by duration in seconds. Text `pricing.input` and `pricing.output` are in USD per million tokens. When tier pricing is absent, `estimated_usd` serves as the per-request reference cost.

Available credits equal the balance minus unreleased reservations. Upstream USD cost is multiplied by `CREDITS_PER_USD` (default 100) and the active multiplier. Reservations and settlements round up to whole credits per billing step; batch jobs sum the integer credits across steps. Actual `billed_usd` takes precedence over `cost_usd`, and an explicit zero remains zero. Streaming response headers may only supply estimates; once a numeric `chatcmpl` task ID is received, the server queries the completed task's settled amount. No charge is made from an estimate alone when no final cost exists. `track` mode permits negative balances, whereas `enforce` mode checks available credits on reservation. Historical records are not repriced when catalog prices change.

## App Version Access Grants and Batch Estimation

Migration 000037 adds `ai_template_access`. After migration 000058, targeted app grants and reads are restricted to active members of the same enterprise. All endpoints below require authentication, and path identifiers use public IDs.

| Request | Behavior |
| --- | --- |
| `POST /api/templates/{id}/versions/{version}/access` | Author submits `email` to grant a registered user read access to a published `board_recipe` version. Re-granting the same version is idempotent |
| `GET /api/templates/{id}/access` | Author lists recipient emails, grant IDs, and versions |
| `DELETE /api/templates/{id}/access/{grant}` | Author revokes a grant. Already copied content and historical runs are preserved |
| `GET /api/shared-apps` | Lists shared versions received by the current user |
| `GET /api/shared-apps/{grant}` | Recipient only: reads version name, version number, and full `recipe`, including parameters, prompts, and pinned Skill instructions |

Shared forms use `tpl:shared_{grant}` as `app_id`, and recipient permissions are verified on both estimation and submission. Recipients use their own model configuration and credit quota. Sharing grants read access to a version copy without edit access to the source template, and cannot prevent recipients from copying the definition themselves.

### Task Center and App Restoration

`GET /api/flow-runs?app_id=&limit=&before=` lists runs for the current account and workspace in reverse chronological order. The optional `before` cursor takes the public run ID of the last item on the previous page (exclusive). `limit` defaults to 20 (range 1–100). Task Center loads 40 items per page and auto-refreshes the most recent page; search, status filters, and counts operate over loaded records.

- Summaries for `market:*` in personal app listings omit `meta.input` and may include `meta.aspectRatio`, `meta.resolution`, and editor route `meta.editor`. When a personal video run lacks a final cover, `input_cover` can display the product thumbnail; it does not count as an output, and `preview` preserves its original finished-output semantics. Public `project_id` may be returned when the run belongs to a project not bound to a team work.
- Clicking a run name restores the submission using `?restore=<run_id>` and `GET /api/flow-runs/{id}` in the current workspace. The URL carries only identifiers and the tool entry. Before restoration, the client checks `app_id` and reconstructs inputs from asset roles, graph nodes, and per-item overrides. During the viral video render stage, it follows `meta.preview_id` to load the original form from the first-frame preview run. Standard `?run=` links for image and video runs retain their existing view behavior.
- The talent library restores generation settings, views, or available original photos from the run record while keeping the current profile attributes and re-checking consent. Quick one-sentence edits use `/apps/runs/{source_run}?quick={id}` and verify the parent run. Pending-confirmation runs continue the existing confirmation flow. Team apps open read-only versions via `work_id`, `instance_id`, and `work_version_id`. When required records or permissions are missing, the user is directed back to the original run. Reading and estimation never trigger, retry, or confirm generation.

`POST /api/flow-runs` uses the exact same `graph`, `bindings`, and `item_overrides` for `dry_run` and submission. Parameters are estimated per item after applying overrides; when `item_overrides` is present, `estimate.item_usd` returns an array of per-item USD estimates in expanded order, `per_item_usd` is the average, `total_usd` is the sum, and `max_cost_usd` is the run budget. Asset imports occur before estimation. Storyboard clip runs use `storyboard-clips`, mapping shot indices to run items in first-frame order.

### Viral Video Remake Outputs and Public Comparison

- Signed-in users can fetch the cached final video via `GET /api/flow-runs/{id}/viral-preview` (default or `?clip=output`), or the cached `ref_video` source clip via `?clip=source`, reusing the run detail endpoint's workspace and read permissions. The `X-Preview-Source` header must exactly match the stored video URL on that side to prevent serving a stale file after a retake. Applies only to completed single-item viral video remake runs, including results pending review. Only locally cached MP4 files on this host up to 32 MiB are served, supporting byte-range requests with `video/mp4` and `private, no-store`. Returns 404 on unauthorized access, URL mismatch, or missing cache; unauthenticated requests are handled by auth middleware. This endpoint performs no external fetching, generation, billing, or public sharing.
- For personal runs with a final video, `/apps/viral-video?restore=<id>` and `?run=<id>` open the final output. Explicitly reusing settings uses `?restore=<id>&edit=1`, checking the preview parent run under existing rules.
- The run owner queries sharing status via `GET /api/flow-runs/{id}/video-share` (returns `data: null` if not shared). `POST` on the same path creates or returns the existing grant `{token, ttl}`, where remaining seconds count from initial creation up to 7 days (repeated calls do not extend TTL). `DELETE` revokes the share and returns `true`. Grants are stored in Redis, bound to the owner, run, and both video URLs. Only completed single-item personal workspace runs with a unique reference video and final video stored in first-party public storage are eligible. Rejected outputs and collaborative runs cannot be shared.
- Guests open `/share/video#<token>`. Anonymous `POST /api/viral-share` submits JSON `{token}`, returns `{tag}`, and sets an `HttpOnly`, `SameSite=Strict` cookie scoped to the media path valid for 1 hour. Reloading revalidates the token. Anonymous `GET /api/viral-share/media?tag=<tag>&clip=source|result` requires that cookie and supports HTTP Range requests. Every request validates the current video URLs and grant; once revoked, expired, or replaced, the link can no longer fetch media. Already buffered or saved copies cannot be recalled.
- Guests can only play the two videos with audio. Responses omit original asset URLs, model parameters, and run details. Do not log share request bodies, cookies, or full URLs containing fragments.

### Canvas Results and Version Checks

- `POST /api/assets/availability` accepts a `urls` array of 1 to 100 first-party media paths. It only checks regular files registered in the caller's asset library without following external links or reading private paths. Returns a map keyed by path with values `available`, `missing`, or `unknown`; unsupported paths are omitted. Recovery uses only `available` records and never invokes generation endpoints.
- `GET /api/templates/{id}/versions` adds `published` to each item. The app editor only allows selecting explicitly published versions, and server-side access granting re-verifies ownership and published status.

### Read-Only Frame Review Links and Video Concatenation

Apply `2026_12_12_000038_frame_reviews.sql` first. The management endpoints below require the project owner to be authenticated.

- `POST /api/projects/{projectId}/review-links` submits `canvas`, `frame`, and `created` (version timestamp in milliseconds), returning `id` and a one-time `token`. Links last 7 days, and the database stores only the token digest. `GET` on the same path lists active links with `id`, `frame`, `created`, and `ttl` (seconds remaining). `DELETE` on `/{id}` revokes a link.
- Browsers open `/review#<token>`; anonymous `POST /api/review` submits only `{token}` and returns `snapshot` and a base64 PNG. Invalid, expired, or revoked tokens, trashed projects, or missing/changed images return 404. Do not log request bodies. Revocation does not affect already open or saved copies.
- `GET /api/video-join` returns `available`. Background jobs continue to use `POST /api/flow-runs`, where the `concat_video` tool produces a single `video` output.

### Per-Row Reference Image Overrides in Tables

Image-list slots in `POST /api/flow-runs` may specify `graph.slots[].group_sizes`. The slot must have `list: true` and appear in `graph.fanout`. The size array follows submission order, up to 12 rows, with 1–8 images per row. Its sum must equal the length of `bindings` for that slot. Regular batch slots still take one image per row, and all fanned-out columns must have the same row count. Non-fanned-out slots continue to be shared across the entire batch.

For example, if rows 1 and 3 use two master images and one standalone image respectively, the master slot's `group_sizes` is `[2, 1]` matching three consecutive images, the product slot passes two images in order, and `meta.batch.rows` is `[1, 3]`. The server stores per-row grouped inputs, includes images wired directly to `reference_images` in per-row estimates, and applies the same grouping and row numbers during estimation and confirmation. No database migration is required.

### Run Details and Single-Item Continuation

`GET /api/flow-runs/:id` returns accumulated raw node parameters for each item in `items[].overrides`, grouped by node `ref`. It may be `null` when no overrides exist, and older servers may omit it. External responses use public talent IDs. Each input slot returns an array (empty array when an optional slot was left blank). Original table row numbers come from `meta.batch.rows[item.index]`, while the rerun endpoint continues to use zero-based item indices.

`POST /api/flow-runs/:id/items/:index/rerun` merges `overrides` per node and field. Omitted parameters inherit that item's previous settings, and the rerun reservation is calculated from the row's effective parameters, directly connected reference images, and affected steps. `steps[].args` in run details is solely for inspecting what was actually dispatched and must not replace editable parameters.

### App Center Form Tasks

`/apps?group=图片编辑` displays 21 dedicated routes across 13 use cases; Pinned Apps keys entries by each route. Standard and batch modes can be pinned independently.

Image editing shares the same `single.json` schema and `market:single` execution protocol. The frontend generates dedicated routes from the preset, batch type, and try-on mode. `/apps/single` and legacy `/apps/t/single` open blank by default and transition into a specific feature once edited. The optional `meta.editor` field in run summaries records the feature key so list views need not return full forms. Legacy runs recover their route from `meta.input` in run details.

| Route | Purpose |
| --- | --- |
| `/apps/edit/custom`, `/apps/edit/grouped` | Custom editing, per-image prompts |
| `/apps/edit/ghost`, `/apps/edit/extract`, `/apps/edit/pattern` | Ghost mannequin, pattern extraction, pattern variations |
| `/apps/edit/background`, `/apps/edit/pose` | Background swap only, pose swap only |
| `/apps/edit/outfit`, `/apps/edit/outfit-compare` | Outfit try-on, multi-outfit comparison |
| `/apps/edit/batch-<feature>` | Batch presets, plus batch actions such as `replace-clothing`, `replace-product`, `translate`, and `ratio` |

Drafts within a browser tab are isolated by account, workspace, feature, and source run. Reloading restores uploaded assets and editable parameters; in-flight uploads and temporary URLs are excluded from drafts. Plain feature links only navigate to the tool and cannot read local drafts across devices.

- `?run=<run>` opens the flow canvas; append `&view=gallery` to view the output gallery. Refreshes only fetch runs visible to the current user, and active runs share a single poller.
- `/apps/edit/custom?source=<run>&step=<ref>` pulls one successful output image from the specified node as the new source image, clearing previous prompts, batch settings, and confirmation state.
- `?reuse=<run>&frame=<ref>` restores only a specified node from standalone edit or text-to-image runs, loading images along original edges and using original indices for per-image prompts. Cross-node dependencies, invalid node refs, and still-running runs are disallowed on this path. Re-estimation is restricted to a single node, and a new run is submitted only when the user clicks Generate.

In `market:single`, `meta.input.editPreset` records the active preset. Standard entry points leave it blank; previous content is restored only when explicitly loading a draft or reusing a run. When a unified-prompt custom edit selects `outfit`, the edit node wires the person to `image` and garments to `reference_images`, preserving try-on roles even after prompt edits. The canvas saves the actual instruction and ordered edges.

When "Pose swap only" is selected, `meta.input.editPreset=pose`. When a pose reference is supplied, `poseFraming` defaults to `reference`, matching the framing and subject proportion of the pose image. Standard pose-library mannequins and depth maps write per-image full-body or half-body framing instructions based on their catalog category. `full` requires head-to-toe framing, while `original` preserves the source crop. Aspect ratio remains governed by `aspect_ratio`. When one-to-one pairing is enabled, each source image uses only its matching pose image by index. Without a pose image, only the source image and editable motion instructions are sent.

The try-on form's `outfitFraming` accepts `full`, `upper`, or `original`. New runs default to `full`; legacy try-on records missing this field reuse original framing. `full` and `upper` support `outfitScene` values `studio`, `window`, and `street`; automatic scenes and `original` framing omit this field.

- When `outfitMode` is omitted or `mix`, a single set of garment images is shared: one image supplies a complete outfit, or two images represent top and bottom in order. Two garment images may set `outfitTopKeep` and `outfitBottomKeep` as integers from 10 to 100 representing the height percentage kept from the top and bottom respectively. Two realistic library outfits start at 30 and 73 and can be dragged to adjust; other images default to keeping the entire image. Only the selected regions are sent to the model, while original assets and run inputs stay intact.
- In standard editing, `outfitMode=compare` enables multi-outfit comparison: one person image and 1 to 5 distinct garment images. The *i*-th `edit_image` node `screen<i>` connects only `primary_1` and `aux_<i>`, producing one image per outfit in selection order. Top/bottom crop parameters are forbidden. Both estimation and submission validate counts, order, wiring, framing, and scene.

After a multi-outfit comparison completes, `/apps/edit/outfit-compare?reuse=<run>&outfit=<i>` restores the original person and the 1-based *i*-th outfit. Re-estimation and submission contain only one node, leaving the original run untouched. If images are missing, successful outputs are matched by node ref; restoration aborts if the correspondence cannot be verified.

**Outfit Lookbook & Wig Batch Series** reuse `POST /api/flow-runs`. The new app uses `app_id=market:outfit_series` and `meta.workflow=outfit_series`. Wig try-on keeps `market:wig_tryon` and switches to batch mode only when `meta.input.seriesMode=true`. Both use `stage=image` without `phase`, and estimate with `dry_run=true`. Legacy wig phased confirmation is detailed in the table below.

- `input.looks` is an ordered array of 1–4 looks. Look 1 has `id=1` and `own=[]`. Subsequent looks have distinct integer `id` values in 2–4, with `own` listing individually overridden roles among `primary`, `model`, `aux`, and `place`; all other roles inherit from Look 1. `name` is up to 40 characters; `product`, `styling`, and `setting` are each up to 500 characters. Wigs additionally select `texture`. See the [options table](../frontend/src/schemas/apps/outfit_series.json) for scene `style` and framing `view`.
- Each look's `shots` contains 1–6 shots with distinct `id` values in 1–6 ordered by the array. Optional `pose` (500 characters) and `ratio` (empty string inherits global) may be set. For multi-image looks, the first shot must use a face-visible framing. `input.imageCount` equals total shots across looks (max 14), outputting `node:screen1,…,node:screenN` in look and shot order.
- Main product and supplementary angles sit in `primary_1…3` (wigs use only the first). Talent, styling, and location use `model_1`, `aux_1`, and `place_1`. Subsequent looks prefix independent role slots with the look ID before the underscore, e.g. `model3_1`. Poses use `lookPose<lookId><shotId>_1`. Submitted `assetRoles`, image slots, and actual node ports must match. The server [rebuilds references](../backend/internal/flowrun/market_lookbook.go) and validates per-image billing, output order, and parameters.
- Redoing a single look or single shot retrieves successful outputs from the source image's parent node, binds `lookAnchor_1` when needed, and sets `anchor=all|look` only on the restored look; other shots still reference the current run's first image. Only newly created nodes are billed. See [canvas wiring](canvas-schema.md#wig-and-outfit-lookbook-batch-sets).

Wig try-on (`market:wig_tryon`) uses `POST /api/flow-runs`; see the [schema](../frontend/src/schemas/apps/wig_tryon.json) for form fields and options. It uses `meta.workflow=wig_tryon`, `meta.stage=image`, and `meta.input.imageCount` equal to 1 plus the number of selected scenes. The scenes array contains 0–5 unique items in order. `wigNotes` and `sceneNotes` are up to 500 characters each, and `custom` requires a description. Each slot takes a single image. Talent library identities are referenced in `model_1` using the confirmed `front` view.

| Submission Phase | Generation & Billing Scope | Nodes & Bindings |
| --- | --- | --- |
| No `meta.phase` | 1–6 images | `screen1` wires `primary_1` (product) then `model_1` (talent), plus `aux_1` if an outfit reference is specified. Each subsequent node wires `node:screen1`, talent, and product in order. |
| `first` | 1 image | Executes only `screen1` while saving selected scenes. On success, continue via `/apps/t/wig_tryon?proof=<id>`. |
| `rest` | 1–5 additional images | Executes only nodes from `screen2` onward, replacing the first-image node with `slot:anchor_1`. Outfit reference stays only in original input metadata for reuse. |

Both phases validate through the same `dry_run=true` estimation. Redoing a single scene submits `rest` with the original studio proof and that scene plus `meta.remake=true`, billing only one image. Downloading original outputs packages the server-reviewed ZIP and appends the confirmed studio proof image in the browser. Server-side `final` always lists only nodes generated in that run.

Promo banners (`market:promo_banner`) support 1 to 5 images. When `meta.input.multiPlacement` is `true`, `placements` holds selected placement IDs in output order, each backed by an independent `generate_image` node. Aspect ratios and compositions come from `frontend/src/schemas/apps/promo_banner.json`. Both estimation and submission verify placements, count, order, and each node's `aspect_ratio`. When multi-placement is disabled or reusing legacy runs, images render at the unified form aspect ratio.

To redo one placement from a completed set, `/apps/t/promo_banner?reuse=<run>&placement=<id>` restores original assets and copy while keeping only the matching placement. Restoration aborts if the placement is invalid, aspect ratio mismatches, or outputs are incomplete. Re-estimation contains a single node, and submitting creates an independent run without modifying the original.

Built-in apps use `POST /api/flow-runs` with `app_id` formatted as `market:<workflow>`, storing the entry point, stage, and form snapshot in `meta.workflow`, `meta.stage`, and `meta.input`. Asset role keys map to `bindings` slot names, and source image URLs are read solely from authenticated inputs. Estimation sends the identical request with `dry_run: true`. List views omit the snapshot, while run details retain the snapshot, graph, actual step arguments, and analysis text.

App nodes carrying `market_app` require a configured platform generation key. If unconfigured, estimation, submission, restoration, reruns, and canvas executions all return HTTP 422. Administrators configure the key at `/bm/engine`. Historical steps with `steps[].result.model` equal to `mock-preview` are labeled as simulated previews in the results view; zero cost alone does not indicate a mock preview.

When copy confirmation is enabled, submit `review` first; on success, the public status becomes `awaiting_confirmation`, and the plan text is loaded from `items[0].steps[0].text`. Generating images uses `stage=image` and links the user's pending-confirmation run of the same app via `meta.confirmedFrom`. Resubmitting the same draft is rejected. Supplying custom copy enters the image stage directly. Long-image stitching supports 2 to 14 images while retaining per-screen outputs.

Sketch render, product four-view, and creative stickers submit `market:sketch_render`, `market:product_views`, and `market:sticker_studio` respectively, using one `edit_image` node per source image with `mode=edit`, `raw=false`, and `market_refs=["primary"]` (1–14 images per run). Their `market_fields` hold material/lighting (`material/light`), angles/background (`angles/backdrop`), or style/outline/paper (`style/outline/paper`), plus optional `notes`. Frontend `imageEdit.recompose` controls UI hints; the backend decides whether recomposition is allowed from mode and app ID, keeping input and aspect-ratio checks while skipping in-place pixel-alignment checks. Following the source image omits `aspect_ratio`; explicit ratios pass the target ratio. Product four-view outputs one composite sheet per source image.

Media tools for watermark removal (`remove_watermark`), HD upscale (`batch_upscale`), and smart cutout (`batch_cutout`) use the `imageEdit` form configuration and invoke `edit_image` with `remove_object`, `upscale`, and `remove_bg` respectively. They accept 1–14 source images, one node per image in order, with `screenN` wired solely to `slot:primary_N`. The snapshot sets `aspectRatio` to `auto` and nodes omit `aspect_ratio`, letting the engine choose the closest supported aspect ratio per source image. Cutout passes the optional target separately in `subject`, and returns an error if background removal fails.

These three apps generate both form controls and canvas node controls from the same JSON Schema. In the node palette, selecting `market:<id>` drops, exports, or executes a standard `edit_image` node. `market_fields` records individual selections while `instruction` holds the rendered instruction. Changing app options rebuilds `instruction`, whereas changing only the model or resolution preserves custom hand-edited instructions. Legacy nodes missing option snapshots continue using the legacy editor. Wiring multiple source images directly expands batch ports in edge order.

New form runs and canvas nodes record the app in `market_app` and the ordered asset roles actually consumed by the node in `market_refs`. Analysis and edit nodes count the source `image` first, followed by `reference_images`; image-generation nodes order strictly by `reference_images`. Role meanings: `primary` (source image or real product), `model` (talent), `reference` (style reference), `aux` (auxiliary image, layout reference, or existing master), `variant` (current SKU variant), and `anchor` (hero first image or generated master). If the received asset count mismatches at runtime, the node returns an error.

Product detail defaults to 9 screens and supports 3, 5, 9, or 14 screens. Garment detail `garmentStyle` supports `minimalist`, `fashion`, `nature`, `selfie`, `film`, and `custom`. Product poster `posterStyle` supports `commercial`, `lookbook`, and `fashion`, with reference-layout mode requiring a dedicated style reference image. New planning runs validate screen count, numbering, and copy across the entire set before image generation.

`market_layout` explicitly indicates layout origin: product poster reference-layout mode uses the first `reference`, and SKU uses uploaded master `aux` or generated master `anchor`. Explicit aspect ratios take precedence; `auto` follows the layout, or falls back to the source image when no layout is specified. Each SKU variant wires only its own image, falling back to the base product only when missing. Auxiliary assets for batch product swap, clothing swap, and background swap are labeled `product`, `clothing`, and `scene` respectively.

Garment visual and garment detail share per-screen asset bindings. Planning nodes pass `market_refs` in `image` then `reference_images` order; image generation nodes follow `reference_images` order. `primary` denotes the garment, `model` the specified talent, and `reference` the style reference. When character continuity is needed, screens 2 onward append `anchor` last, wired to the selected screen-1 output while preserving original asset indices; screen 1 carries outfit continuity while the specified talent defines identity. During planning and generation, garment visual and garment detail with an assigned talent mask high-confidence detected faces on temporary local copies of garment images without altering original assets.

White-background main shots and material close-ups use `market_shot=product_only` and wire only the product. Slots manually set to `model=-1` use `market_shot=no_model`, allowing product, style, lighting, layout, and scene while excluding talent, pose, and hero anchor. The backend verifies actual sources against shot slots and bindings. The first screen number of a phased remaining-screens run is always 2.

In garment visual `meta.input`, `garmentVisualClothingRefCount` and `garmentVisualModelRefCount` record actual garment and talent image counts. Node `market_variant` is determined by character source: `model_reference` for uploaded talents, or `default` for AI-generated people (excluding hidden talent assets). Pre-submission checks verify per-screen asset counts, order, and wiring. Image-generation nodes pass 1-based `market_screen`; a screen aborts if its planned screen number is missing, duplicated, or empty. Per-screen copy takes precedence over the global product title, and confirmed copy overrides the draft.

### System and Personal Prompts

Authenticated users access the following endpoints. System prompts are read-only and identified by their import source UUID; personal prompts are isolated per account.

| Request | Behavior |
| --- | --- |
| `GET /api/prompts/system?q=` | Searches title, category, tags, and full multilingual bodies. Results include only the first 160 characters for Chinese, 240 characters for other languages, and a 480px WebP cover (`null` if missing). |
| `GET /api/prompts/system/{source}` | Returns full `zh_text`, `en_text`, `translations`, `analysis`, and `media[]`. Use `preview` for display and `url` when the user explicitly opens the original file. |
| `POST /api/prompts` | Backward-compatible with legacy `content`. Creating multilingual prompts accepts `translations`, `title`, `category`, `tags[]`, `zh_text`, `en_text`, `asset_ids[]`, and `auto_complete`. `category` is required; at least one of the 7 languages must be provided (up to 20000 characters each). Up to 12 personal images or videos; the first serves as cover. |
| `GET /api/prompts?q=` | Personal library preserves multilingual bodies, category, media, analysis, and async status inside `details`. Billed models run only when `auto_complete` is explicitly enabled. Status is `pending`, `done`, or `incomplete`, preserving original input on failure. |

The system library is imported via `backend/cmd/promptseed` from stdin using the same JSON snapshot format after migrations complete. Imports upsert transactionally by source UUID without deleting personal records, writing back to upstream sources, or transmitting user data.

### Canvas Storage and Previews

Render images using thumbnail URLs with `width`. Private talent images must first obtain a valid signature. Legacy browser requests without `width` temporarily redirect to a 480px preview, while downloads and direct file opens serve original content. When saving a canvas, pass `canvas_id` and the `base_revision` returned on load. If an acknowledgment is lost, resending the identical snapshot preserves timestamps and returns the new revision before submitting further changes; true version conflicts still return 409.

### Canvas Wiring and Model Defaults

- Standard workflow `inputs[].arg` must name a declared node port. Image, video, and text inputs are type-checked, and cycles or type mismatches fail before quoting or charging. Allowed parameters are defined in `backend/internal/flowrun/ports.json`.
- BM's `GET /api/bm/models` adds a `defaults` array and supports the `audio` modality (speech synthesis, voice cloning, persona voice design, audio dubbing) plus standalone `lipsync` and `video_dubbing` capability categories under `video`, without polluting regular text or text/image-to-video pickers. The `models` map in personal (`PUT /api/me/creation-defaults`) and platform (`PUT /api/admin/creation-defaults`) settings adds 5 optional role keys: `speech`, `lipsync`, `voice_clone`, `voice_design`, and `dubbing`. Explicit app selections take precedence over personal and platform node or category defaults.

## Media Tools

- Authenticated users query `GET /api/media-tools` for operations, availability, default resolutions, and available tiers. `unit_prices` returns `credits` and `usd` (billing ceiling) per image or per minimum 3-second video keyed by `resolution` and `garments`.
- BM administrators call `GET /api/bm/media-tools?refresh=1` to inspect all 16 tool configs, recommendations, available models, and the currently quoted `selected` route. `limit=0` means no extra USD cap. Save individual tools via `PUT /api/bm/media-tools` with `id`, `enabled`, `primary`, `fallback`, `resolution`, `limit`, and `prompt`; names and operation types are server-defined.
- Execution uses `POST /api/flow-runs` with `app_id` set to `media:<action>`, node type `edit_image` or `generate_video`, `args.media_tool` set to the operation ID, and `args.output_aspect` defaulting to `original`. Images bill unit price × count; videos longer than 3 seconds auto-estimate via `dry_run`, passing the total quote as `max_cost_usd` on submission with the selection bound at submit time. Assets are passed exclusively through authorized `bindings`. See [Configuration and Verification](media-tools.md).

### BM Credit Pricing

BM only: call `GET /api/bm/pricing` to read the pricing revision, base exchange rate, model costs, and primary/fallback tool cost ceilings. Submit the full configuration via `PUT /api/bm/pricing`, e.g. `{"revision":1,"base":7,"fx":7,"overrides":{"type:image":8,"model:tool-cutout":9,"route:cutout":6}}`. Removing an override restores inheritance. Stale revisions return 409 and require fetching the latest config. Pricing updates and BM audit entries commit in a single transaction.

### Workspace Collaboration

- `GET /api/workspaces` returns owned and joined workspaces with `owner_id` and role (`owner`, `editor`, or `viewer`). Entries include enterprise ID and name, company-wide flag `common`, team workspace flag `group_space`, and member workspace flag `member_home`. `parent_space_id` is returned only when the primary group workspace is also visible in the same enterprise. Managers can manage shared, team, and subordinate workspaces within their enterprise, but cannot access other managers' personal workspaces. When `member_library` is true, the member or an enterprise manager can browse that member's resources. Managers appear with role `editor` in others' workspaces while the original owner remains unchanged.
- `collaboration` is true when collaboration is enabled on an enterprise workspace. Pre-upgrade legacy collaborative workspaces additionally require at least one joined non-owner member. Personal accounts lack team permissions and receive 403 on team management endpoints.
- Company-wide workspace membership and manager grants across workspaces are managed centrally by the enterprise. Membership records with `managed=true` cannot leave, be removed, change role, or alter reporting lines through standard team actions.
- `GET /api/team` returns `{members, owner, can_invite, inbox}`. Each member's `id` is the membership ID, `user_id` is the user ID, `invited_by` records the actual inviter, and `manager_id` is the nullable direct supervisor user ID. A row's `can_invite` is returned only to that user and the owner. Owners see all invitations; other members see only pending invitations they sent and joined members. Regular members cannot see other joined members' email addresses. Personal workspaces have no invite rights.
- `POST /api/team` accepts `action`. Only authorized members or the owner may `invite` (`email, role`) another account in the same enterprise; roles are `editor` or `viewer`, and viewers may only invite viewers. The owner or original inviter may `revoke` pending invitations. The owner may change `role` (`id, role`) or `remove` members. Invitees/members may `accept`, `decline`, or `leave`. All of these actions take the membership ID.
- Owners submit `{"action":"organization","id":"<membership_id>","manager_id":"<manager_user_id>","can_invite":true}` via `POST /api/team`. At least one of the last two fields is required; omitted fields keep their existing values, and `manager_id: ""` clears the supervisor. Only joined non-owner members may be updated. Self-references, cross-workspace references, cycles, pending invitees, and viewers as supervisors are rejected. Revoking invite permission, demoting to viewer, leaving, or removal revokes that member's pending invitations. Demotion or departure clears the direct supervisor of their subordinates. Invitation history and reporting lines do not imply each other.
- Joined members can list the workspace owner's non-trashed projects and folders and read project canvases (including in-canvas chats). Editors saving a canvas must pass `canvas_id` and `base_revision`; conflicts return 409. Regular membership does not expose project management, private asset libraries, or personal credit accounts. Managers can manage projects, folders, and trash in their enterprise workspaces. Removed members immediately lose access on subsequent requests.

### Team Work

[Operations & Rollout](team-work.md) · [Routes](../backend/internal/collab/service.go) · [Executable Request Examples](../scripts/test-team-work.mjs)

All paths below are prefixed with `/api`. Pass `Authorization: Bearer <JWT>` and `X-Workspace-ID: <workspace_public_id>`. Only joined, active accounts in a workspace with collaboration enabled may access these endpoints. Resource IDs are public strings and revisions are integers. Status codes: 403 insufficient permissions, 404 resource not visible, 409 concurrency conflict, 422 invalid parameters or disallowed work state. JSON request bodies are capped at 4 MiB. Pagination `limit` defaults to 40 (max 100) with `offset` starting at 0. `client_request_id` must be 8–80 characters of letters, digits, underscores, or hyphens; retries of the same operation reuse the same value.

| Method & Path | Request & Response |
|---|---|
| `GET /team/space-summary` | Other collaborative workspaces in the current enterprise accessible to the caller; returns `[{id,total,review}]` ordered by pending review count and most recent work update |
| `GET /team/work-links` | App instances linked to works; `kind=canvas` lists linked canvases. Supports `campaign,q,limit,offset`; returns `{items,total}` with `work_id` and instance metadata |
| `GET /team/library` | Returns `{items,total}` scoped to the current member workspace (accessible only to the member and enterprise managers). `kind` is `assets`, `talents`, `prompts`, or `canvas`. Supports `q,limit,offset`; assets filter by `source=upload` or `source=ai_generated`. Returns only authorized resources and canvas history; real talents omit original photos and consent files |
| `GET /team/history` | Returns `{items,total}` within the current workspace. Filters: `user,campaign,work,app,q,state,limit,offset`. `state` supports `active`, `done`, `attention`, `unlinked`, and `changes` (images still awaiting revisions). `images=1` attaches openable thumbnails `images[{key,url,state?}]` per run. Shared works return only signed delivery copies. Standalone runs are visible only to the operator or enterprise managers matching the workspace canvas, enterprise records and member workspace, or explicitly granted history scope; they may include `preview,result_count` while counting multiple outputs as a single run |
| `GET /team/history/{id}` | Returns `status,title,user_id,outputs`. Images carry stable `image_key`; only the creator and enterprise managers authorized on that run can read `feedback,image_state`. `can_review_images` indicates the manager can comment on and review others' images. Linked runs include `work_id,version_id`, returning only that delivery's outputs and supporting versioned output comments. Standalone runs include `can_import` and omit raw inputs, credentials, and billing details |
| `POST /team/history/{id}/feedback` | Accepts `{image_key,action,body,point?,after_id?,client_request_id}`. Managers may send `comment`, `approved`, or `changes`; creators may `reply` to existing feedback. Only `approved` may omit text (body max 2000 characters). Coordinates `{x,y}` are 0–1 ratios relative to the image's top-left corner. `after_id` is the ID of the last feedback entry on that image (omit for the first). Returns 409 if history changed; retrying the same request does not duplicate notifications. Does not create a work, alter formal acceptance, or trigger generation |
| `POST /team/history/{id}/work` | Optional `{campaign_id}`. After confirmation by the creator (with create permission) or an enterprise manager, saves a standalone run's deliverables into the current workspace. Locks and deduplicates by run, returns the work ID, and preserves the original run and billing records |
| `GET /team/groups` | Returns `{members, groups, links, owner_id, role}`. Members express reporting lines via `user_id` and `manager_id`, distinct from `/team` membership IDs |
| `POST /team/groups`, `PUT /team/groups/{id}/members` | Owner only. `{name, members:[{user_id, lead, primary}]}`; `PUT` replaces all memberships. A user may belong to multiple groups with at most one primary group |
| `DELETE /team/groups/{id}` | Owner only. Rejected if works remain assigned to the group |
| `GET /campaigns`, `POST /campaigns` | Lists campaigns in the current workspace plus visible parent team campaigns. `total,completed,tasks` count only works, completed works, and tasks in the current workspace; `is_default` marks the team's default campaign. Users with edit permission create via `{name,parent_id?}`; specifying a parent saves the name as `"Parent / Child"` without rolling up counts |
| `GET /team/dashboard`, `GET /team/activity` | Summary metrics and member overview. Activity includes `sessions`, `members`, `active_runs`, and `subjects` associated with current sessions |
| `GET /works` | `{items, total}`. Shares filters `group_id, assignee_id, campaign_id, reviewer_id, status, app_id, project_id, q` and boolean-1 flags `managed, mine, editable, due, completed_today, attention` with dashboard and activity. `reports=direct` or `reports=all` filters to direct or all subordinates and composes with groups; defaults to the caller as manager, or pass `manager_id` to inspect another supervisor's subordinates in the same workspace. Does not alter permissions |
| `POST /works` | Requires `{title, client_request_id}`; optional `brief, priority, due_at, group_id, campaign_id, assignee_id, collaborators[], requires_review, reviewer_id, assignment, instance`. Returns `{id, revision, instance_id}` |
| `GET /works/{id}` | Returns work details, `permissions`, `instances`, `participants`, current `outputs`, and recent `runs` |
| `PATCH /works/{id}` | Requires `revision`. Updates fields or `status`. `blocked` requires `blocker`; `active` starts, unblocks, withdraws review, or reopens |
| `POST /works/{id}/instances` | `{app_id, app_path, label, project_id?, template_version?}`, returning `{id}`. Route must match the app. Canvas instances must link to a valid project in the team |
| `GET /team/templates`, `GET /works/{id}/instances/{instance}/template` | First lists published apps the current author can share; second reads the work's pinned `{recipe, version, app_id}` |
| `GET /team/assets`, `POST /team/assets` | Query accepts optional `work_id` (defaults to shared team assets). `q` performs substring matching on label or category within scope, supporting `limit` and `offset`. Submit `{work_id?, url, label?, category?}` to register an asset; re-fetch when temporary links expire |

`priority` takes `low / normal / urgent`. `due_at` uses UTC+8 timestamps `YYYY-MM-DD HH:mm:ss` as displayed in the team UI. Pass an empty string to clear nullable reference IDs or due dates. Assigning work to another user enables review by default; pass `requires_review: false` explicitly to disable it. To copy personal results into a work, pass `import_run_id`, `import_draft`, and a matching `instance` to `POST /works` (only completed standalone app runs from the caller's own personal workspace are accepted).

Assigning and editing works supports multi-level subordinates. `editable=1` filters by the caller's effective edit permissions. `reports` filters metrics and work lists by assignee, and filters active editing or generation activity by actual operator. `managed=1` continues to target managed groups. When review is required, omitting or clearing `reviewer_id` defaults to the direct supervisor, or the assigner if none exists. `reviewer_auto=1` indicates automatic selection: when reporting lines change, in-progress works update automatically and pending review rounds are withdrawn while preserving historical decisions and manually assigned reviewers. Reassigning a work re-resolves the default supervisor. Review permission belongs to the designated reviewer, original group lead, and workspace owner; submitters cannot review their own submissions. When submitting for review with no explicit reviewer and the default reviewer is the submitter, the server attempts to route to the owner; if the submitter is the owner, another valid reviewer must be chosen.

All paths in the table below are prefixed with `/api/works/{id}`.

| Method & Relative Path | Request & Response |
|---|---|
| `GET /draft?instance=…&app_id=…` | Returns `{revision, base_head, draft, author_id, updated_at}`. Pass `proposal=1` for the caller's proposal or `target_version=<output_version_id>` for a per-item draft |
| `PUT /draft` | Reuses GET query parameters; submits `{base_revision, draft, preserve_previous?}` (`0` on first write). Returns 409 with the latest draft for merging |
| `GET /versions`, `GET /versions/{version}` | Paginated version history and a specific version's form and output snapshots. Work version IDs are distinct from output version IDs |
| `POST /versions` | `{instance_id, revision, draft_revision, proposal?, note?, target_version_id?}`. May include `outputs:[{kind,label,text?,url?,target_output_id?}]` or remove outputs via `remove_output_version_ids` |
| `POST /versions/{version}/adopt` | `{revision, draft_revision, include_draft?, all?, output_ids?}`. Adopts outputs by logical output ID; `all` adopts the full output list and `include_draft` controls parameter adoption |
| `POST /canvas-snapshots`, `GET /versions/{version}/canvas` | Records a saved [canvas revision](canvas-schema.md#team-work-snapshots) with `{instance_id, canvas_id, revision, base_revision}`; GET returns `{canvas_json}` |
| `GET /comments`, `POST /comments` | Paginated by root comment; filters `output=<output_version_id>` and `open=1`. Submit `{body, anchor, version_id?, output_version_id?, parent_id?, mentions?, assignee_id?, required?}` |
| `PATCH /comments/{comment}` | `{status?, assignee_id?, required?}` where `status` is `open / working / resolved` |
| `GET /reviews`, `POST /reviews` | Paginated review rounds and items. `{revision, reviewer_id?, note?}` submits currently unapproved outputs for review |
| `POST /reviews/{review}/decisions` | `{items:[{output_version_id, decision, reason?}]}`. Accepts only pending output versions in that round. `approved` accepts; `rejected` returns with a mandatory reason. Submitters cannot review their own submissions |
| `GET /delivery`, `GET /delivery/download` | Version and output manifest pinned at the most recent completion; `/download` returns a ZIP containing `manifest.json` |
| `GET /events`, `GET /presence`, `POST /presence` | Paginated work timeline, online sessions, and caller presence heartbeat. See [real-time protocol](collab-protocol.md#team-work-events) |

- `anchor.kind` may be `work / output / field / node / row / point / rect / stroke / time / quote`. Fields, rows, and nodes carry `instance_id, key`; images use normalized 0–1 `points:[{x,y}]`; time ranges use seconds `start, end`; text excerpts use `quote`. To comment on multiple outputs at once, pass `version_id`, `output_version_ids` (up to 500 items), and `{kind:"output"}`—all items are validated together before writing.
- `GET /api/notifications?unread=1` returns `{unread,items}`, and `PATCH /api/notifications/read` accepts `{id}` or `{all:true}`. Both accept `images=all` to merge image notifications across other still-accessible workspaces when full collaboration is enabled. Image notifications carry `team_id,run_id,image_key,image_number`, where the first three locate the target and the number is for display only. `GET /api/team/events?after=…` streams SSE events.
- `POST /api/flow-runs` shares `work_id, instance_id, draft_revision, proposal` between estimation and submission; actual submissions require `client_request_id`. Redoing one item adds `parent_run_id, target_output_id, target_version_id` identifying the source run, logical output, and current output version. Copy confirmation continues to use `meta.confirmedFrom`. Team runs preserve history via new submissions, and [execution and billing rules](async-worker.md#team-app-jobs) apply to each generation.

### Model Catalog

`GET /api/engine/models` returns engine role defaults under `defaults`, with automatic aliases resolving via each modality's `is_default`. Personal and platform overrides take precedence. Default image generation and editing use GPT Image 2.6 Sunburst; when the primary route is unavailable under the platform key's catalog, quotes fall back to an available Nano Banana 3 route. Runtime [automatic image fallback](async-worker.md#automatic-image-fallback) evaluates per image independently. Catalog prices already include platform multipliers, and the frontend converts them to estimated credits using the account's `credits_per_usd`.

In the model catalog, `id` identifies the model name while `code` pins the actual route. Models sharing a name across text, vision, or channels retain distinct `code` values; pickers submit `code`, so changing prices or sort order never switches the selected route. The optional `channel` field comes from the SuanXi catalog, where `official` marks verified first-party direct routes. `vendor` is strictly for brand grouping. Entries without a dedicated route code auto-route by model ID and are not marked official. Nodes display only options matching their capability, account entitlements, and platform enablement.

### Account Email

- `GET /api/auth/config` returns `account_mail`, `invite_required`, and `signup_credits`. Public registration is disabled when the mail service or Redis is unavailable, while existing accounts can still sign in.
- `POST /api/auth/register` requires `email`, `password` (at least 8 characters, at most 72 bytes), 6-digit string `code`, and `account_type` (`personal` or `enterprise`), plus optional `name` and platform `invite_code`. Enterprise signups require a unique `enterprise_name` (1–80 characters), creating a new enterprise with the registrant as first manager. Client-supplied roles and enterprise IDs are ignored for authorization. Returns 201 with `token` and `user`.
- Registering via a supervisor invitation link uses `personal` and passes the raw `employee_invite` token. After validating the invited email and expiry, a zero-credit account is created and must still explicitly confirm joining at `/join`. Existing accounts simply sign in and confirm.
- Migration 000060 records hashes of existing emails as legacy accounts without altering users or balances. First-time self-registration creates the account, initializes an optional enterprise, and grants 20 signup credits (`grant` ledger entry) in a single transaction. Claim tracking normalizes lowercase emails by stripping `+` suffixes and additionally strips dots and normalizes `googlemail.com` for Gmail. This normalization applies only to rate-limiting and deduplication; delivery and login use the original email. Changing email, deleting accounts, or switching editions does not reset signup-credit eligibility.
- `POST /api/auth/mail-code` submits `email` and `purpose` (`register`, `reset`, or `change`). When registration invite codes are enabled, both sending registration codes and registering require `invite_code`. Email changes also require authentication and the current `password`. To prevent enumeration, existing emails on `register` and unregistered emails on `reset` still return `accepted` without sending mail.
- `POST /api/auth/reset-password` submits `purpose=reset`, `email`, `code`, and `password` (8–72 bytes). `POST /api/auth/change-email` requires authentication and submits `purpose=change`, new `email`, `code`, and current `password`.
- Registration rate limits per source IP: 8 code requests per 10 minutes, 30 per 24 hours, 40 verification attempts per 10 minutes, and at most 5 verified self-registrations per 24 hours (valid employee invitations do not count toward the self-registration cap). Site-wide registration email cap: 300 requests per hour. Only `X-Real-IP` from a local proxy is honored, with IPv6 counted per `/64`. Managers can create at most 60 subordinate accounts per hour. Reverse proxies must accept real-IP headers only from trusted sources such as upstream CDN IP ranges (see [Cloudflare documentation](https://developers.cloudflare.com/support/troubleshooting/restoring-visitor-ips/restoring-original-visitor-ips/)).
- Verification codes are scoped by account, purpose, email, and session version, valid for 10 minutes, resendable after 60 seconds, up to 6 per hour. Codes are consumed on success and invalidated after 5 consecutive failures. Changing password or email invalidates existing JWTs and requires signing in again.

## E-Commerce Series and Asset Tags

Image series reuse `POST /api/flow-runs` and its `dry_run` estimation. Garment visual, garment detail, product main image, product detail, and ultimate detail support `meta.stage=review` to generate a plan first. After confirmation, you may submit the entire set at once or use `meta.stage=image` with the optional phases below:

- `meta.phase=first` retains the full `imageCount` and `confirmed` draft, submitting only `screen1` without stitching and without closing the original plan. `meta.reviewId` links the original plan run and `meta.stitchAfterProof` records whether to stitch afterward.
- `meta.phase=rest` passes the chosen first image as `anchor_1`, starting from `screen2` with the last image input wired to that slot. Original talent, product, and other slots must still be supplied. The first image and remaining screens can be stitched in order. Final outputs list only the current run's results; full-set displays can prepend the first image from `inputs.anchor_1`.
- Both phases are estimated, confirmed, and settled independently. Optional visual-text checks and asset tagging run as separate `analyze_image` tasks requiring user cost confirmation.
- `/apps/t/{workflow}?proof={id}` restores from the user's completed first-image run of the same app. `confirmedFrom` is submitted only when confirming the follow-up generation, preserving the server's single-confirmation check on the original plan. Regular `?reuse=` does not inherit confirmation state.

After running migration 000046, asset endpoints return a `tags` string. `PUT /api/assets/{id}` writes `tags`, split on whitespace and Chinese/English commas and normalized to at most 512 characters. `GET /api/assets` accepts up to ten whitespace-separated keywords in `q`; every keyword must match the filename, group name, or tags, with bilingual aliases supported for common Chinese and English terms.

### UGC Video

The UGC workbench reuses canvas node background jobs. Optional `generate_text` uses `style=ugc` with an `instruction` describing target language, product features, demonstration actions, and scene. The returned `text` provides non-empty spoken lines per shot matching the requested segment count (2–12 segments, default 3). Existing copy is replaced only after the user adopts the result.

`generate_image` receives `reference_images` in edge order with the product fixed first. Each `generate_video` segment takes its own `first_frame`, `aspect_ratio` (default `9:16`), `duration` (default 8 seconds), `resolution`, `model`, and `generate_audio`. First-frame confirmation is managed by the canvas client. Close-up shots do not request audio. Assembly reuses browser-local `concat_video` and uploads only the final video; see [wiring contract](canvas-schema.md#ugc-product-videos).

### Canvas Node Background Jobs

The canvas persists the node job ID before submitting to `/api/projects/{projectId}/node-jobs/{job}`. Restricted to project owners and editors, and isolated by initiating account and project.

- `POST` submits `{"calls":[…]}` containing 1 to 100 direct calls to the same tool, each with a unique `tool_call_id`. After receiving 202, the page can safely be closed. A given job ID executes at most once within its retention window.
- `GET` with `?after=0` retrieves up to 100 AG-UI JSON strings beyond the number of events already read, returning `{"events":[…]}` until `RUN_FINISHED`. Missing records return `{"missing":true}`; reconnecting only reads and never auto-resubmits.
- `DELETE` records a stop intent and skips calls not yet submitted. Once a SuanXi task ID has been issued, only queued tasks that have not started executing can be withdrawn; tasks already generating continue polling and settle according to their final outcome. Closing the page merely stops browser polling.
- New jobs persist the job ID, call IDs, SuanXi task IDs, and events in MySQL. Terminal events are retained for roughly 7 days and purged in per-minute batches. Legacy Redis records remain readable until natural expiration. Disconnecting before full authentication and validation may leave the job unaccepted.
- Node execution is capped at 2 hours. After a service interruption, jobs whose heartbeat has been silent for over 5 minutes are closed out during the next cleanup pass with completion and termination events for unfinished calls. Saved events remain readable, and unfinished paid operations are never auto-resubmitted; check the asset library and run history first.

### Design Assistant Step-by-Step Confirmation

In `control_mode=confirm`, the canvas agent may include a one-time `continuation` token in `CONFIRMATION_REQUIRED` events. On confirmation, the client sends it together with the project ID, original tool name, and edited arguments to `POST /api/agent/tool/execute`. The backend executes the confirmed tool and continues planning using native `tool_calls`, tool results, and reference tags. Every subsequent action requests confirmation individually; rejecting stops further calls.

Each turn allows at most 8 planning steps. Confirmation tokens are bound to the initiating user, project, and tool, remain valid once for 15 minutes, and live in the current backend process; restarting or switching server instances invalidates them. Plain tool executions without a continuation token keep existing behavior. For local agent integration with the canvas, see the [MCP Guide](../mcp/README.md).

### TikTok E-Commerce Viral Video Remake (C4.4)

#### Personal AI Auto-Director

- `POST /api/flow-runs` continues to use `app_id=viral-video`. Single-item runs point `graph.outputs.final` at `concat_video` with `args.viral_director=true`, `viral_durations`, `fps`, and `viral_continuous_at`. `viral_continuous_at` strictly increases in absolute source-video seconds and must match exact segment boundaries (empty array allowed). Auto-director mode cannot be combined with first-segment pause, manual continuations, or node-level retries.
- When a presenter is specified and reference slots allow, the client extracts one opening frame from the first shot via `POST /api/video/shot-frames` before quoting. That image binds to `director_frame` solely to generate a shared 2K styling reference image, and both quote and confirmation use the exact same frame. Single-segment runs may also include the styling reference image with its cost shown in the quote. Manual model selection preserves automatic segmentation and continuations, listing only same-tier models that fit all required assets.
- Auto-director generation steps may return `result.director_references`, where `images`, `videos`, and `roles` reflect the expanded reference counts and image roles dispatched, `full_color` indicates video reference color preservation, and `face_softened` indicates whether the video face-softening mask was applied. These fields do not guarantee that the upstream provider honored every reference or that subject/product QA passed.
- Multi-segment auto-director derives each segment's index and full-video window from the final concatenation edges. Adjacent segments planned as continuous are analyzed sequentially so the later segment receives the earlier segment's planned spoken lines as a deduplication reference; non-continuous scenes still run in parallel. That reference is neither written into generation step arguments nor billed as an extra analysis call, and does not guarantee the model will avoid repetition when rendering audio.
- Each quote generates a fresh UUID v4 `client_request_id`. Send `dry_run=true` first and verify `estimate.viral_director=true` (plus `estimate.viral_retake_once=true` if `viral_retake_once=true` was requested). After user confirmation, submit the identical parameters, `client_request_id`, and `max_credits`. Duplicate personal auto-director submissions reuse the existing run for the same account and project without double-reserving. Team work runs retain standard authorization and deduplication rules.
- Retake authorization is off by default. Enabling it reserves up to one extra generation of the most expensive segment and allows at most one automatic retake on the initial run based on QA results. Segments that would require re-rendering downstream continuous segments are never auto-retaken. Actual retakes settle per call (rejected takes still incur charges), and unused reserves are released. Manual reruns use `rerun-estimate` to include all planned continuous downstream segments and execute only after confirming `max_credits`. Historical runs and reruns do not inherit retake authorization.
- When a personal final video has planned continuous adjacent segments, the workbench compares auto-generated `script` drafts. Native spoken audio keeps repeated passages; when multiple consecutive phrase overlaps occur, the UI offers a re-planning quote. Shown only for the owner's completed single-item runs (excluding verbatim user-supplied scripts). Opening the confirmation modal calls `rerun-estimate` starting from the later segment's analysis node `from=analyzeN` using the original model and references; confirming submits `rerun` with the same arguments and `max_credits`. Quotes cover affected downstream continuous segments and never auto-charge. Matching inspects script drafts; actual audio tracks require separate verification.
- Successful generation steps may return `result.continuation.{from,at}` (frame timestamp in seconds relative to the previous segment) or `continuation_skipped`. The final concatenation step returns `result.viral_director` containing `selected`, `candidates[]`, optional `incomplete`, `retake` (`selected`, `kept`, `failed`), and 1-based `take`. `selected` takes `original`, `cuts`, `motion`, `gesture`, `reframe`, or `hybrid`. Each evaluated candidate includes `metrics` and `issues`, and may include `subject_timing`, `speech`, `drifts`, `losses`, and `jumps`. `subject_timing` measures low-resolution luma change timing and cannot judge action semantics; `speech=disabled` indicates local transcription is turned off.
- Concatenation results may include `viral_director.auto_edit`, where `duration` uses the cumulative frame clock, `reused` counts segments keeping native audio, current `selected` is `source_takes`, and `visual_repaired` indicates whether cross-take visual splicing was adopted. Existing take URLs are read server-side from the authorized run item; the frontend cannot submit candidate paths.
- MiniMax auto-director only evaluates native audio-visual outputs assembled to target duration. No model redraws lip motion or splices replacement speech. Two-person actions may report `turn_back_left_lane` and `turn_back_right_lane` measuring shoulder/hip orientation independently on the left and right halves of the frame, marking unverified tracks with `pose_left_lane` and `pose_right_lane` when full trajectories are unavailable.
- The following fields remain for backward compatibility with historical mixed-audio runs; new runs do not emit `speech_mix`, `repaired=true`, `audio[]`, or `lip_sync`. `speech` distinguishes `none`, `unavailable`, `attention`, `verified`, and `repaired`. Optional 1-based `fault_take` records the original failing take after repair. Only when `repaired=true` and mixed audio is selected may the UI mark speech as repaired. `audio[]` records `take`, whether `backup` was used, source `in/out`, and delivery clock `at/until` in seconds without returning transcript text. In mixed runs, `lip_sync=voiceover` indicates automatic voiceover and `aligned` indicates the local lip-sync candidate passed motion and frame checks (not a phoneme-level guarantee).
- Optional `actions[]` entries record `action`, `start`, `end`, optional `observed` start time, `evidence`, and `status` (`match`, `drift`, `missing`, `different`, or `unclear`), with left/right relative to screen coordinates. Missing evidence never counts as passing. Measured deviations are written to `viral_review.issues` while keeping the final video downloadable. Only empirically verified defects may trigger one paid fix when retake authorization was granted on the initial quote; insufficient evidence or repeated copy alone never triggers a retake.
- Before resuming, continuing, or rerunning a director run, if an interrupted async model request still has an unmatched receipt or a settled upstream cost higher than locally recorded, the server refuses to submit another generation. Checks run per reservation without affecting re-concatenation-only reruns and never alter historical ledger entries. If a personal single-item rerun is interrupted while the queued item still holds the previous `final` video, the workbench offers a separate "Download previous MP4" button that is not treated as the current rerun's QA result.
- When local transcription is enabled on generated audio and planned scripts exist for every segment, `viral_review.issues` and candidate `issues` may emit `speech_extra` if at least 80% of planned words match while at least 9 extra words amounting to at least one-third of planned length appear (minimum 5 total planned words; CJK characters count individually). Emits only a signal without storing transcripts or triggering paid actions.
- When automatic retiming applies, `result.take_timing[]` may include `fps` and `segments[]`, recording each segment's `source_in`, `source_out`, and average `rate`. Sub-intervals specify half-open output frame ranges `[from_frame, to_frame)` whose source timestamps are measured from the start of the corresponding generated clip, applying identical speed scaling to audio and video.
- `result.viral_review` describes the selected deliverable. `blank_frames` and `shots[].blank_at_sec` point to sustained black/white frames absent from the source video and may coexist with `seam_jump`, `motion_loss`, etc. Items in `needs_review` remain downloadable, surfacing residual risks without triggering paid verification. Callers reading results must verify that the final step URL matches the run's output URL. Separate per-action paid verification in Pro mode uses the endpoint below.

- `POST /api/video/breakdown` supports on-demand action verification: `video_url` points to the final video, `shots` provides 1–24 contiguous full-video windows starting at zero, and `action_review.source_url` points to the source video. `action_review.targets` contains 1–64 `{shot, at, note, untimed?}` items sorted in increasing absolute seconds (1-based `shot`, `note` up to 160 characters). Shots without a specific action timestamp use their midpoint with `untimed=true` to compare only the action. Both videos must match the end of `shots` within 0.05 seconds (max 120 seconds) and reside in the caller's assets or an accessible project.
- Send `dry_run=true` first and confirm `action_review=true`, `model`, and `credits` in the response. After confirmation, send `dry_run=false` with the same `model` and `max_credits`. Only a muted 8 fps side-by-side split screen (source left, result right) and action targets are sent upstream. Response `checks[]` matches targets by `index` with a concise `evidence` string. Matching actions return `observed_sec` in absolute output seconds; explicit targets deviating by more than 0.30 seconds get status `drift`, else `match`. Distinct, missing, or unverified actions get `different`, `missing`, or `unclear` with null time. Mismatched count, order, status, or out-of-range timestamps reject the response and release the reservation. Results neither alter manual review nor trigger reruns.
- `concat_video` outputs may include `take_timing[]` with 1-based `take`, source clip seconds `source_in` and `source_out`, audio-adaptation speed `rate`, and `check_tail` flagging tail audio for inspection. Automatic visual alignment may further adjust internal pacing; untouched segments are typically omitted. `viral_shot_durations` attempts tail-audio protection only when `audio_mode=generated` is explicitly chosen; manual omissions, source-audio retention, muted runs, and legacy shot-by-shot runs disable it.
- Each shot returned by `POST /api/video/breakdown` may include `events: [{at, note}]` with timestamps relative to shot start (strictly increasing in seconds, excluding shot end). The server keeps up to 5 valid annotations; manual editing allows up to 8 per shot (max 120 characters each). Runs persist optional event arrays in `meta.viral_video.controls.shots` or `meta.viral_shot_remake.shots`; legacy runs without events still restore cleanly.
- Manual review choices are saved only in the current browser. Rerun quotes use `POST /api/flow-runs/{id}/items/{index}/rerun-estimate`: keeping the same model starts at the video node, while switching models starts at that segment's analysis node. Only after confirmation are the identical branch parameters and `max_credits` sent to `rerun`. Rerun scope is calculated per billed segment, which may cover multiple short shots.

- Standalone, single-item, multi-segment garment try-on or unified-reference direct-render runs may set `viral_preview_first=true` on the final concatenation node. Submit this mode only when `dry_run` echoes `estimate.viral_preview_first=true`. The initial reservation covers the full video, settles actual calls after completing shared images, per-segment analyses, and the first segment, and releases the remainder. The first take stays on its `generate_video` step while `final` remains empty, the run status is `done`, and the item status is `needs_review`. Lists and details distinguish `first_take` (first segment awaiting approval) and `attention` (final video needs review) via `viral_review_state`.
- The run owner reads `ref`, `join`, and the one-time `token` from `items[0].qa.viral_preview`, then calls `POST /api/flow-runs/{id}/items/0/rerun-estimate` with `from=join` and `overrides` containing only `viral_approve_first=token` on that join node. After confirming the remaining quote, submit the same body plus `max_credits` to `/rerun` to execute only the remaining segments and concatenation. Approval and the new reservation commit in one transaction. Standard recovery, duplicate submissions, replacing the first segment, or missing upstream steps cannot bypass approval.
- The first-take approval overrides on the join node may also specify `viral_continuations`, e.g. `{"from":"join","overrides":{"join":{"viral_approve_first":"<token>","viral_continuations":{"video2":2.5,"video4":"tail"}}}}`. Keys name target generation nodes whose predecessor is inferred from `clips` order. `"tail"` uses the previous segment's kept tail calculated from spoken lines and frame rate; only segment 2 may specify an explicit raw timestamp (including `0`) from the previewed first take. The server verifies the prior token, project, user, model reference capacity, and actual video. Injecting or altering continuations on initial creation or regular retries is forbidden. Unselected segments run in parallel; selected segments wait for their predecessor, adding the extra reference image only at generation time while preserving the source motion video. The generation step's `result.continuation` returns `from` and requested frame timestamp `at` (seconds). Reference frames do not guarantee pixel-level first-frame locking.
- When the product's primary color shifts sharply and persistently, `viral_review.issues` may also emit `product_color_change` with adjacent output sample timestamps `color_change.before_sec` and `color_change.after_sec` (downsampled for long videos). This serves strictly for locating anomalies and cannot determine garment accuracy on its own.
- For direct video-reference, follow-source runs with a person on screen, `meta.viral_video.controls.garmentLook=true` (off by default) may be set. The app quotes via `dry_run=true` and confirms with `max_credits`, billing one 2K try-on styling reference image shared across all segment breakdowns and generations. If garment consistency cannot be verified for any segment, video submission halts while completed image generation and analyses still settle normally. See [reference image order and verification rules](canvas-schema.md#e-commerce-video-reference-sources-c44).
- Eligible source-speed direct-reference deliverables return `viral_review` with `status` (`attention` or `unverified`) and `issues` among `cut_count`, `cut_drift`, `product_color_missing`, `product_color_partial`, and `insufficient_evidence`. Each `shots[]` entry includes source `start_sec`, `end_sec`, and `sample_sec`, plus optional `nearest_cut_sec`, `ordered_cut_sec`, `cut_drift`, and `color` (`weak`, `visible`, or `unknown`). Clear anomalies move the item to `needs_review` while keeping the deliverable and leaving the run and generation steps `done`. Checks never overwrite manual `review_status`, trigger auto-reruns, or certify passing QA.
- When a comparable source video exists, `viral_review.metrics` returns evidence-backed 0–100 scores for `structure/transition/camera/motion/rhythm/color/composition` (unmeasured dimensions omitted). `worst_shot` is the 1-based source shot index with the largest motion/rhythm deviation. `shots[]` may add `motion_source/motion_output` (mean luma change percentage over identical sampling intervals), `motion_loss`, `motion_at_sec`, and `score`. `seams[]` reports output-time `at_sec`, luma delta percentages `source_delta/output_delta` across seams, and `jump` for extra discontinuities, adding issue codes `motion_loss` and `seam_jump`. Post-first-frame `shot_render` runs add these measurements only when R2V intervals share the same source video and edit clock, without auto-recutting.
- `POST /api/video/speech-check` processes accessible deliverables up to 120 seconds. Supply spoken lines in `lines`, or set `lines: []` with `transcript_only: true` when no script exists. Quote first with `video_url` and `dry_run: true`, then confirm with the same parameters plus `dry_run: false`, `model`, and `max_credits` (and `project_id` inside a project). Invalid word timestamps are not settled as valid transcriptions. Scriptless results display captions only without script-hit markers. Importing existing word-level files runs locally in the browser without calling this endpoint.
- `POST /api/flow-runs/{id}/viral-review` re-checks the caller's completed, non-collaborative, single-item source-speed direct-reference run on demand. For custom shot plans, read-only inspection is allowed only when per-shot durations sum within 0.05 seconds of total generated segment duration with no omitted segments, and auto-recutting remains disabled. Rate-limited to 6 requests per user per minute. Takes no request body, reads the source video, product, and exact deliverable strictly from the stored run (no external URLs), and returns `{url, viral_review}` without mutating the run or charging credits.

- For apparel products, the app reuses the `product` slot so users need not re-upload the same garment in `outfit`. `analyze_video` results may return `product_garment` and `garment_details`. Analysis extracts garment attributes from product photos and writes them into first-frame and video instructions per on-screen settings, using the source video purely as motion reference for changed clothing regions. See [garment products and motion reference](canvas-schema.md#e-commerce-video-reference-sources-c44).
- `POST /api/import/video-link` and `POST /api/video/analyze` return a single JSON response by default, or stream NDJSON progress events when the caller sends `Accept: application/x-ndjson`. Read UTF-8 lines sequentially and treat the final `{code,message,data}` line as authoritative; once streaming starts, HTTP 200 merely indicates connection establishment, and a missing final line or non-zero `code` indicates failure. Legacy single-JSON responses remain readable directly; never resubmit paid analyses just to negotiate progress streaming.
- Import progress `stage` progresses through `parse / lookup / resolve / download / probe / store / poster / captions / register` (cache hits follow `lookup → cached`; direct links and captionless sources skip inapplicable stages). Download events look like `{"stage":"download","attempt":1,"bytes":1048576,"total":10485760}`—showing only written bytes when total size is unknown and resetting counters on a new `attempt` when switching mirrors. Reaching 100% download does not mean persistence is complete. Analysis events report `source / probe / decode / detect / motion / performance`, with `completed / total` tracking sampled decode frames or shots inside the motion analysis window. Streams never expose signed upstream URLs or secrets.
- After uploading, importing, trimming, or reusing a reference video, the workbench automatically calls `POST /api/video/analyze` once with the clip's `asset_id` or `video_url`, `include_motion=true`, `include_performance=true`, `max_motion_shots=10`, and `include_palette=false`. Local measurement creates no paid job; changing videos aborts prior requests. On failure, empty output, or partial-head analysis, users can retry or add shots manually. Successful reports are cached in page memory per account, workspace, asset, and options (up to 12 entries, 10-minute TTL); failed or incomplete reports are not cached.
- "Follow source" preserves millisecond cut points by default for direct video-reference runs. Automatic analysis measures only cuts, motion, and audio signals; accents and action descriptions require separate audio/performance confirmation. Source videos span 2 to 120 seconds subject to model duration limits and a maximum of 8 generation calls. [Source-speed segmentation](../frontend/src/lib/viralTiming.ts) picks balanced natural cuts, splitting overly long single shots when needed. Each segment picks the smallest sufficient model duration, estimates by actual duration tier and billed reference seconds, and assembles to exact source length. Talent views are extracted only once. Segment count may differ from shot count. Multi-segment runs quote via `dry_run:true` and submit with `max_credits`; the server rejects creation if reserved credits exceed `max_credits`. Source videos over 120 seconds or dialogue-mode generations use specified duration.
- With `include_performance=true`, `shots[].performance` returns absolute source-video timestamps for `motion_peaks`, `energy_peaks`, and `quiet` intervals. Audio status `audio` is `mixed`, `none`, `silent`, or `unavailable`, adding low/high/median `pitch_hz` and a three-part contour when reliably detected. Quiet intervals use 20 ms windows per shot marked when energy drops 20 dB below that shot's 90th percentile for at least 120 ms. Background music affects energy measurements, pitch is never used to guess accents, and visual motion includes camera movement.
- Optional `POST /api/video/performance` accepts `video_url`, optional `project_id`, `shots: [{start,end}]` (source seconds), and `language` (description language). Quote via `dry_run:true` for `credits` and `model`, then confirm with `dry_run:false`, the same `model`, and `max_credits` (returns 409 if price increased or route changed). Full upstream payload (downscaled audio MP4, shot contact sheet, and prompt) is capped at 4,000,000 bytes. Execution validates asset permissions and a contiguous 0-to-end timeline of up to 120 seconds and 24 shots, attaching mid-frames for shots shorter than 2 seconds. Returns settled `credits` and ordered `shots` with 1-based `index`, `start`, `end`, `language` (spoken language or `und`), `accent`, `tone`, and `action`. Missing or out-of-order shots release the reservation. The frontend fills only blank fields, applies accents only to matching languages, and discards stale results when cut points change.
- Timestamps in [performance analysis and manual cues](../frontend/src/lib/viralPerformance.ts) are relative to shot start and translated to render-segment time during compilation. Explicit pauses and action beats take precedence; blank fields consult measured values per selected style. Entering line breaks at pauses in the script box attaches per-line time windows to generation instructions when non-empty lines match manually separated speaking intervals; mismatched counts or split long shots pass raw lines and beats instead. Multi-sentence long shots generate independently when duration tiers and segment caps permit, while short Q&A stays together where possible. Audio-bearing references preserve their tracks while outputs use model-generated audio. When assembly detects spoken tail audio past the out-point, audio and video speed-scale together while preserving pitch (normally capped at 1.12x; up to 1.20x using leading silence only when short clips have continuous trailing speech near the end and observable silence). Excess audio may still be trimmed, while trailing silence is trimmed directly. Assembled videos may return `poster_url`.
- Under "Specified duration", [per-shot direction](../frontend/src/lib/viralDirection.ts) maps target cuts from each `shots[].start` relative position inside the reference span. Direct video reference takes the shortest of source duration, target duration, model reference cap, and 15 seconds at native speed from the start, retaining usable audio. Generation nodes store `reference_source_seconds` so reference costs recalculate if duration or model changes (legacy runs lacking source duration estimate from recorded reference seconds). Style-only extraction still analyzes the full video. Obvious cuts and transitions are prioritized while overly close or same-second cuts merge; every shot is at least 1 second and sums to target duration (single-shot sources may remain one shot). Changing target duration recomputes from original timings without re-analyzing the video. Manually edited timelines scale proportionally; if shot count exceeds available seconds, content is preserved and the user is prompted to adjust. Blank actions and spoken lines are planned during generation.
- `POST /api/flow-runs` keeps `app_id=viral-video` with required slots `ref_video` and `product`, plus optional `productDetail`, `scene`, `outfit`, `presenter`, and `transcript`. Multi-segment runs assign each subtitle cue to the segment with longest temporal overlap and wire `transcript1`, etc. Talent library and uploaded portraits are mutually exclusive. In direct video reference on models supporting extra images, the lead talent pack uses up to 3 views and supporting roles use 1 view. Product-only and hands-only modes omit presenter and outfit.
- When extracting style only or using first-frame-only models, direct-render mode can preview the first frame first (on by default when a talent is specified, toggleable). Step 1 (`meta.viral_stage=preview`) outputs the first frame with no video generation node. After confirmation, the first frame and saved `video_prompt` are quoted and submitted as a separate video run with `meta.viral_stage=render` and `meta.preview_id`. Both runs bill independently. The results page renders reference assets from actual edges and verifies the preview output matches the final run's first frame for split submissions.
- `meta.viral_video.controls` stores effective style, reference mode, on-screen mode, scene/outfit text, and optional per-shot settings. `followSource` toggles native speed (legacy records missing it keep target duration), `delivery` stores tone/accent notes, `customShots` flags manual editing, and per-shot records store `seconds`, `camera`, `action`, `speech`, `accent`, `accentLanguage`, `tone`, `pauses`, and `actionBeats`. `meta.viral_video.source_fps` stores source frame rate. Local preview data is excluded, and assets continue to load from run inputs. Execution follows [canvas node parameters and connections](canvas-schema.md#e-commerce-video-reference-sources-c44) while remaining compatible with legacy runs.
- "Compare with Source" plays both videos side by side with synchronized seeking and solo audio monitoring for either side. Sync is disabled when durations differ by more than 0.25 seconds. Models may alter performance and pronunciation; close cut points alone do not prove remake fidelity.
- When preserving source pacing (`style` includes `pace`) with source shot timing, the server auto-aligns deliverables that have a valid reference video at no extra request or credit cost. The final output step's optional `steps[].result.auto_alignment` sets `status` to `aligned`, `partial` (partial match or review needed), `matched` (no adjustment needed), `fallback` (kept original timing), or `manual`, with `cuts` and `beats` counting adjusted cuts and motion/camera beats. Optional `opposite` flags potentially inverted motion direction, and `wind_missing` flags prominent hair-sweep motion detected in the source segment but missing from a measurable output segment. These are review signals only; their absence does not certify fidelity.
- [Verify output cuts](../frontend/src/components/video/ViralReview.tsx) passes the deliverable's `video_url` to the same analyze endpoint on demand with motion and palette analysis disabled and no generation job created. Original script and detected timeline render side by side with click-to-seek segments. Importing into per-shot controls prioritizes saved user scripts and manual actions/speech; detected cuts are strictly for verification and never overwrite the script.
- `/apps/viral-video?run=<id>` inspects a specific run via `GET /api/flow-runs/<id>` without modifying the current form. When breakdown succeeded but rendering failed, "Keep storyboard, switch model" restores source assets, roles, and shots for choosing a new video model; submitting occurs only when clicking Generate. Source-speed runs can also trigger "Retry failed items" using the existing single-item rerun endpoint to reuse successful branches and settle per actual call, summing branch and downstream costs against remaining budget before submission.
- To swap the model on a failed segment alone, call `POST /api/flow-runs/{id}/items/{idx}/rerun-estimate` with the same `from` and `overrides` used by `rerun` to retrieve the required reservation `credits`, verifying permissions, assets, model, and remaining budget. The quote covers the rerun branch, affected downstream nodes, and other unfinished steps without reserving credits or overwriting completed steps (aborts if historical read fails). Confirm by posting to `POST /api/flow-runs/{id}/items/{idx}/rerun` with `max_credits`; creation fails if recomputed reserves exceed `max_credits`. Only the failed segment's analysis target, video model/resolution, and dependent downstream concatenation rerun; voice timbre, lighting, or clothing may differ at seams across models.
- [Model Benchmarks](../frontend/src/views/ModelGuideView.tsx) lives at `/help/models` and separates generation costs from optional audio/performance analysis fees. For developer verification, run `go run ./cmd/viral-compare source.mp4 result.mp4` under `backend` to emit JSON lines per file plus source shot windows. Full-track quiet stats use 1/126 of 90th-percentile energy in 20 ms frames across continuous intervals of at least 240 ms (including head/tail); per-shot hints use finer thresholds and cannot simply be summed against full-track totals.
- Run `go run ./cmd/viral-conform review.mp4 < edit.json` to produce a locally retimed review render from local assets, e.g. `{"fps":24,"shots":[{"file":"take.mp4","in":0.2,"out":2.2,"frames":48,"crop_top":0}]}`. Input `in`/`out` are in seconds, output `frames` in frames, and `crop_top` is an even pixel count cropped from the top preserving aspect ratio (up to 24 segments, 120 seconds, 24/25/30 fps). Uses the same pitch-preserving speed scaling as `concat_video`, without modifying the original run or attributing manual retiming to raw model scores.

- "Trim Spoken Mistake" is available once all generation nodes succeed. Sending `{"from":"join","max_credits":0,"overrides":{"join":{"viral_omit":[null,{"start":7.37,"end":9.1},null]}}}` to `POST /api/flow-runs/<id>/items/0/rerun` cuts a verbal slip from the second of three segments, with start/end in seconds within that generated clip. Re-concatenation submits `max_credits: 0`; if any paid segment remains unfinished, the request is rejected while preserving the existing deliverable and run cap. Re-concatenation replaces the run's current final video; passing an all-`null` array restores from the original clips.

### Storyboard Workbench and Tone Curve Grading (C10–C12)

Web pages `/apps/tone_curve` and `/apps/t/tone_curve` preview in real time in the browser and export PNG directly from source images (bundling multiple images as ZIP). Grading and downloads perform no estimation, create no run, and write no run history. Asset uploads, history reads, and "send to infinite canvas" continue using their respective endpoints.

Storyboard generation and explicit server-side workflows use `POST /api/flow-runs`, estimating with `dry_run=true` before user-initiated submission. The two apps use `app_id` `market:story_frames` and `market:tone_curve`, with `meta.workflow` equal to the ID without the `market:` prefix and `meta.stage=image`. Form inputs live in `meta.input`, and each output maps to an independent node ordered `screen1` through `screenN` (e.g. `graph.outputs.final` is `node:screen1,node:screen2` for two shots). The server validates shot count, parameters, bindings, and final order, rejecting extra assets, stages, retries, or conditional config.

**Storyboard Workbench** takes `imageCount` 1–6, required `story` (max 1200 characters), and `frames` matching shot count, each containing `angle`, required `action` (max 500 characters), and three reference settings (`model`, `aux`, `primary`). See the [form schema](../frontend/src/schemas/apps/story_frames.json) for angle enums.

| Reference Setting | Binding Keys (Character, Scene, Prop) | Behavior |
| --- | --- | --- |
| `shared` | `model_1`, `aux_1`, `primary_1` | Shared across shots; occupies no reference slot when absent |
| `own` | `model2_1`, `aux2_1`, `primary2_1` for shot 2 | Per-shot override; dedicated image required |
| `off` | None | Disabled for this shot only |

Each used key binds one image, and no shot may duplicate the same URL. `market_refs` is generated in the exact order images enter `reference_images`. Each shot calls `generate_image` once and bills by chosen model and resolution. `/apps/t/story_frames?reuse=<runId>&frame=screen2` restores only shot 2's form and references, submitting as a new single-shot run on confirmation.

**Tone Curve Grading** takes 1–14 images (`imageCount` equals image count). The *i*-th `transform_image` node reads only `slot:primary_i` (1-based *i*) with `operation=curves` and five y-coordinates matching `meta.input.curve` exactly. Outputs native-resolution PNG with 0 credits reserved and settled. See the [canvas contract](canvas-schema.md) for control points, channels, and director note parameters.

### Canvas Assistant Progress and Failure Recovery

`TOOL_CALL_PROGRESS` events from `POST /api/agent/stream` and `POST /api/agent/tool/execute` correlate by `toolCallId`. Upstream polling progress writes uniformly to `percent`, while `statusText` preserves stage and retry descriptions. When no model progress is reportable, `percent` is `0` and the client renders only the stage text; legacy events embedding percentages in stage text display that value once. Parallel tool calls display progress independently.

Agent conversations where the first tool failed with no prior successful tool can replan with the same skills via a fresh `/api/agent/stream` call carrying the original `skill_ids`, references, and `control_mode=confirm`. Replanning bills separately and re-prompts before generation. Single-node retries follow existing logic.

### Parallel Progress and Incremental Outputs

`GET /api/flow-runs/{id}` returns `items[].active_steps` on running items, ordered by graph node sequence with `ref`, `attempt`, `text`, and `pct`. An empty array means no reportable active nodes. Live snapshots live in the executing process and may be temporarily absent after restarts or when served by another instance; fall back to legacy `progress` (the first active node) only when `active_steps` is omitted, and never infer active nodes from item status alone.

```json
{
  "status": "running",
  "active_steps": [
    { "ref": "screen1", "attempt": 1, "text": "Running", "pct": 20 },
    { "ref": "screen2", "attempt": 1, "text": "Running", "pct": 20 }
  ]
}
```

As each step finishes, results appear in `steps[].outputs`; match by node `ref` using the latest attempt (shot 2 may complete before shot 1). Older failures remain purely historical while a new attempt is in flight. Once the item completes, `final` returns outputs in graph output order. If an output is missing, keep displaying by `ref` rather than shifting later images into earlier slots. Run summary `done_count` counts items, each of which may produce multiple images.

### Panorama Framing and Storyboard Optics (C13, C15)

The `market:panorama` form on `POST /api/flow-runs` uses `meta.workflow=panorama` and `meta.stage=image`. Its sole asset binding `primary_1` accepts one 2:1 equirectangular panorama with a decode limit of 67,108,864 pixels. Each camera view produces one `transform_image` node (`operation=panorama`, `image` wired solely to `slot:primary_1`), outputting `screen1` through `screenN` with 0 credits reserved and settled. Core `meta.input` fields for a two-view run:

```json
{
  "aspectRatio": "16:9",
  "imageCount": 2,
  "views": [
    { "yaw": 0, "pitch": 0, "fov": 85 },
    { "yaw": 90, "pitch": 12, "fov": 60 }
  ]
}
```

`imageCount` (1–6) must match both `views` length and node count, and node `aspect_ratio` and angles must match the form. Supported aspect ratios are defined in the [form schema](../frontend/src/schemas/apps/panorama.json). Sending outputs to Storyboard Workbench only pre-fills per-shot scene references and aspect ratio; storyboard generation runs only when started by the user.

Both `frames[i]` in `market:story_frames` and the corresponding shot's node parameters support `focal_mm` and `aperture` as strings; omitting them or passing `auto` preserves the default instruction. See the [canvas node contract](canvas-schema.md) for allowed enums and behavior. Unsupported values or form-to-node mismatches are rejected before submission.

### Prompt Language Versions

`translations` on system and personal prompts uses language codes `zh`, `en`, `ja`, `ko`, `es`, `fr`, and `de`, each accepting `title`, `text`, and `analysis` (e.g. `{"ja":{"title":"商品写真","text":"朝日の中の花"}}`). Chinese and English bodies read legacy `zh_text` and `en_text` first. The frontend prefers the active UI language, falling back through English, Chinese, and any remaining available language. System list views return only titles and previews; copying or inserting fetches full details. `PUT /api/prompts/{id}` updates personal prompts per language while preserving omitted fields, languages, and media. System imports use the same format without erasing added translations on older snapshots.

### Long-Form Drama Export

`POST /api/flow-runs` uses `app_id=drama-master` and the owning project's `project_id`. The full drama uses one list slot and one `concat_video` node, with `bindings.clips` passing the user's saved videos in playback order (supporting first-party storage paths and registered CDN video origins as `{kind:"video",url:"/storage/…"}`). Node parameter `drama_timeline` maps one-to-one with `clips`:

```json
{
  "ratio": "9:16",
  "language": "en",
  "shots": [
    { "seconds": 10, "subtitle": "Lin: Are you still here?" },
    { "seconds": 10, "subtitle": "" }
  ]
}
```

- Supports `zh`, `en`, `ja`, `ko`, `de`, `es`, and `fr`. Supports `9:16`, `16:9`, `1:1`, and `3:4`, outputting 720×1280, 1280×720, 720×720, and 720×960 respectively. Allows 2–450 shots of 4–15 integer seconds each, capped at 3600 seconds total, 512 MiB per clip, and 16 GiB total input. Assembly is rejected if any clip's measured duration differs from its shot setting by more than 0.6 seconds, reporting the 1-based shot index across the entire drama.
- Requires server-side FFmpeg, ffprobe, libx264, and AAC support. Clips transcode sequentially using temporary disk space cleaned up on completion, producing 30 fps H.264 stereo AAC MP4. Silent clips are padded with silence. Subtitles attach as a toggleable `mov_text` track (up to 300 characters per shot, aligned to shot boundaries). Scene-by-scene review happens in the canvas client; the server validates project permissions, asset ownership, durations, and file formats.
- Poll progress via `GET /api/flow-runs/{id}` and read `items[0].final[0].url` on completion. Background assembly invokes no paid models. Omitting `drama_timeline` applies standard concatenation limits. Deploy the updated Go service before the frontend.

### Full-Drama Character Dubbing

Authentication required. `GET /api/episode-voices` returns `{available,voices,sync,labels,cloud}`, where `sync` indicates local voice-conversion and lip-sync models are installed and `cloud` dynamically reflects capabilities and model lists enabled in the upstream SuanXi gateway and platform config (`gateway`, `minimax`, `elevenlabs`, `design`, `clone`, `lipsync`, `speech`, `lipsync_list`, `clone_list`, `design_list`, `dubbing_list`). `voices` is grouped by language: local Kokoro covers `zh`/`en`, while MiniMax (`minimax:*` / `minimax:custom:*`) and ElevenLabs (`elevenlabs:*` / `elevenlabs:custom:*`) cover all 7 drama languages. `POST /api/episode-voices/preview` accepts `{"language":"en","voice":"minimax:male-qn-jingying","seconds":5,"line":"See you at the next stop.","delivery":"optional emotion cue","speech_model":"optional model override"}` and returns a WAV data URL (max 36 requests/user/minute). `POST /api/episode-voices/design` (max 12/user/minute) invokes `minimax/voice-design` from a persona description (respecting the `voice_design` default role), returning a persisted `{voice_id,src}` with credit reservation and settlement. `POST /api/episode-voices/clone` (max 12/user/minute) takes an uploaded audio asset `{"audio_url":"/storage/...","consent":true,"preview_text":"..."}`, verifies ownership in `ai_assets (type='audio')` and `consent=true`, and calls `minimax/voice-clone` (respecting the `voice_clone` default role) to clone a permanent `minimax:custom:*` Voice ID with credit settlement. Install local Kokoro voice packs with `backend/scripts/install-voices.sh`, pointing both the installer and Go server to the same directory via `ARTODAY_VOICE_DIR`.

`drama_timeline.shots[].audio` is optional. Omitting it or passing an empty string preserves original audio (padding silence if no track exists). `dialogue` requires an audio track peaking above −60 dBFS during transcoding, otherwise failing the entire export with the shot index (this does not verify speech presence or lip-sync). `mute` discards original audio. Non-empty `audio` modes are mutually exclusive with global `voices`.

For voice conversion and lip-sync, every `audio="dialogue"` shot must include `sync`. Example: one character speaks in shot 1, speaks off-screen in shot 2, and shot 3 has ambient audio only:

```json
[
  {"seconds":5,"audio":"dialogue","sync":{"role":"rain","reference":1,"face":"left"}},
  {"seconds":5,"audio":"dialogue","sync":{"role":"rain","reference":1,"face":"off"}},
  {"seconds":5}
]
```

`role` is a character ID (up to 12 roles). `reference` is a 1-based video input index, or `0` to reference a user-uploaded clean audio sample in `drama_timeline.audio_samples[role]` (WAV/MP3, up to 30 seconds, occupying no video slot). In-episode video references must point to a dialogue shot of the same role (reference shots point to themselves). Each role uses one dedicated sample and cannot reference external or private files. `face` is required (`auto` for a single visible face, `left`, `right`, or `off` for audio-only) and cannot be combined on the same shot with mute, ambient shots, or fixed narration. Failure to isolate a single speaker, lost tracking, or overly short samples aborts export with the shot index. Models process only temporary job files without modifying source assets. Legacy requests without `sync` keep original audio.

Cross-episode voice samples use `drama_timeline.voice_samples` (video samples, 4–15 seconds, up to 12 entries) or `drama_timeline.audio_samples` (role ID → uploaded dry vocal WAV/MP3 URL, up to 12 entries). When using `voice_samples`, list all main episode shots first in `bindings.clips` followed by authorized local sample videos in matching order; `audio_samples` needs no extra video bindings. Samples are excluded from concatenation, subtitles, and runtime totals.

For consistent pronunciation, supply `guide_voices` on `drama_timeline` mapping each speaking role ID to a distinct Chinese or English speaker ID. This mode requires `mix.clean=true` and reviewed character samples. Every dialogue shot must include `reading` to control number pronunciation and pauses without overwriting `subtitle`; previews play the pre-conversion guide voice. Example with lip-sync on shot 1 and full-episode audio mix only on shot 2:

```json
{
  "language": "en",
  "ratio": "9:16",
  "guide_voices": { "rain": "af_heart" },
  "mix": {
    "clean": true,
    "music": { "url": "/storage/score.wav", "level": 40 },
    "effects": { "url": "/storage/foley.wav", "level": 70 }
  },
  "shots": [
    { "seconds": 5, "audio": "dialogue", "sync": { "role": "rain", "reference": 1, "face": "auto" }, "reading": "Please wait for me in room one oh two.", "subtitle": "Please wait for me in room 102." },
    { "seconds": 4 }
  ]
}
```

`mix` can be enabled independently across all audio modes (no longer restricted to `sync`). `mix.clean` strips original background noise and levels vocals; `mix.smooth_duck` applies vocal-band sidechain ducking with a 950ms smooth release to prevent pumping; `mix.loudnorm` normalizes the master to `-16 LUFS` (48kHz stereo). Alongside legacy single-track `music`/`effects`, multi-cue arrays `music_cues` (max 32), `ambience_cues` (max 32), and `sfx_cues` (max 64) accept `{url,start,end,source_offset,level,loop,fade_in,fade_out}`, supporting cross-scene J/L-Cut equal-power (`qsin`) crossfades and seamless looping (`acrossfade`) without abrupt transition cuts. All audio tracks verify ownership in `ai_assets (type='audio')` up to 512 MiB each. Track runtime stages (transcoding, dialogue processing, lip-sync, mixing, verification) via `items[0].progress.text` and `pct`.

You can add `voices`, `speech_model`, `lipsync_model`, and `dubbing_lipsync` to `drama_timeline`. Role IDs map one-to-one to voices (up to 12 roles), supporting local Kokoro, MiniMax Speech (`minimax:*` / `minimax:custom:*`), and ElevenLabs (`elevenlabs:*` / `elevenlabs:custom:*`) cloud voices reused across all shots; `shots[].delivery` passes emotion cues to cloud speech, and `shots[].offscreen` marks voiceover/off-screen shots. When `dubbing_lipsync=true` or synchronous dialogue `sync` mode configures a cloud lip-sync model (`sync/lipsync-3`, `sync/lipsync-3/avatar`, `sync/lipsync-2-pro`), the server runs cloud lip-sync via the SuanXi gateway for on-screen speaking shots (automatically skipping `offscreen=true`). Omitted `speech_model` or `lipsync_model` fall back through personal defaults, platform defaults, and engine defaults. Legacy plans omitting `voices` keep source audio. Example:

```json
{
  "ratio": "16:9",
  "language": "en",
  "voices": { "yu": "af_heart", "an": "am_adam" },
  "shots": [
    { "seconds": 5, "speaker": "yu", "line": "Look.", "subtitle": "Yu: Look." },
    { "seconds": 5, "speaker": "an", "line": "See you tomorrow.", "subtitle": "" }
  ]
}
```

When dubbing is enabled, all original audio is muted. One speaker per shot; `line` omits the speaker name, and silent shots omit both `speaker` and `line`. Limits are 300 characters per shot and at most 24 characters per second. Each export loads the local model only once and reuses native-speed WAVs for identical voice and line pairs. Speech starts after a 300 ms lead-in with at least a 200 ms tail margin, speeding up to at most 1.2x when needed; if it still does not fit, the entire export fails reporting the shot index. Unavailable voices or language mismatches never silently substitute another voice.

## Image Layer Splitting and Local Edit Apps

`split_layers` on `POST /api/agent/tool/execute` accepts `image`, optional edit `model`, `subject`, and `texts`. Both flags default to enabled, and at least one must be enabled. When subject separation is enabled, an optional `target` (up to 200 characters) may identify the object by position and appearance; if the target cannot be located, an error is returned rather than extracting another item. Inputs are capped at 64 Mi pixels and 32768 pixels on any edge.

After recognition, text-only extraction estimates one image edit, while subject extraction estimates two image edits plus vision analysis. Output `kind: layers` contains `source_id`, `source_w`, `source_h`, and `layers`. Image layers include URL, pixel dimensions, and `role: background | subject`; text layers include text content, color, and typography hints. Bounding `box` arrays follow `[left, top, right, bottom]` normalized to 0–1. Text printed onto physical products stays with the object. Manual box selection and lasso tools execute locally in the browser.

`POST /api/flow-runs` supports two app IDs (`dry_run: true` for estimation only), accepting 1–14 `primary` source images per batch with one `edit_image` node per image. Form inputs, node parameters, and actual instructions must match:

- `label_retype` requires non-empty and distinct `sourceCopy` and `replacementCopy`, optional `region`, and `fitting` (`fit` or `size`). Printed copy fields are passed and validated verbatim as JSON strings.
- `material_study` requires `region`, `finish` (`boucle`, `brass`, `leather`, or `enamel`), and optional `tint` (`#RRGGBB` material reference color).
- Both apps default to Nano Banana 3, though users may pick other compatible edit models. Credits are estimated from actual model, resolution, and count with no fixed per-app unit price.
