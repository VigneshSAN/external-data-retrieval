output "requests_table_name" {
  description = "DynamoDB table used for request records."
  value       = aws_dynamodb_table.requests.name
}

output "retrieval_state_machine_arn" {
  description = "Step Functions state machine ARN for API configuration."
  value       = aws_sfn_state_machine.retrieval.arn
}

output "api_endpoint" {
  description = "Base URL of the API Gateway HTTP API."
  value       = aws_apigatewayv2_api.edr.api_endpoint
}

output "api_key_secret_arn" {
  description = "Secrets Manager secret that must hold the API key value (set out of band)."
  value       = aws_secretsmanager_secret.api_key.arn
}

output "api_lambda_execution_role_arn" {
  description = "Execution role of the API Lambda."
  value       = aws_iam_role.api_execution.arn
}

output "api_lambda_environment" {
  description = "Environment variables configured on the API Lambda (for reference or local runs)."
  value = {
    EDR_REQUESTS_TABLE     = aws_dynamodb_table.requests.name
    EDR_STATE_MACHINE_ARN  = aws_sfn_state_machine.retrieval.arn
    EDR_API_KEY_SECRET_ARN = aws_secretsmanager_secret.api_key.arn
  }
}

output "workflow_lambda_arns" {
  description = "ARNs of the four deployed workflow Lambda functions."
  value = {
    provider           = aws_lambda_function.workflow["provider"].arn
    request_validation = aws_lambda_function.workflow["request_validation"].arn
    authorization      = aws_lambda_function.workflow["authorization"].arn
    workflow_support   = aws_lambda_function.workflow["workflow_support"].arn
  }
}
