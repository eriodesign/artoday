# Changelog

## Unreleased

- Plan Product Details in three stages, review each section before rendering and export a three-column JPG or ZIP. A fresh plan uses three model calls instead of one. Reusing a confirmed plan skips those calls.
- Guide headlines with eight [lettering studies](docs/commerce-art-direction.md) and keep product, logo, font and style references separate. Related commerce apps now account for how products are used and what each image should show.
- Stop incomplete plans before image generation and preserve completion status when a model returns JSON to a streaming request. Update the frontend and backend together. No database changes are required.

## [0.1.0](https://github.com/eriodesign/artoday/releases/tag/v0.1.0) · 2026-12-20

First tagged open-source release of Artoday.

### Studio

- Build image and video workflows on an infinite canvas. Reference assets in chat, compare outputs, and rerun individual steps.
- Start with product photography, virtual try-on and video apps, or connect a client through the API and MCP.
- Try demo mode without model keys. Configure SuanXi or your own keys for real generation.
- Explore the [illustrated guide](README.md) with a reusable reference photo, a five-second video edit and a ten-second continuation.

### Self-hosting and development

- Install natively, use Docker Compose or give a coding assistant the [installation guide](INSTALL.md).
- Use `./install.sh dev` for a private local stack with frontend hot reload. This replaces the separate development launcher. Production deployment and one-off data transfer tools are excluded from the distribution.
- Bound audio extraction for reference clips and calculate adjacent retiming spans from the same frame boundaries.
- Use English code comments while preserving translated interface text and user content.

### Upgrading an untagged checkout

Finish active tasks, stop the instance and back up its data and keys. Keep the original checkout, configuration and installation method. Follow [maintenance](INSTALL.md#maintenance) for installer-managed instances or [Compose](README.md#direct-docker-compose) for manual installations. A previous manual development setup needs its original database configuration.
