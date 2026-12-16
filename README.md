# External Data Retrieval (EDR)

EDR accepts asynchronous automotive data requests through a NestJS API. It stores
each request in DynamoDB and starts an AWS Step Functions workflow that validates,
authorizes, and retrieves data from a mock provider. A shared Workflow Support
Lambda normalizes the response and persists the result and final status.

The verified deployment uses `ap-southeast-2` and the default Terraform name
prefix `edr`. Terraform provisions the whole stack: API Gateway and the API
Lambda in front, the workflow, its Lambdas, DynamoDB, the secret and IAM. The
API can also run locally with `nx serve`. The mock provider does not contact a
real automotive data service.

```mermaid
flowchart LR
    C[Bruno or HTTP client] -->|POST / status / result| GW[API Gateway HTTP API<br/>throttled, access logs]
    GW --> API[edr-api Lambda<br/>NestJS]
    API -->|Read API key| SM[(Secrets Manager)]
    API -->|Create and read requests| DB[(DynamoDB: edr-requests)]
    API -->|Start execution| SF[Step Functions: edr-retrieval-workflow]
    SF -->|Invoke| V[edr-request-validation]
    SF -->|Invoke| A[edr-authorization]
    SF -->|Invoke and retry| P[edr-provider]
    SF -->|Invoke| W[edr-workflow-support]
    W -->|Update status, attempts, result| DB
```

### Request lifecycle

```mermaid
sequenceDiagram
    actor Client
    participant GW as API Gateway
    participant API as NestJS API (Lambda)
    participant DB as DynamoDB
    participant SF as Step Functions
    participant W as Workflow Support Lambda
    participant V as Validation Lambda
    participant A as Authorization Lambda
    participant P as Provider Lambda
    Client->>GW: POST /requests with x-api-key
    GW->>GW: Stage throttling (429 above the limit)
    GW->>API: Proxy request
    API->>API: Validate DTO and API key (key loaded from Secrets Manager at cold start)
    API->>DB: Store PENDING request, attempts 0
    API->>SF: Start execution with requestId and request data
    API-->>GW: 202 Accepted with requestId
    GW-->>Client: 202 Accepted with requestId
    SF->>W: MARK_RUNNING
    W->>DB: Set RUNNING
    SF->>V: Validate request
    alt Validation valid
        SF->>A: Authorize service and operation
        alt Authorized
            loop Up to three provider attempts
                SF->>W: UPDATE_ATTEMPTS
                W->>DB: Persist attempt count
                SF->>P: Retrieve mock data (20 s task timeout)
                P-->>SF: SUCCEEDED, RETRYABLE, or FAILED
                Note over SF: RETRYABLE: wait (Retry-After, else 1 s then 2 s) and retry
            end
            alt Provider succeeded
                SF->>W: NORMALIZE, STORE_RESULT, MARK_SUCCESS
                W->>DB: Store result and SUCCEEDED
            else Provider failed or retries exhausted
                SF->>W: MARK_FAILED
                W->>DB: Store FAILED and error details
            end
        else Authorization denied
            SF->>W: MARK_FAILED
            W->>DB: Store FAILED and error details
        end
    else Validation failed
        SF->>W: MARK_FAILED
        W->>DB: Store FAILED and error details
    end
    Client->>GW: GET /requests/{id} or /requests/{id}/result
    GW->>API: Proxy request
    API->>DB: Read request
    API-->>Client: Status, result (only when SUCCEEDED, otherwise 409), or error
```

The workflow can start or even finish before the client receives `202`; the
diagram shows the logical flow rather than a guaranteed response ordering.
The loop represents possible retries, not three calls on every request.
Caught task errors also route to failure handling, which depends on the
workflow support Lambda being able to update DynamoDB; see
[Known limitations](#known-limitations).

### AWS resources and responsibilities

| Resource | Responsibility |
| --- | --- |
| API Gateway HTTP API `edr-api` | Public entry point for `POST /requests`, `GET /requests/{requestId}` and `GET /requests/{requestId}/result`. Stage-level throttling (`api_throttle_rate_limit`, `api_throttle_burst_limit`) returns HTTP `429` above the limit; access logs go to CloudWatch. |
| Lambda `edr-api` | Runs the NestJS app (validation, API-key check, DynamoDB, `StartExecution`). Its role can read/write only the requests table, start only the retrieval state machine, and read only the API-key secret. |
| Secrets Manager `<prefix>/api-key` | Holds the API key. Terraform creates the secret but not its value (see [Secrets](#secrets)). |
| DynamoDB `edr-requests` | Stores requests keyed by `requestId`, including status, attempt count, normalized result, and error. The Terraform table uses on-demand billing. |
| Step Functions `edr-retrieval-workflow` | Orchestrates Lambda calls, choices, retries, and terminal workflow outcomes. |
| Lambda `edr-request-validation` | Validates service, operation, and parameters; rejects whitespace-only vehicle IDs. |
| Lambda `edr-authorization` | Checks the service and operation allowlist within the workflow; it does not receive the API key. |
| Lambda `edr-provider` | Simulates automotive responses and retryable/non-retryable failures. |
| Lambda `edr-workflow-support` | Updates request status and attempts, normalizes and stores results, and records errors. |
| IAM roles and CloudWatch log groups | Grant scoped API, Step Functions, and Lambda access; retain Lambda logs. Terraform defaults to 14 days' log retention. |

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
NestJS configuration can load a local `.env` file or process environment
variables. Supply values privately; do not commit the file or print secrets.

### Environment variables

| Variable | Used by | Purpose |
| --- | --- | --- |
| `EDR_API_KEY` | Local API only | Key required to create requests; send it in `x-api-key`. In AWS the API Lambda loads it from Secrets Manager instead. |
| `EDR_API_KEY_SECRET_ARN` | API Lambda | Secret that holds the API key; when set, the key is read at cold start and kept only in memory. Set by Terraform. |
| `EDR_REQUESTS_TABLE` | API and Workflow Support Lambda | DynamoDB table name. Terraform sets it on both Lambdas. |
| `EDR_STATE_MACHINE_ARN` | API | State machine ARN used to start executions. Terraform sets it on the API Lambda. |
| `AWS_REGION` | Local API | AWS region for the SDK clients. Supply credentials through the AWS SDK's normal credential chain. |
| `PORT` | Local API | Optional listening port; defaults to `3000`. |

Keep the API key and AWS credentials out of source control. The API key is not
passed to the workflow.

### Deployment boundary and API permissions

Terraform deploys the whole stack, including the API: an API Gateway HTTP API
forwards to the `edr-api` Lambda, which runs the same NestJS code. After
`terraform apply`, call the URL in the `api_endpoint` output; routes are
`/requests` (no `/api` prefix on API Gateway). The deployed API endpoint is
`https://3heiqtxty7.execute-api.ap-southeast-2.amazonaws.com`.

For local development, `nx serve` still runs the NestJS app on
`http://localhost:3000/api`. It needs `EDR_REQUESTS_TABLE`,
`EDR_STATE_MACHINE_ARN`, `AWS_REGION`, `EDR_API_KEY`, and AWS credentials from
the SDK credential chain with:

- `dynamodb:GetItem`, `dynamodb:PutItem`, and `dynamodb:UpdateItem` on the
  requests table.
- `states:StartExecution` on the retrieval state machine.

The deployed API Lambda role has exactly these permissions plus
`secretsmanager:GetSecretValue` on the single API-key secret.

### Secrets

Terraform creates the secret `<name_prefix>/api-key` but deliberately **not** its
value, so the key never appears in source control, tfvars, or Terraform state.
Set it once per environment after the first apply:

```sh
aws secretsmanager put-secret-value \
  --secret-id edr/api-key \
  --secret-string "$(openssl rand -hex 32)"
```

The API Lambda reads the secret on cold start; to rotate, put a new value and
let the Lambda restart (for example by redeploying it). The value is never logged.

## API

The supported service is `automotive-data-center`; operations are
`get-vehicle-status`, `get-service-history`, and `get-recall-data`. In AWS,
platform rate limiting is applied by API Gateway stage throttling (defaults: 10
requests per second, burst 20, configurable via `api_throttle_rate_limit` and
`api_throttle_burst_limit`); excess requests receive HTTP `429`. The
application itself has no in-process throttler because it is not shared across
Lambda instances. Paths below use the local `/api` prefix; on API Gateway omit
`/api` (for example `POST $API_ENDPOINT/requests`).

| Method and path | Purpose | API key checked? |
| --- | --- | --- |
| `GET /api` | Local only: application greeting; not routed by API Gateway. | No |
| `POST /api/requests` | Validate and accept a new asynchronous request. | Yes |
| `GET /api/requests/:requestId` | Read request status, attempts, and available result or error. | No |
| `GET /api/requests/:requestId/result` | Return the normalized result once the request is successful. | No |

### Application greeting

```sh
curl http://localhost:3000/api
```

Response (`200 OK`):

```json
{ "message": "Hello API" }
```

### Create a request

For this command, `EDR_API_KEY` must also be set in the calling shell; the
API's local configuration does not automatically export it to your terminal.

```sh
curl -X POST http://localhost:3000/api/requests \
  -H 'Content-Type: application/json' \
  -H "x-api-key: $EDR_API_KEY" \
  -d '{"service":"automotive-data-center","operation":"get-vehicle-status","parameters":{"vehicleId":"vehicle-12345"}}'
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
An authorization denial returns `403` if the request reaches the authorization
check. DynamoDB persistence failures return `503`.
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
  "parameters": { "vehicleId": "vehicle-12345" },
  "status": "PENDING",
  "createdAt": "2026-01-01T00:00:00.000Z",
  "attempts": 0
}
```

Completed records may also contain `completedAt` and either `result` or
`error`. Status transitions are `PENDING` to `RUNNING` to `SUCCEEDED` or `FAILED`;
startup errors can instead transition directly from `PENDING` to `FAILED`.
An unknown ID returns `404`; storage read failures return `503`.

### Retrieve a result

```sh
curl http://localhost:3000/api/requests/a515693a-2d55-4802-8526-68b4c5dff333/result
```

Example response after success (`200 OK`):

```json
{
  "data": {
    "vehicleId": "vehicle-12345",
    "vehicleStatus": "ACTIVE",
    "manufacturer": "Example Motors",
    "model": "EV-X1",
    "year": 2025
  },
  "retrievedAt": "2026-12-07T16:51:51.263Z",
  "source": "automotive-data-center"
}
```

The result endpoint returns `404` for an unknown ID and `409` if the request
is not `SUCCEEDED`, including when the request has failed. For example:

```json
{
  "message": "Request has not completed successfully",
  "requestId": "a515693a-2d55-4802-8526-68b4c5dff333",
  "status": "RUNNING"
}
```

Storage read failures return `503`. The GET endpoints do not currently check an
API key.

### Test with Bruno

No Bruno collection is committed to this repository, so the API key is never
stored in source control. Create the requests manually and verify the deployed
API (this flow was verified end to end against the AWS deployment).

**Environment.** Create a Bruno environment with:

| Variable | Value |
| --- | --- |
| `baseUrl` | Deployed: `https://3heiqtxty7.execute-api.ap-southeast-2.amazonaws.com`, or the `api_endpoint` Terraform output if it differs. Local `nx serve`: `http://localhost:3000/api`. |
| `apiKey` | The value stored in Secrets Manager (mark it as a secret variable). |

Get the endpoint with `terraform output -raw api_endpoint`.

**Requests.** Add `x-api-key: {{apiKey}}` to every request.

| # | Request | Expected |
| --- | --- | --- |
| 1 | `POST {{baseUrl}}/requests` with `Content-Type: application/json` and the body from [Create a request](#create-a-request). Add a post-response variable `requestId` = `res.body.requestId`. | `202`, `status: PENDING` |
| 2 | `GET {{baseUrl}}/requests/{{requestId}}` (repeat until it finishes) | `PENDING`/`RUNNING`, then `SUCCEEDED` |
| 3 | `GET {{baseUrl}}/requests/{{requestId}}/result` | `200` with normalized `data`, `retrievedAt`, `source`. `409` while the request is unfinished or failed. |

**Failure and edge cases to run.**

| Case | How | Expected |
| --- | --- | --- |
| Missing or wrong key | Remove or change `x-api-key` on the POST | `401` |
| Malformed body | POST `{}` | `400` with validation messages |
| Provider validation failure | `vehicleId: vehicle-invalid` | Status `FAILED`, no retry |
| Provider authorization failure | `vehicleId: vehicle-unauthorized` | Status `FAILED`, no retry |
| Rate limit | `vehicleId: vehicle-429` | Retries with the provider's retry-after delay, then `FAILED` with a rate-limit error |
| Server error | `vehicleId: vehicle-500` | Retries with backoff, then `FAILED` |
| Timeout | `vehicleId: vehicle-timeout` | Retryable timeout, then `FAILED` |
| Result too early | Call `/result` right after the POST | `409` |

See [Mock provider scenarios](#mock-provider-scenarios) for how each vehicle ID
behaves. A `{"message":"Not Found"}` body means API Gateway matched no route:
check the path (no `/api` prefix on the deployed API), the method and the
`baseUrl` variable. To see why a request failed, open its Step Functions
execution and the CloudWatch log groups described in
[Troubleshooting](#troubleshooting).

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
and marks the record `SUCCEEDED`. The workflow marks the request `RUNNING` before
validation and persists the attempt number immediately before each provider
invocation. Failures are sent to Workflow Support to mark the record `FAILED`
with available error details.

| State or group | Purpose |
| --- | --- |
| `InitializeRetryCounter`, `MarkRunning` | Initialize attempt 1 of 3 and transition the record to `RUNNING`. |
| `ValidateRequest`, `CheckValidation` | Invoke validation and continue only for `VALID`. |
| `AuthorizeRequest`, `CheckAuthorization` | Invoke authorization and continue only for `AUTHORIZED`. |
| `UpdateAttempts`, `InvokeProvider`, `EvaluateProviderResponse` | Persist the current attempt, invoke the provider, and route success, retry, or failure. |
| `CheckRetryLimit`, `CheckExhaustedErrorType`, `SetRateLimitExhaustedError`, `SetRetriesExhaustedError` | Enforce the attempt limit and select a `429` or `503` terminal error. |
| `CheckRetryAfter`, `SetRetryAfterDelay`, `CheckBackoffAttempt`, `SetFirstBackoff`, `SetSecondBackoff`, `WaitBeforeRetry` | Select a provider delay or backoff, increment the counter, wait, and return to `UpdateAttempts`. |
| `NormalizeResult`, `StoreResult`, `MarkSuccess` | Normalize and persist the result, then set `SUCCEEDED`. |
| `MarkFailed`, `WorkflowFailed`, `FailureHandlerFailed` | Record an error, fail the workflow, or report failure to write the terminal status. |

Choice states guard against missing response outcomes. Lambda task errors that
are caught by the workflow are routed to failure handling, except selected
provider task errors that enter the retry path.

Retryable provider responses (timeouts, `429`, and `5xx`) and selected provider
task errors use a maximum of **three total attempts**: the initial call and up
to two retries. A positive provider `retryAfterSeconds` is used when present;
otherwise the delays are one and two
seconds. Validation and authorization failures are not retried. The retry
counter is workflow state and is also recorded on the request. Validation and
authorization failures occur before the first provider attempt and have
`attempts: 0`.

The `vehicle-429` mock returns a five-second retry delay. If all three attempts
are rate-limited, the stored error has code `429` and message
`Provider rate limit retry limit reached.` Other retry exhaustion records code
`503` and message `Provider retry limit reached.` Non-retryable provider errors
are recorded with the provider's error details. After failure handling, the
Step Functions execution itself ends in a `Fail` state.

The API conditionally marks a `PENDING` request failed if starting an execution
fails. If the workflow has already advanced, it does not overwrite that status.
If AWS accepted a start but its response was lost before the workflow marks the
request `RUNNING`, the API can instead mark it failed and the workflow will
stop at its conditional `RUNNING` update. Reconciliation is required to resolve
such ambiguous starts without risking a false failure.

## Build and test

From the repository root:

```sh
npx nx build @external-data-retrieval/edr-api --skip-nx-cache --output-style=static
npx nx run-many -t build-api-lambda build-provider-lambda build-request-validation-lambda build-authorization-lambda build-workflow-support-lambda --projects=@external-data-retrieval/edr-api --parallel=2 --skip-nx-cache --output-style=static
npx nx run @external-data-retrieval/edr-api:test --skip-nx-cache --runInBand --output-style=static
npx tsc --noEmit -p edr-api/tsconfig.app.json
./node_modules/.bin/asl-validator --json-path edr-api/infrastructure/step-functions/retrieval-workflow.asl.json --no-arn-check
```

The five complete Lambda build outputs are in `dist/api-lambda`, `dist/provider-lambda`,
`dist/request-validation-lambda`, `dist/authorization-lambda`, and
`dist/workflow-support-lambda`. Terraform archives each entire output directory.

### Verification summary

The following results were recorded during the deployment and integration work
on 7 December 2026; they are historical observations, not a live check performed
by this documentation update:

| Scenario | Recorded outcome |
| --- | --- |
| Valid `get-vehicle-status` request | HTTP `202`; execution completed `SUCCEEDED` with one provider attempt; result endpoint returned HTTP `200` and normalized mock vehicle data. |
| `vehicle-429` rate limit | Three total provider attempts; request `FAILED` with error code `429`; result endpoint returned HTTP `409`. |
| Automated Jest suite | 11 suites and 94 tests pass, including mocked persistence, startup, status, result, authorization, provider error cases, and `workflow-paths.spec.ts`, which runs the real ASL definition through a small in-test interpreter for the success, invalid, unauthorized, 5xx backoff, 429 Retry-After, retry exhaustion, timeout, permanent failure and store-failure paths. |
| Deployed API via Bruno | After `terraform apply`, submit, status and result calls against the API Gateway endpoint succeeded; see [Test with Bruno](#test-with-bruno). |
| Build and definition checks | API and four Lambda builds, TypeScript checks, and local/AWS ASL validation passed during the fix. |

The repository's separate end-to-end Jest test currently checks only `GET /api`;
the deployed request lifecycle above was verified separately through live API
and AWS observations. These observations do not guarantee the current state of
an AWS deployment.

## Terraform

Build all five Lambda bundles first using the command above. To format-check and
validate without configuring a backend or AWS credentials:

```sh
cd edr-api/infrastructure/terraform
terraform fmt -check -recursive
terraform init -backend=false
terraform validate
```

### Environments

Each environment is one tfvars file in
[envs/](edr-api/infrastructure/terraform/envs): `dev.tfvars` and `prod.tfvars`
(throttling, log retention, secret recovery window, region, and `name_prefix`).
`name_prefix` is part of every resource name (for example `edr` vs `edr-prod`),
so environments can coexist in one account. To add an environment such as
`staging`, copy a tfvars file, set a unique `name_prefix` and `environment`, and
use a separate state: either a separate working directory/workspace
(`terraform workspace new staging`) or a distinct remote-backend key.

For an intended AWS deployment, configure AWS credentials and permissions, then
initialize normally, review a plan, and apply it explicitly. Applying creates or
changes AWS resources and may incur charges.

```sh
terraform init
terraform plan  -var-file=envs/dev.tfvars -out=dev.tfplan
terraform apply dev.tfplan
terraform output api_endpoint
```

`*.tfplan`, `tfplan`, and state files are git-ignored; saved plans and state can
contain sensitive information.

A reviewed `terraform plan` for `dev` (run with mock credentials and no refresh,
so it shows a clean create) lists 35 resources to add: the API Gateway API,
integration, three routes, stage and Lambda permission; the API and four
workflow Lambdas with roles, per-function log policies and log groups; the
DynamoDB table; the state machine with its log group and roles; and the secret.

### Rollback

Lambda code and the state machine definition are versioned by Terraform. To roll
back, check out the previous commit, rebuild the bundles, and apply a new plan;
`terraform plan` shows the diff first. The DynamoDB table is not replaced by
these changes, so request records survive a rollback.

### Design decisions and trade-offs

- **API Gateway HTTP API + one NestJS Lambda.** Reuses the existing validation,
  DTOs and API-key check; HTTP APIs are cheaper and simpler than REST APIs.
  Trade-off: stage-level throttling is global, not per client (per-client limits
  need REST API usage plans); cold starts of a NestJS bundle add latency.
- **Step Functions for orchestration.** Makes retries, waits, and the
  retryable/permanent split visible and auditable; waits cost no compute.
- **DynamoDB result store.** Key-value access by `requestId`; on-demand billing.
  Trade-off: no TTL or history yet.
- **Secrets Manager for the API key.** Terraform creates the secret but not the
  value, so it never enters state or tfvars. Trade-off: a manual
  `put-secret-value` step per environment, documented above.
- **No VPC.** Every component is a managed AWS service reached over AWS
  endpoints, and the mock provider calls nothing private, so a VPC would add NAT
  cost and cold-start latency without isolating anything. A real provider behind
  a private network would justify placing the provider Lambda in a VPC with a
  security group limiting egress.
- **Least privilege.** One role per Lambda scoped to its own log group; only
  workflow-support writes the table; the API role is limited to the table, the
  one state machine, and the one secret; the Step Functions role can invoke only
  the four workflow Lambdas. CloudWatch Logs delivery actions for Step Functions
  require `Resource: "*"` (AWS does not support scoping them).
- **Shared API key.** Simple, but not per-user authorization; GET endpoints are
  unauthenticated (see Known limitations). the workflow or a Lambda, rebuild the Lambda bundles, review and
apply a fresh Terraform plan, and restart or redeploy the API. Updating source
files alone does not update the deployed state machine or Lambda code. Previously
failed executions and their request records are not automatically repaired;
submit a new request after deployment or reconcile old records separately.

## Troubleshooting

| Symptom | Checks and action |
| --- | --- |
| `400 Bad Request` | Check the DTO: supported service and operation, required `parameters.vehicleId`, correct types, and no unknown fields. Whitespace-only IDs are rejected later by workflow validation. |
| `401 Unauthorized` | Ensure the POST has the `x-api-key` header and that its value matches the privately configured `EDR_API_KEY`. The workflow authorization Lambda does not check this key. |
| `429 Too Many Requests` from the API | API Gateway throttling was exceeded; reduce request rate or raise `api_throttle_rate_limit`/`api_throttle_burst_limit` and re-apply. Check the API access log group `/aws/apigateway/<prefix>-api`. This is separate from the mock provider's `429` scenario. |
| `401` after deployment | The `<prefix>/api-key` secret has no value yet, or the Lambda has not restarted since it changed; see [Secrets](#secrets). Check the `<prefix>-api` Lambda logs for a Secrets Manager error. |
| `503` on POST or GET | Check the API logs for the request ID and AWS error. Verify region, SDK credentials, table name, state machine ARN, network access, and the API identity's DynamoDB and Step Functions permissions. |
| `500` after workflow startup fails | The API could not persist the failure status. Check DynamoDB access and logs; the item may need reconciliation. |
| `PENDING` or `RUNNING` does not finish | Inspect the Step Functions execution history and workflow-support Lambda logs in CloudWatch; verify Lambda deployment, invocation permissions, table environment, and `dynamodb:UpdateItem`. Uncatchable execution errors or a failed failure handler can leave a nonterminal item. |
| `States.Runtime` or missing authorization outcome | Inspect the execution's Lambda response and deployed bundle/version. The authorization handler must be async; guarded choice states route missing outcomes to failure handling. Rebuild and redeploy if the deployed code or definition is stale. |
| `409` from the result endpoint | Check the status endpoint. The result is available only for `SUCCEEDED`; inspect the record's `error` for `FAILED`. |
| Terraform reports no valid credential source | Configure a credential provider supported by the Terraform AWS provider; a credential source usable by the AWS CLI is not necessarily supported by every SDK/provider version. Do not copy credentials into source or state files. |

Previously stuck requests are not automatically replayed or corrected after a
deployment. Investigate execution history before deciding whether to submit a
new request or reconcile an existing record.

## Security considerations

- Keep `EDR_API_KEY`, AWS credentials, and local environment files out of
  source control, request examples, and shared Bruno collections. Do not put
  the API key in Step Functions input or logs.
- Use temporary credentials or runtime roles and scope the API identity to
  `dynamodb:GetItem`, `dynamodb:PutItem`, and `dynamodb:UpdateItem` on the
  requests table, plus `states:StartExecution` on the state machine. The
  Step Functions role needs `lambda:InvokeFunction` on the four workflow
  Lambdas; the workflow-support role needs `dynamodb:UpdateItem` on the table.
- The existing API key is a single shared key checked only for POST. Both GET
  endpoints are unauthenticated, and the workflow allowlist is not per-user
  authorization. Add appropriate authentication, authorization, transport
  security, and secret rotation before exposing the API beyond a trusted
  environment.
- Terraform state, backups, and saved plans can contain sensitive deployment
  information. Store them securely and do not commit them; the repository's
  Terraform ignore rules cover state files, but do not assume saved plans are
  ignored.

## Known limitations

- End-to-end behavior depends on deploying the current API, Lambdas and workflow.
- The API Lambda and API Gateway wiring are defined in Terraform and verified
  here only by `terraform validate`, an offline `plan`, and a local invocation of
  the built bundle with API Gateway-style events; no apply was run for this
  change, so deployed behavior must be confirmed after `terraform apply`.
- API Gateway throttling is per stage, not per client.
- The provider is a deterministic mock, not an external automotive service.
- The GET request and result endpoints do not authenticate callers, and the
  API uses a shared key rather than per-user authorization for POST.
- There is no client-supplied idempotency key; repeated POSTs create separate
  requests.
- The committed end-to-end test covers only the greeting endpoint. The complete
  workflow has been verified separately against deployed AWS resources.
- If the workflow's failure handler cannot update DynamoDB, a request may remain
  in its previous status. API start failures also cannot be marked failed if
  the DynamoDB update fails.
- Unexpected uncatchable workflow errors, or a failure handler unable to write
  DynamoDB, can leave a request in a nonterminal status. Operational monitoring
  and reconciliation are needed to recover these cases.
