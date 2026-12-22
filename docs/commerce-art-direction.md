# Art direction for product images

Open **App Center → Product Details**. Add the product photo, a title and the facts a buyer needs. A good brief names an action and what the buyer should be able to see. For example, “Show how someone opens the clasp with one hand. Keep the hinge and both strap ends in frame.”

## Give each reference a job

- **Product photo** anchors the item’s shape, materials and markings.
- **Logo** identifies the brand. Supply your own mark if the brand must appear.
- **Font sample** guides stroke weight, spacing and proportions during planning. Only the description goes to the image generator. The sample image stays out of the rendering inputs.
- **Style reference** guides light, framing and hierarchy. The planner is told to keep claims, logos and product features grounded in your own material.

Leave **Display lettering** on Auto to start from the brief and any uploaded lettering. To choose a direction, compare the same two characters across eight original drawings. The choice affects creative headlines. Your wording, body copy, logo and text-free sections keep their own instructions. These drawings guide image generation. Exact glyphs can vary by model.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="showcase/lettering-dark.png">
  <img src="showcase/lettering-light.png" alt="Eight lettering studies, from open geometry to dry brush, with open geometry selected" width="389">
</picture>

## Review before rendering

For a new Product Details plan, the estimate includes **three model requests** for planning, up from one. Image generation is billed separately by your configured provider. Demo mode uses sample responses to exercise the workflow. Use a vision-capable planning model for real references.

1. **Product and brief** identifies the audience, visible evidence and constraints.
2. **Art direction and storyboard** assigns each section a purpose, composition, lighting, typography and copy.
3. **Review and final layouts** checks the sequence and prepares each section for rendering. An incomplete or truncated plan stops before image generation.

Use the copy review option to inspect the storyboard first. Check spelling, visible claims and the order of sections. Reusing the confirmed storyboard skips replanning. If the product or brief changes, make a fresh plan.

With three or more completed images, open **Three-column board**. Arrange whole sections in reading order and save one JPG or a ZIP of three columns. Optional overlap balances column heights. The browser builds these files locally without another model call. Use **Listing image** for a continuous store page.

## Other apps

Display lettering is also available in Product Main Image, Product Poster (commercial layouts), Promo Graphic, Macro Detail Shots and Apparel Details. A selected font preset takes precedence. The buyer photo, apparel visual and detail replication workflows also use the references to guide interactions, garment movement or layout fidelity. Each keeps its own workflow and constraints.

## Updating a self-hosted installation

Update the frontend and Go backend together. No database migration or new environment variable is needed for this change. Existing single-pass workflows remain supported. To try the new planner, start a new Product Details run.
