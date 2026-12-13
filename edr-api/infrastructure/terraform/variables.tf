variable "aws_region" {
  description = "AWS region for EDR resources."
  type        = string
}

variable "name_prefix" {
  description = "Prefix used for deployed EDR resource names."
  type        = string
  default     = "edr"

  validation {
    condition     = length(var.name_prefix) >= 1 && length(var.name_prefix) <= 35
    error_message = "name_prefix must be between 1 and 35 characters."
  }
}

variable "lambda_runtime" {
  description = "Runtime used by the generated Lambda bundles."
  type        = string
  default     = "nodejs22.x"
}

variable "lambda_timeout_seconds" {
  description = "Timeout applied to each workflow Lambda."
  type        = number
  default     = 15

  validation {
    condition     = var.lambda_timeout_seconds >= 1 && var.lambda_timeout_seconds <= 900
    error_message = "lambda_timeout_seconds must be between 1 and 900."
  }
}

variable "lambda_memory_size" {
  description = "Memory allocated to each workflow Lambda, in MB."
  type        = number
  default     = 256

  validation {
    condition     = var.lambda_memory_size >= 128 && var.lambda_memory_size <= 10240
    error_message = "lambda_memory_size must be between 128 and 10240 MB."
  }
}

variable "log_retention_days" {
  description = "CloudWatch retention period for Lambda logs."
  type        = number
  default     = 14
}

variable "tags" {
  description = "Tags applied to EDR resources."
  type        = map(string)
  default     = {}
}

variable "environment" {
  description = "Deployment environment name (for example dev or prod); applied as a tag."
  type        = string
  default     = "dev"

  validation {
    condition     = can(regex("^[a-z][a-z0-9-]{1,14}$", var.environment))
    error_message = "environment must be 2-15 lowercase letters, digits or hyphens, starting with a letter."
  }
}

variable "api_throttle_rate_limit" {
  description = "Steady-state API Gateway request rate limit (requests per second)."
  type        = number
  default     = 10

  validation {
    condition     = var.api_throttle_rate_limit >= 1
    error_message = "api_throttle_rate_limit must be at least 1."
  }
}

variable "api_throttle_burst_limit" {
  description = "API Gateway burst limit; requests above the limit receive HTTP 429."
  type        = number
  default     = 20

  validation {
    condition     = var.api_throttle_burst_limit >= 1
    error_message = "api_throttle_burst_limit must be at least 1."
  }
}

variable "api_lambda_timeout_seconds" {
  description = "Timeout for the API Lambda (API Gateway allows at most 30 seconds)."
  type        = number
  default     = 15

  validation {
    condition     = var.api_lambda_timeout_seconds >= 1 && var.api_lambda_timeout_seconds <= 29
    error_message = "api_lambda_timeout_seconds must be between 1 and 29."
  }
}

variable "api_lambda_memory_size" {
  description = "Memory allocated to the API Lambda, in MB."
  type        = number
  default     = 512
}

variable "secret_recovery_window_days" {
  description = "Recovery window for the API key secret on deletion (0 deletes immediately)."
  type        = number
  default     = 7
}
