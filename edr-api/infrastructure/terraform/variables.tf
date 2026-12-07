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
