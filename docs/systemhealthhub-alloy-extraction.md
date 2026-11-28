# Reusable SystemHealthHub Alloy collector

Defer extraction until a second Docker Compose application needs to send logs to SystemHealthHub. Today the portfolio uses the stock Grafana Alloy image with [one collector config](../infra/alloy/config.alloy) mounted by its development and production Compose files.

## Onboard a second application

1. Reuse the portfolio's Alloy service and collector config. The application continues writing to stdout and stderr.
2. Set `ALLOY_DOCKER_PROJECT` to the application's Compose project name, `ALLOY_ENVIRONMENT` to its deployment environment, and `ALLOY_HOST_LABEL` to the label used in SystemHealthHub. Set `SYSTEM_HEALTH_HUB_CONNECTION_URL` to the Hub's `/api/ingest/loki` endpoint and inject the application's bearer key as `SYSTEM_HEALTH_HUB_API_KEY` through the deployment's secret configuration.
3. Keep the Compose project filter and persistent Alloy data volume. Preserve service and container labels, and adapt stream mappings to the application's services.
4. Validate the config with `alloy validate`. Emit a test log from each application and confirm it appears under the correct application in SystemHealthHub. Confirm unrelated Compose projects are excluded and that the collector resumes after restart with its data volume retained.

## Extract when both applications need shared maintenance

Move the shared collector config and Compose service into a versioned Compose bundle that uses the stock Alloy image. Document how consumers pin a bundle version, supply environment variables, and apply service-specific stream mappings. Keep API keys in each application's deployment configuration.

Migrate the portfolio and the second application to the same pinned version. For the portfolio, preserve the existing Alloy data volume, log labels, and pre-deploy config validation. Repeat the two-application verification before rolling out the change.

If maintaining a separate config mount becomes a recurring problem, package the config into a versioned Docker image based on Grafana Alloy. Each application can then add the image as a Compose service and configure it at deployment.
