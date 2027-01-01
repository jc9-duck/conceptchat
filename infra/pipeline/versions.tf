terraform {
  required_version = ">= 1.10.0, < 2.0.0"

  required_providers {
    aws = {
      source  = "hashicorp/aws"
      version = "~> 6.75"
    }
  }

  # Partial configuration: bucket and region come from infra/backend.hcl. The
  # pipeline roles cannot read or write this key.
  backend "s3" {
    key          = "pipeline/terraform.tfstate"
    encrypt      = true
    use_lockfile = true
  }
}
