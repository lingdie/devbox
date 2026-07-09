# Devbox V2 Frontend Agent Notes

## Scope

This directory is the current Devbox frontend in the `labring/devbox`
repository. It owns the DevBox list, create/edit flow, detail page, template
repository UI, release/deploy actions, IDE launchers, and frontend-side API
routes under `app/api`.

## Working Rules

- Keep changes scoped to `v2/frontend` unless the task explicitly crosses into
  the controller, server, runtime, or v1 compatibility surface.
- Do not execute database writes or migrations unless the user explicitly asks.
- For production or test cloud images, build `linux/amd64` by default.
- For 70-cluster work, use `KUBECONFIG=/Users/mlhiter/.kube/70` and namespace
  `devbox-frontend` unless the user gives a different target.
- The image build path in this repository uses `v2/frontend/Dockerfile` with
  build context `v2/frontend`; do not use the old Sealos monorepo provider
  build arguments here.
- The deployment runs `devbox-frontend-init` and `devbox-frontend` from the
  same frontend image tag. Inspect both containers when verifying a rollout,
  but keep the image repository/tag unified; the image carries the Next.js
  standalone runtime plus `psql`, the pinned Prisma CLI, and migration files.
- The Sealos deployment package now lives in `v2/deploy` and installs the
  unified `charts/devbox-v2` Helm chart through `install.sh`; do not use removed
  per-component deploy directories as source of truth.
- Runtime registry credentials and the domain challenge secret should be carried
  by the `devbox-frontend-runtime` Secret and loaded through `envFrom`. Keep
  `REGISTRY_USER`, `REGISTRY_PASSWORD`, and `DEVBOX_DOMAIN_CHALLENGE_SECRET`
  out of explicit Deployment env when the runtime Secret is enabled.
- Frontend-side template image retagging is HTTPS-only. Do not reintroduce
  `REGISTRY_INSECURE` or `registryInsecure`; configure `REGISTRY_ADDR` as an
  HTTPS-capable registry host.
- Create-page image EXPOSE port detection is enabled only by explicitly setting
  `IMAGE_PORTS_ENABLED=true`; the default is disabled. Keep it as a server-side
  registry metadata read, not a container probe or Kubernetes mutation. Only map
  TCP EXPOSE entries into private DevBox networks, skip the reserved WebIDE port,
  and replace networks only while the form still matches the last auto-generated
  network state.
- NodePort SSH connections must wait for `status.network.nodePort`. Treat
  missing NodePort values, `0`, and legacy placeholder `65535` as not ready;
  never pass them into IDE deep links, SSH config generation, or one-click SSH
  setup.
- Use the Codex in-app Browser for local browser verification.

## Styling Stack

- The v2 frontend intentionally uses Tailwind CSS v3. Keep the dependency shape
  on `tailwindcss@^3.4.x`, `autoprefixer`, and `tailwindcss-animate`; do not
  reintroduce the Tailwind v4 `@tailwindcss/postcss` plugin.
- Keep `postcss.config.mjs` on the v3 plugin order: `tailwindcss` followed by
  `autoprefixer`.
- `app/[lang]/globals.css` owns the local v3 entrypoint with `@tailwind base`,
  `@tailwind components`, `@tailwind utilities`, and the Sealos theme tokens.
  Do not replace it with package CSS imports that rely on Tailwind v4-style
  package source directives.
- `tailwind.config.ts` must scan the app sources plus the published
  `@labring/sealos-ui/src` and `@labring/sealos-shared-sdk/src` packages so v3
  generates utility classes used by those packages.
- Centered modal dialogs should use `components/CenteredDialogContent.tsx`.
  It adds the `tailwindcss-animate` 50% slide variables needed to preserve the
  centered `translate(-50%, -50%)` transform. Keep direct `DialogContent` usage
  for top-positioned or custom-positioned dialogs that should not receive center
  slide variables. For custom-positioned `DialogContent`, do not add CSS
  individual `translate` properties for centering because they stack with the
  component's built-in Tailwind transform; override `transform` instead.

## Verification

```bash
pnpm ts-lint
pnpm test:status-filter
git diff --check
helm lint v2/deploy/charts/devbox-v2
```

The package has no generic `test` script as of 2026-07-02, so generic test
autodetection that runs `npm test` will fail. Use focused scripts such as
`pnpm test:status-filter` when a change touches that covered behavior.

## Important Paths

- `app/[lang]/(platform)/(home)/page.tsx` - DevBox list entry.
- `app/[lang]/(platform)/devbox/create/page.tsx` - create/edit page shell.
- `app/[lang]/(platform)/template/page.tsx` - template repository surface.
- `components/drawers/CustomAccessDrawer.tsx` - custom domain verification UX.
- `components/drawers/CreateTemplateDrawer.tsx` - template creation entry.
- `components/drawers/UpdateTemplateDrawer.tsx` - template update entry.
- `services/backend/registry-retag.ts` - server-side registry manifest/blob
  copy used by template repository create/update flows.
- `services/backend/kubernetes.ts` - Kubernetes client setup.
- `services/db/init.ts` - Prisma client setup.
- `stores/env.ts` - frontend-visible environment defaults.

## Registry Retag Notes

Template repository create/update routes call `retagImage()` in
`services/backend/registry-retag.ts`. The helper accepts registry hosts without
a scheme and normalizes them to HTTPS. Explicit `http://` endpoints are rejected
before any registry request is sent.
