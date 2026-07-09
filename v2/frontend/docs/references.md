# Devbox V2 Frontend References

## Internal References

- `README.md` - local frontend setup.
- `.env.template` - environment variable template.
- `../deploy/Kubefile` - Sealos package entrypoint for the unified v2 chart.
- `../deploy/install.sh` - cluster install script that reads Sealos global and app
  values before running Helm.
- `../deploy/charts/devbox-v2` - unified Helm chart for controller, frontend,
  server, HTTP gateway, SSH gateway, runtime Secret, Ingresses, and App CR.
- `services/backend/registry-retag.ts` - HTTPS-only registry retag helper.
- `services/backend/imageExposedPorts.ts` - server-side registry metadata helper
  for create-form image EXPOSE port detection.
- `utils/imagePortsEnabled.ts` - strict `IMAGE_PORTS_ENABLED=true` feature gate
  for create-form image EXPOSE port detection.
- `utils/imagePortNetworks.ts` - pure create-form merge rules for detected image
  ports.

## Related Notes

- v1 frontend has a fuller historical runbook in `../v1/frontend/docs/runbook.md`
  for cluster 70 style operations.
- Registry retag configuration is frontend-owned for template repository
  create/update flows. Controller registry transport is a separate component
  boundary.
