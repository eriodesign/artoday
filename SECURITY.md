# Security policy

## Reporting a vulnerability

Please do not open a public issue. Report it privately through GitHub: **Security → Report a
vulnerability** on this repository. Include what is affected, how to reproduce it and the impact you
expect. We acknowledge reports within a few working days and keep you informed until a fix is
released.

## Scope

The code in this repository: the backend API and model gateway, the web app and the MCP server.
Issues in third-party model providers should be reported to them.

## Running your own instance

- Set a strong `APP_KEY` and keep it secret; it signs sessions, private file links and public ids.
- Provider keys spend real money. On a public instance keep `CREDITS_MODE=enforce` or require an
  invite code (`REGISTER_INVITE_CODE`), and never expose the standalone gateway without
  `GATEWAY_API_KEYS`.
- Put the server behind HTTPS.
