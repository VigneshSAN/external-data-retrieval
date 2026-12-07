# External Data Retrieval (EDR)

EDR accepts asynchronous automotive data requests through a NestJS API. It stores
each request in DynamoDB and starts an AWS Step Functions workflow that validates,
authorizes, and retrieves data from a mock provider. A shared Workflow Support
Lambda normalizes the response and persists the result and final status.

```mermaid
flowchart LR
    C[Client] -->|POST request| API[NestJS API]
    API -->|Create PENDING request| DB[(DynamoDB)]
    API -->|Start execution| SF[Step Functions]
    SF --> V[Validation Lambda]
    V --> A[Authorization Lambda]
    A --> P[Provider Lambda]
    P -->|Response or retry| SF
    SF -->|Normalize, store, update status| W[Workflow Support Lambda]
    W -->|Result and status| DB
    C -->|Poll status / retrieve result| API
    API -->|Read request and result| DB
```

## Prerequisites and setup

- Node.js and npm; the workspace specifies npm 11.3.0. Lambda bundles target
  the Terraform default runtime `nodejs22.x`.
- Terraform 1.5 or later for infrastructure; AWS credentials and permissions
  are required to plan or deploy and to use the API with AWS.
- A DynamoDB requests table and Step Functions state machine in the configured
  AWS region. Terraform can provision these; there is no local AWS emulator
  configured in this repository.

From the repository root:

```sh
npm ci
```

Set the environment variables below, then start the API:

```sh
npx nx serve @external-data-retrieval/edr-api
```

The default base URL is `http://localhost:3000/api`. The API can start locally
without AWS resources, but creating and retrieving requests requires access to
the configured DynamoDB table and state machine.

### Environment variables

| Variable | Used by | Purpose |
| --- | --- | --- |
| `EDR_API_KEY` | API | Required key for creating requests; send it in `x-api-key`. |
| `EDR_REQUESTS_TABLE` | API and Workflow Support Lambda | DynamoDB table name. Terraform sets it for the Lambda and outputs it for the API. |
| `EDR_STATE_MACHINE_ARN` | API | State machine ARN used to start executions; available as a Terraform output. |
| `AWS_REGION` | Local API | AWS region for the SDK clients. Supply credentials through the AWS SDK's normal credential chain. |
| `PORT` | API | Optional listening port; defaults to `3000`. |

Keep the API key and AWS credentials out of source control. The API key is not
passed to the workflow.

### Deployment boundary and API permissions

The NestJS API runs locally with the `nx serve` command above. Terraform
provisions the AWS table, workflow, and Lambdas separately; it does **not**
deploy the NestJS API. After provisioning, set `EDR_REQUESTS_TABLE` and
`EDR_STATE_MACHINE_ARN` in the API environment to the Terraform outputs
`requests_table_name` and `retrieval_state_machine_arn`, respectively. Set
`AWS_REGION` to the resources' region.

The local API needs AWS credentials from the SDK credential chain with these
permissions, scoped to the corresponding resources:

- `dynamodb:GetItem`, `dynamodb:PutItem`, and `dynamodb:UpdateItem` on the
  requests table.
- `states:StartExecution` on the retrieval state machine.

Terraform creates an API execution role with these permissions and outputs its
ARN as `api_lambda_execution_role_arn`. That role trusts the Lambda service;
it is not automatically used by the local API. Use a local AWS identity with
equivalent permissions, or configure an appropriate trusted role for the
chosen API hosting environment. Terraform does not configure an API host.

## API

The supported service is `automotive-data-center`; operations are
`get-vehicle-status`, `get-service-history`, and `get-recall-data`. The API
applies a global limit of 10 requests per 60 seconds.

### Create a request

```sh
curl -X POST http://localhost:3000/api/requests \
  -H 'Content-Type: application/json' \
  -H "x-api-key: $EDR_API_KEY" \
  -d '{"service":"automotive-data-center","operation":"get-vehicle-status","parameters":{"vehicleId":"vehicle-1"}}'
```

Example response (`202 Accepted`):

```json
{
  "requestId": "a515693a-2d55-4802-8526-68b4c5dff333",
  "status": "PENDING",
  "message": "Request accepted for processing"
}
```

Invalid DTO input returns `400`; a missing or incorrect API key returns `401`.
If starting the workflow fails, the API attempts to mark the record `FAILED`
and returns `503` (or `500` if the failure status cannot be saved). The
execution name is the request ID, so retries of the same Step Functions start
cannot launch a second execution for that request. Separate POSTs still create
distinct requests; the API does not provide client-supplied idempotency keys.

### Poll status

Replace the example ID with the returned `requestId`:

```sh
curl http://localhost:3000/api/requests/a515693a-2d55-4802-8526-68b4c5dff333
```

Example response (`200 OK`):

```json
{
  "requestId": "a515693a-2d55-4802-8526-68b4c5dff333",
  "service": "automotive-data-center",
  "operation": "get-vehicle-status",
  "parameters": { "vehicleId": "vehicle-1" },
  "status": "PENDING",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "attempts": 0
}
```

Completed records may also contain `completedAt` and either `result` or
`error`. An unknown ID returns `404`.

### Retrieve a result

```sh
curl http://localhost:3000/api/requests/a515693a-2d55-4802-8526-68b4c5dff333/result
```

Example response after success (`200 OK`):

```json
{
  "data": {
    "vehicleId": "vehicle-1",
    "vehicleStatus": "ACTIVE",
    "manufacturer": "Example Motors",
    "model": "EV-X1",
    "year": 2025
  },
  "retrievedAt": "2026-01-01T00:00:01.000Z",
  "source": "automotive-data-center"
}
```

The result endpoint returns `404` for an unknown ID and `409` if the request
is not `SUCCESS`. The GET endpoints do not currently check an API key.
`GET /api` returns `{"message":"Hello API"}`.

## Mock provider scenarios

Use one of these `parameters.vehicleId` values with any supported operation:

| Vehicle ID | Simulated behavior |
| --- | --- |
| `vehicle-1` (or another ordinary ID) | Successful fictional response for the selected operation. |
| `vehicle-invalid` | Provider validation failure: `400`; no retry. |
| `vehicle-unauthorized` | Provider authorization failure: `403`; no retry. This is separate from the API-key check. |
| `vehicle-timeout` | Provider takes five seconds; the Lambda aborts after three seconds and reports a retryable `504`. |
| `vehicle-429` | Provider rate limit: `429`, with a five-second retry delay. |
| `vehicle-500` | Provider server error: `500`, with backoff. |

An empty vehicle ID is rejected by API validation. A whitespace-only ID passes
the API DTO but is intentionally rejected by the workflow validation Lambda.
Unsupported services and operations are rejected by the API DTO before the
workflow runs.

## Workflow and retries

The [ASL definition](edr-api/infrastructure/step-functions/retrieval-workflow.asl.json)
initializes an attempt counter, invokes validation and authorization, and
then invokes the provider. On success, Workflow Support normalizes to
`{ data, retrievedAt, source: 'automotive-data-center' }`, stores the result,
and marks the record `SUCCESS`. The workflow marks the request `RUNNING` before validation, and persists the
attempt number immediately before each provider invocation. Failures are sent to Workflow Support to mark
the record `FAILED` with available error details.

Retryable provider responses (timeouts, `429`, and `5xx`) and selected provider
task errors use a maximum of **three total attempts**. A positive provider
`retryAfterSeconds` is used when present; otherwise the delays are one and two
seconds. Validation and authorization failures are not retried. The retry
counter is workflow state and is also recorded on the request. Validation and
authorization failures occur before the first provider attempt and have
`attempts: 0`.

The API conditionally marks a `PENDING` request failed if starting an execution
fails. If the workflow has already advanced, it does not overwrite that status.
If AWS accepted a start but its response was lost before the workflow marks the
request `RUNNING`, the API can instead mark it failed and the workflow will
stop at its conditional `RUNNING` update. Reconciliation is required to resolve
such ambiguous starts without risking a false failure.

## Build and test

From the repository root:

```sh
npx nx run-many -t build-provider-lambda build-request-validation-lambda build-authorization-lambda build-workflow-support-lambda --projects=@external-data-retrieval/edr-api --parallel=2 --skip-nx-cache --output-style=static
npx nx run @external-data-retrieval/edr-api:test --skip-nx-cache --runInBand --output-style=static
npx tsc --noEmit -p edr-api/tsconfig.app.json
./node_modules/.bin/asl-validator --json-path edr-api/infrastructure/step-functions/retrieval-workflow.asl.json --no-arn-check
```

The four complete Lambda build outputs are in `dist/provider-lambda`,
`dist/request-validation-lambda`, `dist/authorization-lambda`, and
`dist/workflow-support-lambda`. Terraform archives each entire output directory.

## Terraform

Build all four Lambda bundles first using the command above. To initialize and
validate without configuring a backend or AWS credentials:

```sh
cd edr-api/infrastructure/terraform
terraform fmt -check -recursive
terraform init -backend=false
terraform validate
```

For an intended AWS deployment, configure AWS credentials and permissions, then
initialize normally, review a plan, and apply it explicitly. Replace the example
region as needed; `aws_region` is required. Review the optional configuration
variables in [variables.tf](edr-api/infrastructure/terraform/variables.tf).
Applying creates AWS resources and may incur charges.

```sh
terraform init
terraform plan -var='aws_region=us-east-1'
terraform apply -var='aws_region=us-east-1'
terraform output
```

Terraform provisions the DynamoDB table, four workflow Lambdas, their log
groups and roles, and the state machine. Its outputs include the table name,
state machine ARN, and an API Lambda execution role. Configure the API's
environment from the outputs and provide suitable DynamoDB and Step Functions
permissions to wherever the API runs.

After changing the workflow or a Lambda, rebuild the Lambda bundles, review and
apply a fresh Terraform plan, and restart or redeploy the API. Updating source
files alone does not update the deployed state machine or Lambda code. Previously
failed executions and their request records are not automatically repaired;
submit a new request after deployment or reconcile old records separately.

## Known limitations

- End-to-end behavior depends on deploying the current API, Lambdas and workflow.
- Terraform does **not** deploy the NestJS API. The repository currently has a
  server bootstrap, not a Lambda-compatible API handler; an API hosting and
  integration setup is required separately. The Terraform API role trusts Lambda.
- The provider is a deterministic mock, not an external automotive service.
- If the workflow's failure handler cannot update DynamoDB, a request may remain
  in its previous status. API start failures also cannot be marked failed if
  the DynamoDB update fails.
- Unexpected uncatchable workflow errors, or a failure handler unable to write
  DynamoDB, can leave a request in a nonterminal status. Operational monitoring
  and reconciliation are needed to recover these cases.
