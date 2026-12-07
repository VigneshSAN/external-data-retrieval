output "requests_table_name" {
  description = "DynamoDB table used for request records."
  value       = aws_dynamodb_table.requests.name
}

output "retrieval_state_machine_arn" {
  description = "Step Functions state machine ARN for API configuration."
  value       = aws_sfn_state_machine.retrieval.arn
}

output "api_lambda_execution_role_arn" {
  description = "Execution role to attach to the separately deployed API Lambda."
  value       = aws_iam_role.api_execution.arn
}

output "api_lambda_environment" {
  description = "Environment variables required by the API deployment."
  value = {
    EDR_REQUESTS_TABLE    = aws_dynamodb_table.requests.name
    EDR_STATE_MACHINE_ARN = aws_sfn_state_machine.retrieval.arn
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
