# Node Definition Administration Design

> **English** · [简体中文](zh-CN/node-definition-admin.md)

Goal: nodes are not hard-coded buttons on a page, but an operable `NodeSpec`. The frontend node library, canvas nodes, port wiring, runtime cost estimation, and backend execution validation all read the same class of definitions.

## Layering

- Built-in layer: default nodes in code, ensuring the system works on first startup.
- Managed layer: the `ai_node_definitions` table, storing nodes added or overridden by administrators.
- Merge rule: a managed-layer node with the same `type` overrides the built-in node; `enabled=false` hides the node.

## Management Entry Points

- Platform administrators manage nodes from `/bm/nodes`. Authorized node administrators can still use `/admin/nodes`.
- Canvas publishing: select a node group, then click **Publish as managed node** in the right-hand task panel.
- Backend endpoints:
  - `GET /api/admin/node-definitions`
  - `PUT /api/admin/node-definitions/{type}`
  - `DELETE /api/admin/node-definitions/{type}`

When the admin list is empty, regular accounts have no administrative permissions. Set the internal user IDs below only when granting extra authorization for node definitions, system skills, and credit management. Accounts on this list cannot change platform defaults or shared keys.

```env
NODE_ADMIN_USER_IDS=1,2
```

## Minimum NodeSpec Fields

```json
{
  "type": "model_seedance_20",
  "category": "generate",
  "shortcut": "video_model",
  "section": "Text or image to video",
  "label": "Seedance 2.0",
  "icon": "Film",
  "description": "Video generation model.",
  "inputs": [{ "key": "prompt", "type": "prompt", "label": "Prompt", "required": true }],
  "outputs": [{ "key": "video", "type": "video", "label": "Result" }],
  "config": [
    { "key": "duration", "kind": "slider", "label": "Duration", "min": 4, "max": 15, "step": 1, "default": 5 },
    { "key": "seed", "kind": "seed", "label": "Seed", "randomDefault": true, "default": 42 }
  ],
  "executor": "worker",
  "capability": { "kind": "video_generation", "modality": "video" },
  "credits": { "min": 10, "max": 127 },
  "enabled": true,
  "sort_order": 100
}
```

## Publishing Node Groups

A node group is a reusable composite node. Select multiple nodes on the canvas to create a node group; publishing writes it to `ai_node_definitions`, where it appears with `category=group` in the node library and `/admin/nodes`.

Published catalog nodes retain:

- `admin.group`: the node group's internal nodes, edges, input/output mappings, and configuration form.
- `inputs` / `outputs`: the external ports exposed by the node group, still governed by unified port compatibility rules.
- `executor=in_process`: frontend instantiation creates an actual `group_node`, avoiding queuing composite nodes as remote AI jobs.

Administrators can later modify the node group's name, category, ports, parameters, and enabled state in `/admin/nodes`.

## Future Enhancements

- Node definition version table and one-click rollback.
- Phased visibility rollouts by plan, team, or user.
- Binding provider/model IDs, pricing formulas, and parameter validation rules.
- Visual editor for the internal structure of a node group.


## Platform Administrator (`bm`)

For initial setup on local or standalone deployments, run the commands below from the project root. Requires JWT mode, an independent `APP_KEY` (at least 32 characters), and a configured MySQL instance.

```sh
cd backend
go run ./cmd/migrate
go run ./cmd/bm -password-file "$HOME/.config/creator/bm-initial-password.txt"
```

The command creates only one administrator; running it again will not reset the password or promote an existing regular user with the same name. The initial password file has permissions `0600`. Move the password into a password manager and delete the file—never commit or share it. Sign in by entering `bm` in **Email or Username**. The database binds the user ID through `ai_bm_account`. Changing the nickname does not affect permissions. Simulated login does not grant super-admin privileges.

- Signing in as `bm` automatically opens `/bm`, whose left sidebar contains only **Operations**, **Creation settings**, and **System management**. Regular users have no BM permissions. Legacy platform settings URLs redirect to the corresponding admin pages.
- **User management** supports searching by email or nickname, disabling and restoring accounts, changing plans, and viewing ledgers. Changing a plan only updates plan assignment without issuing credits. Check unified platform route quotes in **Models and pricing**.
- **Top-ups and adjustments** verifies top-up requests or records manual adjustments. Payment receipt numbers are unique and duplicates are rejected. Verify the user, amount, receipt number, and payment proof before submitting. Manual deductions are capped by currently available credits. Confirmed top-ups, reservations, settlements, and releases appear in **Transaction history**, and operators and receipt numbers are traceable in **Activity log**.
- Users navigate from the bottom-left credits indicator to **Plan & Usage → Top Up Credits**, pick an active paid package, and submit a request. Each user may have one pending request awaiting verification. Submitting neither charges money nor grants credits, and the user can withdraw it. After BM verifies offline payment, credits are added in a single deposit without modifying the user's plan or enabling auto-renewal. Duplicate submissions and withdrawn orders are never credited twice.
- Platform switches in **Models and pricing** apply to all routes of the same modality and model ID. **Model & Node Defaults** configures platform-level initial parameters. **Manage node definitions** and **System skills** manage workflow nodes and platform skills respectively.
- Only `bm` can set, rotate, or remove the platform key in **Upstream engine**. First authorize the platform-dedicated key in SuanXi, then save it at `/bm/engine` in Creator. Saving validates the SuanXi account; read-only catalog keys unable to run generations fail the check. After switching keys, refresh the catalog in **Media Tools** and verify primary and fallback routes. Personal and team credentials never participate in model calls. If `RUST_AI_API_KEY` is configured on the server, removing the BM key falls back to that platform setting. In production, storing the generation key in BM alone is sufficient.
- Users purchase credits or view ledgers from **Credits & Engines**. Production enables `CREDITS_MODE=enforce`, checking available credits and placing a reservation before execution, then settling by actual usage. If actual usage exceeds the reservation, the difference is still deducted. Open API `ck_` tokens only authenticate access to Creator; calls still deduct credits from the corresponding user account.
- Users override platform values per account in **Settings → Models & Nodes**. Click **Save Changes** after editing; select **Match Platform** or **Use defaults** and save again to remove the override. **Restore** discards unsaved edits.
- The image model in **Generation Defaults** shares the same configuration as the personal settings above. Creative preferences such as size and quantity are saved per account in the browser. Shared model selections from older browsers are not imported into other accounts.
- New canvas nodes resolve models in order: personal node model, personal category model, platform node model, platform category model, and finally engine selection. Regular parameters resolve in order: personal node, platform node, then built-in presets. Parameters explicitly filled in forms and workflow templates take precedence. Already-saved nodes are not batch-rewritten. After platform updates, refreshing an open workspace loads the updated configuration.
- Canvas nodes are defined in `frontend/src/lib/opNodes.ts`. After changing configurable parameters, run `node scripts/sync-node-defaults.mjs` and `node --test tests/creationDefaults.test.mjs` inside `frontend/`. Prompts, freeform text, and specific assets are excluded from defaults. Node definitions for legacy workflows remain maintained in `/admin/nodes`.

## Credit Pricing

Under BM's **Operations → Credit pricing**, configure multipliers globally, by model modality, by specific route, or per tool and app. Multipliers range from `0.01` to `100` with up to three decimal places. Clearing an input box or clicking the reset button inherits from the parent level. Priority order is tool/app first, then primary model route, model modality, and global. Only one multiplier is applied. Multi-model composite tools are billed uniformly under the primary model, and automatic fallback switches keep the primary route's multiplier. Quotes in the model catalog and standalone tools may differ.

- Credit deductions equal SuanXi procurement USD amount × `CREDITS_PER_USD` × effective multiplier. Both reservations and actual deductions for each billable step round up to whole credits. Positive amounts have a minimum of 1 credit, free steps remain 0, and failures release all unused reservations. Refunds equal the unused reservation difference. Historical fractional ledger entries are rounded only on display without re-charging. SuanXi procurement caps use raw USD cost. Cost fields in user-facing run details are converted from posted credit prices, while actual procurement cost, pricing version, and multiplier are stored in usage details.
- The simulation package defaults to the on-sale paid package with the lowest price per credit. Revenue per credit equals the CNY retail price divided by the credit count. The simulation exchange rate is used solely to calculate gross margin; adjusting it does not change credit deductions. Gross margin excludes bonus credits, payment channel fees, taxes, and infrastructure costs.
- Changes take effect after confirming **Publish pricing**. New jobs record the published version, while running, queued, or resumed jobs continue using their original version. To rerun a historical job at new prices, create a new job to re-quote. Pricing adjustments do not alter historical bills, remaining credits, or package retail prices.
