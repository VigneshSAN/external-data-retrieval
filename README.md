# External Data Retrieval (EDR)

EDR accepts asynchronous automotive data requests through a NestJS API. It stores
each request in DynamoDB and starts an AWS Step Functions workflow that validates,
authorizes, and retrieves data from a mock provider. A shared Workflow Support
Lambda normalizes the response and persists the result and final status.

The verified deployment uses `ap-southeast-2` and the default Terraform name
prefix `edr`. The API was run separately from the Terraform-managed AWS
resources; the mock provider does not contact a real automotive data service.

```mermaid
flowchart LR
    C[Bruno or HTTP client] -->|POST / status / result| API[NestJS API]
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
    participant API as NestJS API
    participant DB as DynamoDB
    participant SF as Step Functions
    participant W as Workflow Support Lambda
    participant V as Validation Lambda
    participant A as Authorization Lambda
    participant P as Provider Lambda
    Client->>API: POST request with x-api-key
    API->>API: Validate DTO and API key
    API->>DB: Store PENDING request, attempts 0
    API->>SF: Start execution with requestId and request data
    API-->>Client: 202 Accepted with requestId
    SF->>W: MARK_RUNNING
    W->>DB: Set RUNNING
    SF->>V: Validate request
    alt Validation valid
        SF->>A: Authorize service and operation
        alt Authorized
            loop Up to three provider attempts
                SF->>W: UPDATE_ATTEMPTS
                W->>DB: Persist attempt count
                SF->>P: Retrieve mock data
                P-->>SF: SUCCESS, RETRYABLE, or FAILED
            end
            alt Provider succeeded
                SF->>W: NORMALIZE, STORE_RESULT, MARK_SUCCESS
                W->>DB: Store result and SUCCESS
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
    Client->>API: GET request status or result
    API->>DB: Read request
    API-->>Client: Status, result, or error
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
| `EDR_API_KEY` | API | Required key for creating requests; send it in `x-api-key`. |
| `EDR_REQUESTS_TABLE` | API and Workflow Support Lambda | DynamoDB table name. Terraform sets it for the Lambda and outputs it for the API. |
| `EDR_STATE_MACHINE_ARN` | API | State machine ARN used to start executions; available as a Terraform output. |
| `AWS_REGION` | Local API | AWS region for the SDK clients. Supply credentials through the AWS SDK's normal credential chain. |
| `PORT` | API | Optional listening port; defaults to `3000`. |

Keep the API key and AWS credentials out of source control. The API key is not
passed to the workflow. For the verified deployment set `AWS_REGION` to
`ap-southeast-2` and `EDR_REQUESTS_TABLE` to `edr-requests`; obtain
`EDR_STATE_MACHINE_ARN` from the Terraform output rather than constructing an
account-specific ARN. Set `EDR_API_KEY` privately and provide credentials through
the AWS SDK default credential provider chain, such as a supported AWS profile
or an appropriately configured runtime role.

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
applies the NestJS throttler's default client tracking with a limit of 10
requests per 60 seconds.

| Method and path | Purpose | API key checked? |
| --- | --- | --- |
| `GET /api` | Return the application greeting. It is not a dependency health check. | No |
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
`error`. Status transitions are `PENDING` to `RUNNING` to `SUCCESS` or `FAILED`;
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
is not `SUCCESS`, including when the request has failed. For example:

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

No Bruno collection is committed to this repository. Create requests manually
in Bruno against `http://localhost:3000/api` (or your API host):

1. Create a `POST` request to `/requests`. Add `Content-Type: application/json`
   and `x-api-key` headers. Set the key privately in Bruno; do not save it in a
   shared collection or commit it.
2. Set the JSON body to the same `service`, `operation`, and `parameters`
   shown in [Create a request](#create-a-request), then send it. Record the
   returned `requestId` from the `202` response.
3. Create a `GET` request to `/requests/<requestId>` and poll the returned ID,
   respecting the API's throttling limit.
4. Once the status is `SUCCESS`, send `GET /requests/<requestId>/result` and
   verify the normalized `data`, `retrievedAt`, and `source`. A request that
   is still processing or has failed returns `409` at this endpoint.
5. To exercise retries, repeat the POST with `vehicleId` set to `vehicle-429`
   and poll until `FAILED`; see [Mock provider scenarios](#mock-provider-scenarios).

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
and marks the record `SUCCESS`. The workflow marks the request `RUNNING` before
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
| `NormalizeResult`, `StoreResult`, `MarkSuccess` | Normalize and persist the result, then set `SUCCESS`. |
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
npx nx run-many -t build-provider-lambda build-request-validation-lambda build-authorization-lambda build-workflow-support-lambda --projects=@external-data-retrieval/edr-api --parallel=2 --skip-nx-cache --output-style=static
npx nx run @external-data-retrieval/edr-api:test --skip-nx-cache --runInBand --output-style=static
npx tsc --noEmit -p edr-api/tsconfig.app.json
./node_modules/.bin/asl-validator --json-path edr-api/infrastructure/step-functions/retrieval-workflow.asl.json --no-arn-check
```

The four complete Lambda build outputs are in `dist/provider-lambda`,
`dist/request-validation-lambda`, `dist/authorization-lambda`, and
`dist/workflow-support-lambda`. Terraform archives each entire output directory.

### Verification summary

The following results were recorded during the deployment and integration work
on 7 December 2026; they are historical observations, not a live check performed
by this documentation update:

| Scenario | Recorded outcome |
| --- | --- |
| Valid `get-vehicle-status` request | HTTP `202`; execution completed `SUCCESS` with one provider attempt; result endpoint returned HTTP `200` and normalized mock vehicle data. |
| `vehicle-429` rate limit | Three total provider attempts; request `FAILED` with error code `429`; result endpoint returned HTTP `409`. |
| Automated API and Lambda Jest suite | 9 suites and 81 tests passed at the time of the fix, including mocked persistence, startup, status, result, authorization, and provider error cases. |
| Build and definition checks | API and four Lambda builds, TypeScript checks, and local/AWS ASL validation passed during the fix. |

The repository's separate end-to-end Jest test currently checks only `GET /api`;
the deployed request lifecycle above was verified separately through live API
and AWS observations. These observations do not guarantee the current state of
an AWS deployment.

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
initialize normally, review a plan, and apply it explicitly. The commands below
use the verified region; `aws_region` is required. Review the optional
configuration variables in [variables.tf](edr-api/infrastructure/terraform/variables.tf).
Applying creates or changes AWS resources and may incur charges.

```sh
terraform init
terraform plan -var='aws_region=ap-southeast-2'
terraform apply -var='aws_region=ap-southeast-2'
terraform output
```

Terraform provisions the DynamoDB table, four workflow Lambdas, their log
groups and roles, and the state machine. Its outputs include the table name,
state machine ARN, API environment map, workflow Lambda ARNs, and an API
Lambda execution role. Configure the API's environment from the
`requests_table_name` and `retrieval_state_machine_arn` outputs (or
`api_lambda_environment`) and provide suitable DynamoDB and Step Functions
permissions to wherever the API runs.

After changing the workflow or a Lambda, rebuild the Lambda bundles, review and
apply a fresh Terraform plan, and restart or redeploy the API. Updating source
files alone does not update the deployed state machine or Lambda code. Previously
failed executions and their request records are not automatically repaired;
submit a new request after deployment or reconcile old records separately.

## Troubleshooting

| Symptom | Checks and action |
| --- | --- |
| `400 Bad Request` | Check the DTO: supported service and operation, required `parameters.vehicleId`, correct types, and no unknown fields. Whitespace-only IDs are rejected later by workflow validation. |
| `401 Unauthorized` | Ensure the POST has the `x-api-key` header and that its value matches the privately configured `EDR_API_KEY`. The workflow authorization Lambda does not check this key. |
| `429 Too Many Requests` from the API | Reduce polling frequency and allow the 60-second throttling window to pass. This is separate from the mock provider's `429` scenario. |
| `503` on POST or GET | Check the API logs for the request ID and AWS error. Verify region, SDK credentials, table name, state machine ARN, network access, and the API identity's DynamoDB and Step Functions permissions. |
| `500` after workflow startup fails | The API could not persist the failure status. Check DynamoDB access and logs; the item may need reconciliation. |
| `PENDING` or `RUNNING` does not finish | Inspect the Step Functions execution history and workflow-support Lambda logs in CloudWatch; verify Lambda deployment, invocation permissions, table environment, and `dynamodb:UpdateItem`. Uncatchable execution errors or a failed failure handler can leave a nonterminal item. |
| `States.Runtime` or missing authorization outcome | Inspect the execution's Lambda response and deployed bundle/version. The authorization handler must be async; guarded choice states route missing outcomes to failure handling. Rebuild and redeploy if the deployed code or definition is stale. |
| `409` from the result endpoint | Check the status endpoint. The result is available only for `SUCCESS`; inspect the record's `error` for `FAILED`. |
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
- Terraform does **not** deploy the NestJS API. The repository currently has a
  server bootstrap, not a Lambda-compatible API handler; an API hosting and
  integration setup is required separately. The Terraform API role trusts Lambda.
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
