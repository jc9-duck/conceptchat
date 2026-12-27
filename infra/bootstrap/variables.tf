variable "state_bucket_name" {
  description = "Globally unique name for the OpenTofu state bucket. No default: supply your own."
  type        = string

  validation {
    condition     = can(regex("^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$", var.state_bucket_name))
    error_message = "The bucket name must be 3-63 characters of lowercase letters, digits, and hyphens, starting and ending with a letter or digit."
  }

  validation {
    condition     = var.state_bucket_name != "your-globally-unique-bucket-name"
    error_message = "Replace the placeholder with your own globally unique bucket name."
  }
}

variable "aws_region" {
  description = "Region for the state bucket. Must match the region in infra/backend.hcl."
  type        = string
  default     = "us-east-1"
}

variable "owner_tag" {
  description = "Value of the Owner tag on the state bucket."
  type        = string
  default     = "openchat"

  validation {
    condition     = can(regex("^[A-Za-z0-9 _.:/=+@-]{1,256}$", var.owner_tag))
    error_message = "Use 1 to 256 letters, digits, spaces, or _ . : / = + @ -"
  }
}
