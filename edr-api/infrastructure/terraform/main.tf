locals {
  lambda_functions = {
    provider = {
      name       = "${var.name_prefix}-provider"
      bundle_dir = abspath("${path.module}/../../../dist/provider-lambda")
    }
    request_validation = {
      name       = "${var.name_prefix}-request-validation"
      bundle_dir = abspath("${path.module}/../../../dist/request-validation-lambda")
    }
    authorization = {
      name       = "${var.name_prefix}-authorization"
      bundle_dir = abspath("${path.module}/../../../dist/authorization-lambda")
    }
    workflow_support = {
      name       = "${var.name_prefix}-workflow-support"
      bundle_dir = abspath("${path.module}/../../../dist/workflow-support-lambda")
    }
  }

  api_lambda_name = "${var.name_prefix}-api"
}

data "aws_iam_policy_document" "lambda_trust" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["lambda.amazonaws.com"]
    }
  }
}

data "archive_file" "lambda_bundle" {
  for_each = local.lambda_functions

  type        = "zip"
  source_dir  = each.value.bundle_dir
  output_path = "${path.module}/.terraform/${each.key}.zip"
}

resource "aws_dynamodb_table" "requests" {
  name         = "${var.name_prefix}-requests"
  billing_mode = "PAY_PER_REQUEST"
  hash_key     = "requestId"

  attribute {
    name = "requestId"
    type = "S"
  }

  tags = var.tags
}

resource "aws_cloudwatch_log_group" "lambda" {
  for_each = local.lambda_functions

  name              = "/aws/lambda/${each.value.name}"
  retention_in_days = var.log_retention_days

  tags = var.tags
}

resource "aws_iam_role" "lambda_execution" {
  for_each = local.lambda_functions

  name               = "${each.value.name}-execution"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json

  tags = var.tags
}

resource "aws_iam_role_policy" "lambda_logs" {
  for_each = local.lambda_functions

  name = "${each.value.name}-logs"
  role = aws_iam_role.lambda_execution[each.key].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "logs:CreateLogStream",
        "logs:PutLogEvents",
      ]
      Resource = "${aws_cloudwatch_log_group.lambda[each.key].arn}:*"
    }]
  })
}

resource "aws_iam_role_policy" "workflow_support_dynamodb" {
  name = "${local.lambda_functions.workflow_support.name}-dynamodb"
  role = aws_iam_role.lambda_execution["workflow_support"].id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect   = "Allow"
      Action   = ["dynamodb:UpdateItem"]
      Resource = aws_dynamodb_table.requests.arn
    }]
  })
}

resource "aws_lambda_function" "workflow" {
  for_each = local.lambda_functions

  function_name    = each.value.name
  role             = aws_iam_role.lambda_execution[each.key].arn
  runtime          = var.lambda_runtime
  handler          = "index.handler"
  filename         = data.archive_file.lambda_bundle[each.key].output_path
  source_code_hash = data.archive_file.lambda_bundle[each.key].output_base64sha256
  timeout          = var.lambda_timeout_seconds
  memory_size      = var.lambda_memory_size

  dynamic "environment" {
    for_each = each.key == "workflow_support" ? [true] : []

    content {
      variables = {
        EDR_REQUESTS_TABLE = aws_dynamodb_table.requests.name
      }
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.lambda,
    aws_iam_role_policy.lambda_logs,
    aws_iam_role_policy.workflow_support_dynamodb,
  ]

  tags = var.tags
}

data "aws_iam_policy_document" "step_functions_trust" {
  statement {
    actions = ["sts:AssumeRole"]

    principals {
      type        = "Service"
      identifiers = ["states.amazonaws.com"]
    }
  }
}

resource "aws_iam_role" "step_functions_execution" {
  name               = "${var.name_prefix}-step-functions-execution"
  assume_role_policy = data.aws_iam_policy_document.step_functions_trust.json

  tags = var.tags
}

resource "aws_iam_role_policy" "step_functions_invoke" {
  name = "${var.name_prefix}-step-functions-invoke"
  role = aws_iam_role.step_functions_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = ["lambda:InvokeFunction"]
      Resource = [
        aws_lambda_function.workflow["provider"].arn,
        aws_lambda_function.workflow["request_validation"].arn,
        aws_lambda_function.workflow["authorization"].arn,
        aws_lambda_function.workflow["workflow_support"].arn,
      ]
    }]
  })
}

resource "aws_sfn_state_machine" "retrieval" {
  name     = "${var.name_prefix}-retrieval-workflow"
  role_arn = aws_iam_role.step_functions_execution.arn
  definition = templatefile(
    "${path.module}/../step-functions/retrieval-workflow.asl.json",
    {
      ValidateRequestFunctionArn  = aws_lambda_function.workflow["request_validation"].arn
      AuthorizeRequestFunctionArn = aws_lambda_function.workflow["authorization"].arn
      InvokeProviderFunctionArn   = aws_lambda_function.workflow["provider"].arn
      WorkflowSupportFunctionArn  = aws_lambda_function.workflow["workflow_support"].arn
    }
  )

  logging_configuration {
    log_destination        = "${aws_cloudwatch_log_group.step_functions.arn}:*"
    include_execution_data = false
    level                  = "ERROR"
  }

  depends_on = [
    aws_iam_role_policy.step_functions_invoke,
    aws_iam_role_policy.step_functions_logs,
  ]

  tags = var.tags
}

resource "aws_cloudwatch_log_group" "step_functions" {
  name              = "/aws/vendedlogs/states/${var.name_prefix}-retrieval-workflow"
  retention_in_days = var.log_retention_days

  tags = var.tags
}

# CloudWatch Logs log delivery actions do not support resource-level scoping.
resource "aws_iam_role_policy" "step_functions_logs" {
  name = "${var.name_prefix}-step-functions-logs"
  role = aws_iam_role.step_functions_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "logs:CreateLogDelivery",
        "logs:GetLogDelivery",
        "logs:UpdateLogDelivery",
        "logs:DeleteLogDelivery",
        "logs:ListLogDeliveries",
        "logs:PutResourcePolicy",
        "logs:DescribeResourcePolicies",
        "logs:DescribeLogGroups",
      ]
      Resource = "*"
    }]
  })
}

# The secret value is set out of band (see README) so it never enters
# source control, Terraform variables, or Terraform state.
resource "aws_secretsmanager_secret" "api_key" {
  name                    = "${var.name_prefix}/api-key"
  description             = "API key accepted in the x-api-key header by the EDR API."
  recovery_window_in_days = var.secret_recovery_window_days

  tags = var.tags
}

resource "aws_iam_role_policy" "api_access" {
  name = "${var.name_prefix}-api-access"
  role = aws_iam_role.api_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [
      {
        Effect = "Allow"
        Action = [
          "dynamodb:GetItem",
          "dynamodb:PutItem",
          "dynamodb:UpdateItem",
        ]
        Resource = aws_dynamodb_table.requests.arn
      },
      {
        Effect   = "Allow"
        Action   = ["states:StartExecution"]
        Resource = aws_sfn_state_machine.retrieval.arn
      },
      {
        Effect   = "Allow"
        Action   = ["secretsmanager:GetSecretValue"]
        Resource = aws_secretsmanager_secret.api_key.arn
      },
    ]
  })
}

# The API Lambda is separate from the workflow Lambdas because it needs the
# state machine ARN, and the state machine needs the workflow Lambda ARNs.
data "archive_file" "api_bundle" {
  type        = "zip"
  source_dir  = abspath("${path.module}/../../../dist/api-lambda")
  output_path = "${path.module}/.terraform/api.zip"
}

resource "aws_cloudwatch_log_group" "api" {
  name              = "/aws/lambda/${local.api_lambda_name}"
  retention_in_days = var.log_retention_days

  tags = var.tags
}

resource "aws_iam_role" "api_execution" {
  name               = "${local.api_lambda_name}-execution"
  assume_role_policy = data.aws_iam_policy_document.lambda_trust.json

  tags = var.tags
}

resource "aws_iam_role_policy" "api_logs" {
  name = "${local.api_lambda_name}-logs"
  role = aws_iam_role.api_execution.id
  policy = jsonencode({
    Version = "2012-10-17"
    Statement = [{
      Effect = "Allow"
      Action = [
        "logs:CreateLogStream",
        "logs:PutLogEvents",
      ]
      Resource = "${aws_cloudwatch_log_group.api.arn}:*"
    }]
  })
}

resource "aws_lambda_function" "api" {
  function_name    = local.api_lambda_name
  role             = aws_iam_role.api_execution.arn
  runtime          = var.lambda_runtime
  handler          = "index.handler"
  filename         = data.archive_file.api_bundle.output_path
  source_code_hash = data.archive_file.api_bundle.output_base64sha256
  timeout          = var.api_lambda_timeout_seconds
  memory_size      = var.api_lambda_memory_size

  environment {
    variables = {
      EDR_REQUESTS_TABLE     = aws_dynamodb_table.requests.name
      EDR_STATE_MACHINE_ARN  = aws_sfn_state_machine.retrieval.arn
      EDR_API_KEY_SECRET_ARN = aws_secretsmanager_secret.api_key.arn
    }
  }

  depends_on = [
    aws_cloudwatch_log_group.api,
    aws_iam_role_policy.api_logs,
    aws_iam_role_policy.api_access,
  ]

  tags = var.tags
}
